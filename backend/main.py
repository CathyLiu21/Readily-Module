"""
Readily Module — FastAPI Backend.
Serves:
  - /api/health, /api/stats
  - /api/srf (precomputed 64 Hospice APL 25-008 questions + live re-analysis)
  - /api/ecm/guide, /api/ecm/page/{n}, /api/ecm/extract-and-check (chunked extraction + coverage audit)
  - /api/analyze (live ad-hoc requirement verification against Medi-Cal P&Ps)
  - /api/brief (live Policy Update Brief / redline generator)
  - /api/reviews, /api/reviews/{item_key}, /api/reviews/export-eval (persistent SQLite eval flywheel)
  - /api/policies, /api/policies/{policy_id}/page/{page_number}, /api/search
  - /api/pdf/{doc_type}/{rel_path:path} (original signed PDF streaming)
  - React production bundle from frontend/dist/
"""

from __future__ import annotations

import json
import re
import threading
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache

import fitz

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles

from backend.config import (
    ARTIFACTS_DIR,
    DATA_DIR,
    DEMO_MAX_OBLIGATIONS,
    FRONTEND_DIST,
    PP_DIR,
    PUBLIC_DEMO_MODE,
)
from backend.models import (
    AnalystReviewRecord,
    AnalyzeRequirementRequest,
    ComplianceAssessment,
    ExtractEcmSectionRequest,
    ObligationGapResult,
    PolicyUpdateBrief,
    PolicyUpdateBriefRequest,
    UpdateLLMSettingsRequest,
)
from backend.services.budget import (
    BudgetExceededError,
    RateLimitExceededError,
    check_rate_limit,
    get_llm_state,
    update_llm_state,
)
from backend.services.extractor import extract_obligations_from_ecm_section, load_ecm_guide
from backend.services.reviews import export_eval_jsonl, list_reviews, upsert_review
from backend.services.search import get_search_index
from backend.services.verifier import generate_policy_update_brief, verify_requirement

app = FastAPI(title="Readily Module API", version="1.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(BudgetExceededError)
async def budget_exceeded_handler(_request: Request, exc: BudgetExceededError):
    return JSONResponse(status_code=429, content={"detail": str(exc)})


@app.exception_handler(RateLimitExceededError)
async def rate_limit_handler(_request: Request, exc: RateLimitExceededError):
    return JSONResponse(status_code=429, content={"detail": str(exc)})


@app.exception_handler(PermissionError)
async def permission_error_handler(_request: Request, exc: PermissionError):
    return JSONResponse(status_code=403, content={"detail": str(exc)})


class _LRUCache:
    def __init__(self, maxsize: int = 128):
        self._maxsize = maxsize
        self._data: OrderedDict = OrderedDict()
        self._lock = threading.Lock()

    def get(self, key):
        with self._lock:
            val = self._data.get(key)
            if val is not None:
                self._data.move_to_end(key)
            return val

    def set(self, key, val) -> None:
        with self._lock:
            self._data[key] = val
            self._data.move_to_end(key)
            if len(self._data) > self._maxsize:
                self._data.popitem(last=False)


_LIVE_CACHE = _LRUCache(maxsize=128)


def _client_ip(request: Request) -> str:
    xff = request.headers.get("x-forwarded-for", "")
    if xff:
        return xff.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def _load_json(name: str, default=None):
    p = ARTIFACTS_DIR / name
    if not p.exists():
        return default
    return json.loads(p.read_text())


@app.get("/api/health")
def health():
    idx = get_search_index()
    medi_cal_count = sum(1 for p in idx.policies.values() if p["is_medi_cal"])
    llm = get_llm_state()
    return {
        "status": "ok",
        "model": llm["active_model"],
        "policies_indexed": len(idx.policies),
        "medi_cal_policies": medi_cal_count,
        "pages_indexed": idx.total_pages,
    }


@app.get("/api/llm-settings")
def read_llm_settings():
    return get_llm_state()


@app.put("/api/llm-settings")
def write_llm_settings(req: UpdateLLMSettingsRequest):
    try:
        return update_llm_state(
            active_model=req.active_model,
            budget_limit_usd=req.budget_limit_usd,
            reset_spend=req.reset_spend,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.get("/api/stats")
def stats():
    idx = get_search_index()
    srf = _load_json("srf_questions.json", {"question_count": 0})
    srf_base = _load_json("srf_baseline.json", {"results": {}})
    ecm = load_ecm_guide()
    ecm_base = _load_json("ecm_baseline.json", {"sections": {}})

    folders: dict[str, int] = {}
    medi_cal_count = 0
    for p in idx.policies.values():
        folders[p["folder"]] = folders.get(p["folder"], 0) + 1
        if p["is_medi_cal"]:
            medi_cal_count += 1

    return {
        "policies_count": len(idx.policies),
        "medi_cal_policies_count": medi_cal_count,
        "pages_count": idx.total_pages,
        "folders": dict(sorted(folders.items())),
        "srf_question_count": srf.get("question_count", 0),
        "srf_precomputed_count": len(srf_base.get("results", {})),
        "ecm_total_pages": ecm.get("total_pages", 0),
        "ecm_sections_count": len(ecm.get("sections", [])),
        "ecm_precomputed_sections": list(ecm_base.get("sections", {}).keys()),
        "model": get_llm_state()["active_model"],
    }


# ---------- Persistent Analyst Reviews & Golden Eval Flywheel ----------


@app.get("/api/reviews")
def get_all_reviews():
    return {"reviews": list_reviews()}


@app.put("/api/reviews/{item_key}")
def save_analyst_review(item_key: str, rec: AnalystReviewRecord):
    rec.item_key = item_key
    saved = upsert_review(rec)
    return {"review": saved}


@app.get("/api/reviews/export-eval")
def download_eval_jsonl():
    content = export_eval_jsonl()
    return PlainTextResponse(
        content,
        media_type="application/x-ndjson",
        headers={"Content-Disposition": 'attachment; filename="readily_alex_golden_eval.jsonl"'},
    )


# ---------- Workflow 1: Hospice Submission Review Form (SRF) ----------


@lru_cache(maxsize=1)
def _load_srf_pdf() -> dict:
    pdf_path = DATA_DIR / "Regulatory Questionnaire.pdf"
    if not pdf_path.exists():
        return {"total_pages": 0, "pages": [], "question_page_map": {}}
    doc = fitz.open(pdf_path)
    pages = [{"page_number": i + 1, "text": page.get_text()} for i, page in enumerate(doc)]
    doc.close()
    q_map: dict[int, int] = {}
    for p in pages:
        for m in re.finditer(r"(?:^|\n)\s*(\d{1,2})\.\s+", p["text"]):
            qid = int(m.group(1))
            if 1 <= qid <= 64 and qid not in q_map:
                q_map[qid] = p["page_number"]
    return {"total_pages": len(pages), "pages": pages, "question_page_map": q_map}


@app.get("/api/srf")
def get_srf_data():
    srf = _load_json("srf_questions.json")
    if not srf:
        raise HTTPException(status_code=500, detail="srf_questions.json missing")
    baseline = _load_json("srf_baseline.json", {"results": {}})
    results_map = baseline.get("results", {})
    srf_pdf = _load_srf_pdf()
    q_page_map = srf_pdf["question_page_map"]
    items = []
    for q in srf["questions"]:
        qid = str(q["id"])
        items.append(
            {
                **q,
                "source_page": q_page_map.get(q["id"], 1),
                "assessment": results_map.get(qid),
            }
        )
    return {
        "form_title": srf["form_title"],
        "apl_id": srf["apl_id"],
        "source_file": srf["source_file"],
        "total_pages": srf_pdf["total_pages"],
        "question_count": len(items),
        "items": items,
    }


@app.get("/api/srf/page/{page_number}")
def get_srf_page(page_number: int):
    srf_pdf = _load_srf_pdf()
    total = srf_pdf["total_pages"]
    if page_number < 1 or page_number > total:
        raise HTTPException(status_code=404, detail="SRF Questionnaire page out of range")
    page = srf_pdf["pages"][page_number - 1]
    return {"page_number": page["page_number"], "total_pages": total, "text": page["text"]}


@app.post("/api/srf/{question_id}/analyze", response_model=ComplianceAssessment)
def analyze_srf_question(question_id: int, request: Request):
    srf = _load_json("srf_questions.json")
    if not srf:
        raise HTTPException(status_code=500, detail="srf_questions.json missing")
    q = next((x for x in srf["questions"] if x["id"] == question_id), None)
    if not q:
        raise HTTPException(status_code=404, detail=f"Question {question_id} not found")

    cache_key = ("srf", get_llm_state()["active_model"], question_id)
    cached = _LIVE_CACHE.get(cache_key)
    if cached is not None:
        return cached

    check_rate_limit(_client_ip(request), "live_call")
    result = verify_requirement(
        requirement_text=q["question_text"],
        context_label=f"DHCS Submission Review Form — APL 25-008 Hospice Services (Question #{question_id})",
        source_reference=q["apl_reference"],
        regulatory_date="2025 (APL 25-008)",
        medi_cal_only=True,
    )
    _LIVE_CACHE.set(cache_key, result)
    return result


# ---------- Workflow 2: ECM Policy Guide Gap Scanner ----------


@app.get("/api/ecm/guide")
def get_ecm_guide_meta():
    guide = load_ecm_guide()
    baseline = _load_json("ecm_baseline.json", {"sections": {}})
    precomputed = baseline.get("sections", {})
    sections = []
    for s in guide["sections"]:
        sections.append(
            {
                **s,
                "precomputed": s["id"] in precomputed,
                "precomputed_obligation_count": len(precomputed.get(s["id"], {}).get("results", [])),
            }
        )
    return {
        "guide_title": guide["guide_title"],
        "updated": guide["updated"],
        "source_file": guide["source_file"],
        "total_pages": guide["total_pages"],
        "sections": sections,
        "baseline_results": precomputed,
    }


@app.get("/api/ecm/page/{page_number}")
def get_ecm_page(page_number: int):
    guide = load_ecm_guide()
    if page_number < 1 or page_number > guide["total_pages"]:
        raise HTTPException(status_code=404, detail="ECM Guide page out of range")
    return guide["pages"][page_number - 1]


@app.post("/api/ecm/extract-and-check")
def extract_and_check_ecm(req: ExtractEcmSectionRequest, request: Request):
    cap_obls = DEMO_MAX_OBLIGATIONS if PUBLIC_DEMO_MODE else 30
    max_obls = max(1, min(req.max_obligations, cap_obls))
    cache_key = (
        "ecm",
        get_llm_state()["active_model"],
        req.section_id,
        req.start_page,
        req.end_page,
        (req.custom_text or "").strip(),
        max_obls,
    )
    cached = _LIVE_CACHE.get(cache_key)
    if cached is not None:
        return cached

    check_rate_limit(_client_ip(request), "ecm_extract")
    section_title, source_pages, obligations, coverage_audit = extract_obligations_from_ecm_section(
        section_id=req.section_id,
        start_page=req.start_page,
        end_page=req.end_page,
        custom_text=req.custom_text,
        max_obligations=max_obls,
    )

    def _verify_one(obl):
        assess = verify_requirement(
            requirement_text=f"{obl.title}: {obl.obligation_text}",
            context_label=f"CalAIM ECM Policy Guide (Updated January 2026) — {section_title}",
            source_reference=f"ECM Policy Guide (Jan 2026), p. {obl.source_page} [{obl.strength}]",
            regulatory_date="January 2026",
            top_k=9,
            medi_cal_only=True,
        )
        return ObligationGapResult(obligation=obl, assessment=assess)

    with ThreadPoolExecutor(max_workers=6) as pool:
        results = list(pool.map(_verify_one, obligations))

    payload = {
        "section_id": req.section_id or "custom",
        "section_title": section_title,
        "source_pages": [p["page_number"] for p in source_pages],
        "coverage_audit": coverage_audit.model_dump(),
        "results": [r.model_dump() for r in results],
    }
    _LIVE_CACHE.set(cache_key, payload)
    return payload


# ---------- Shared Live Analysis, Briefs & P&P Explorer ----------


@app.post("/api/analyze", response_model=ComplianceAssessment)
def analyze_custom_requirement(req: AnalyzeRequirementRequest, request: Request):
    clean_req = req.requirement_text.strip()
    if not clean_req:
        raise HTTPException(status_code=400, detail="requirement_text cannot be empty")
    cache_key = (
        "analyze",
        get_llm_state()["active_model"],
        clean_req,
        req.context_label,
        req.source_reference,
    )
    cached = _LIVE_CACHE.get(cache_key)
    if cached is not None:
        return cached

    check_rate_limit(_client_ip(request), "live_call")
    result = verify_requirement(
        requirement_text=clean_req,
        context_label=req.context_label,
        source_reference=req.source_reference,
        regulatory_date=req.regulatory_date,
        medi_cal_only=True,
    )
    _LIVE_CACHE.set(cache_key, result)
    return result


@app.post("/api/brief", response_model=PolicyUpdateBrief)
def draft_update_brief(req: PolicyUpdateBriefRequest, request: Request):
    cache_key = (
        "brief",
        get_llm_state()["active_model"],
        req.requirement_text.strip(),
        req.source_reference,
        req.assessment.status,
        req.assessment.suggested_citation,
    )
    cached = _LIVE_CACHE.get(cache_key)
    if cached is not None:
        return cached

    check_rate_limit(_client_ip(request), "live_call")
    result = generate_policy_update_brief(
        requirement_text=req.requirement_text,
        source_reference=req.source_reference,
        assessment=req.assessment,
    )
    _LIVE_CACHE.set(cache_key, result)
    return result


@app.get("/api/policies")
def list_policies(folder: str | None = None, q: str | None = None):
    idx = get_search_index()
    return {"policies": idx.list_policies(folder=folder, search=q)}


@app.get("/api/policies/{policy_id}/page/{page_number}")
def get_policy_page(policy_id: str, page_number: int):
    idx = get_search_index()
    rec = idx.fetch_page(policy_id, page_number)
    if not rec:
        raise HTTPException(status_code=404, detail=f"Policy {policy_id} page {page_number} not found")
    return {
        "policy_id": rec.policy_id,
        "policy_title": rec.policy_title,
        "department": rec.department,
        "section": rec.section,
        "revised_date": rec.revised_date,
        "applicable_to": rec.applicable_to,
        "folder": rec.folder,
        "rel_path": rec.rel_path,
        "page_number": rec.page_number,
        "page_count": rec.page_count,
        "text": rec.text,
    }


@app.get("/api/search")
def search_corpus(
    request: Request,
    q: str = Query(..., min_length=2),
    limit: int = Query(15, ge=1, le=25),
    medi_cal_only: bool = Query(False),
):
    cache_key = ("search", q.strip().lower(), limit, medi_cal_only)
    cached = _LIVE_CACHE.get(cache_key)
    if cached is not None:
        return cached

    check_rate_limit(_client_ip(request), "search")
    idx = get_search_index()
    pages = idx.hybrid_search(
        q,
        top_k=limit,
        expand_neighbors=False,
        max_per_policy=3,
        medi_cal_only=medi_cal_only,
    )
    payload = {
        "query": q,
        "medi_cal_only": medi_cal_only,
        "hits": [
            {
                "policy_id": p.policy_id,
                "policy_title": p.policy_title,
                "department": p.department,
                "revised_date": p.revised_date,
                "applicable_to": p.applicable_to,
                "folder": p.folder,
                "rel_path": p.rel_path,
                "page_number": p.page_number,
                "page_count": p.page_count,
                "score": round(p.score, 4),
                "snippet": p.text[:550],
            }
            for p in pages
        ],
    }
    _LIVE_CACHE.set(cache_key, payload)
    return payload


@app.get("/api/pdf/policy/{rel_path:path}")
def serve_policy_pdf(rel_path: str):
    target = (PP_DIR / rel_path).resolve()
    if not str(target).startswith(str(PP_DIR.resolve())) or not target.is_file():
        raise HTTPException(status_code=404, detail="Policy PDF not found")
    return FileResponse(target, media_type="application/pdf", headers={"Content-Disposition": "inline"})


@app.get("/api/pdf/regulatory/{filename}")
def serve_regulatory_pdf(filename: str):
    if filename not in ("Regulatory Questionnaire.pdf", "ECM Policy Guidelines.pdf"):
        raise HTTPException(status_code=404, detail="Regulatory PDF not found")
    target = (DATA_DIR / filename).resolve()
    if not target.is_file():
        raise HTTPException(status_code=404, detail="Regulatory PDF missing")
    return FileResponse(target, media_type="application/pdf", headers={"Content-Disposition": "inline"})


# ---------- Serve React Production Bundle ----------

if FRONTEND_DIST.exists():
    assets_dir = FRONTEND_DIST / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=assets_dir), name="assets")

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str):
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="API endpoint not found")
        candidate = FRONTEND_DIST / full_path
        if candidate.is_file():
            return FileResponse(candidate)
        return FileResponse(FRONTEND_DIST / "index.html")
