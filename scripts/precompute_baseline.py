"""
Precompute real Gemini compliance verification baselines using the upgraded
Medi-Cal-scoped, full-primary-policy verifier and chunked ECM extractor with coverage audit.
"""

from __future__ import annotations

import json
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from backend.config import ARTIFACTS_DIR
from backend.services.extractor import extract_obligations_from_ecm_section
from backend.services.verifier import verify_requirement


def precompute_srf(force: bool = False) -> None:
    srf_data = json.loads((ARTIFACTS_DIR / "srf_questions.json").read_text())
    questions = srf_data["questions"]
    out_path = ARTIFACTS_DIR / "srf_baseline.json"

    existing: dict = {}
    if out_path.exists() and not force:
        existing = json.loads(out_path.read_text()).get("results", {})

    pending = [q for q in questions if str(q["id"]) not in existing]
    print(f"[SRF] {len(existing)}/{len(questions)} already done; running {len(pending)} questions...")
    t0 = time.time()

    def run_one(q: dict):
        assess = verify_requirement(
            requirement_text=q["question_text"],
            context_label=f"DHCS Submission Review Form — APL 25-008 Hospice Services (Question #{q['id']})",
            source_reference=q["apl_reference"],
            regulatory_date="2025 (APL 25-008)",
            top_k=10,
            medi_cal_only=True,
        )
        return str(q["id"]), assess.model_dump()

    done = 0
    with ThreadPoolExecutor(max_workers=6) as pool:
        futs = [pool.submit(run_one, q) for q in pending]
        for fut in as_completed(futs):
            qid, data = fut.result()
            existing[qid] = data
            done += 1
            if done % 8 == 0 or done == len(pending):
                out_path.write_text(json.dumps({"results": existing}, indent=2))
                print(
                    f"  [SRF] {len(existing)}/{len(questions)} complete "
                    f"(latest Q{qid}: {data['status']}, full_primary={data['full_primary_policy_id']}, "
                    f"verified_quotes={sum(1 for e in data['evidence'] if e['quote_verified'])}/{len(data['evidence'])}) "
                    f"[{time.time() - t0:.1f}s]"
                )

    out_path.write_text(json.dumps({"results": existing}, indent=2))
    counts: dict[str, int] = {}
    for v in existing.values():
        counts[v["status"]] = counts.get(v["status"], 0) + 1
    print(f"[SRF] DONE in {time.time() - t0:.1f}s -> Status breakdown: {counts}")


ECM_BASELINE_SECTIONS = [
    ("sec-4-overview", 28),
    ("sec-8-ref", 28),
    ("sec-8-auth", 34),
]


def precompute_ecm(force: bool = False) -> None:
    out_path = ARTIFACTS_DIR / "ecm_baseline.json"
    existing: dict = {}
    if out_path.exists() and not force:
        existing = json.loads(out_path.read_text()).get("sections", {})

    for sec_id, max_obls in ECM_BASELINE_SECTIONS:
        if sec_id in existing and existing[sec_id].get("results") and not force:
            print(f"[ECM] {sec_id} already precomputed ({len(existing[sec_id]['results'])} obligations)")
            continue

        t0 = time.time()
        print(f"[ECM] Chunk-extracting obligations for {sec_id}...")
        sec_title, src_pages, obligations, audit = extract_obligations_from_ecm_section(
            section_id=sec_id,
            max_obligations=max_obls,
        )
        print(
            f"  Extracted {len(obligations)} obligations (coverage={audit.coverage_pct}% of "
            f"{audit.total_binding_sentences} binding sentences) in {time.time() - t0:.1f}s. "
            f"Verifying against Medi-Cal P&Ps..."
        )

        def verify_one(obl):
            assess = verify_requirement(
                requirement_text=f"{obl.title}: {obl.obligation_text}",
                context_label=f"CalAIM ECM Policy Guide (Updated January 2026) — {sec_title}",
                source_reference=f"ECM Policy Guide (Jan 2026), p. {obl.source_page} [{obl.strength}]",
                regulatory_date="January 2026",
                top_k=9,
                medi_cal_only=True,
            )
            return {"obligation": obl.model_dump(), "assessment": assess.model_dump()}

        with ThreadPoolExecutor(max_workers=6) as pool:
            results = list(pool.map(verify_one, obligations))

        existing[sec_id] = {
            "section_id": sec_id,
            "section_title": sec_title,
            "source_pages": [p["page_number"] for p in src_pages],
            "coverage_audit": audit.model_dump(),
            "results": results,
        }
        out_path.write_text(json.dumps({"sections": existing}, indent=2))
        counts: dict[str, int] = {}
        for r in results:
            st = r["assessment"]["status"]
            counts[st] = counts.get(st, 0) + 1
        print(f"  [ECM] {sec_id} DONE in {time.time() - t0:.1f}s -> {counts}")


if __name__ == "__main__":
    force = "--force" in sys.argv
    precompute_srf(force=force)
    precompute_ecm(force=force)
    print("ALL BASELINES PRECOMPUTED!")
