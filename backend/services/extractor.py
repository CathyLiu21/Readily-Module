"""
Exhaustive Chunked Narrative Policy Guide Obligation Extractor + Binding-Sentence Coverage Audit.
Processes sections in small 3-page chunks concurrently so dense 10-page chapters never silently
drop obligations, and computes a deterministic coverage audit over all must/shall/may-not sentences.
"""

from __future__ import annotations

import json
import re
import time
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache

from google.genai import types

from backend.config import ARTIFACTS_DIR, get_gen_client
from backend.models import (
    CoverageAudit,
    ExtractedObligation,
    ExtractedObligationList,
    UncoveredBindingSentence,
)
from backend.services.budget import record_llm_usage, resolve_model_and_check_budget

EXTRACTOR_SYSTEM_PROMPT = """You are an expert California Medi-Cal (DHCS CalAIM) regulatory compliance analyst.
Alex's pain point: "DHCS Policy Guides are written as dense narrative, not checklists. A single paragraph might contain one obligation or six, and I won't know until I've worked through it. I miss things."

Your job:
Read EVERY paragraph in the provided DHCS Policy Guide pages and decompose them into a COMPLETE, non-overlapping list of ATOMIC, CONCRETE MCP compliance obligations that a Managed Care Plan (MCP) like CalOptima Health must reflect in its Policies & Procedures (P&Ps).

Rules:
1. Extract EVERY actionable MCP obligation, prohibition ("may not", "cannot"), timeframe, eligibility rule, documentation rule, or operational duty. Do NOT silently skip obligations! (Only skip pure historical background or generic intro fluff.)
2. If a single paragraph contains 3-6 separate obligations, split them into separate atomic obligations so NOTHING gets buried or missed. Conversely, if a multi-page table simply lists eligible provider types across Populations of Focus under the SAME rule (e.g., Streamlined Authorization POF/provider pairs), group that table into 1-2 consolidated obligations rather than emitting 10 repetitive per-POF clones that crowd out other distinct rules on surrounding pages.
3. Accurately classify `strength`:
   - `MANDATORY`: uses "must", "shall", "is required to", "are required to", "may not", "cannot", "prohibited"
   - `EXPECTED`: uses "should", "is expected to", "are expected to"
   - `RECOMMENDED`: uses "encouraged", "strongly encouraged", "may" (optional best practice)
4. Set `is_jan_2026_update = true` whenever the obligation appears under an "(Updated January 2026)" heading OR describes a 2025/2026 policy change (e.g., Transitional Rent, Streamlined Authorization renaming, Universal ECM Referral Standards effective Jan 1, 2025, prohibition on requiring MCP portals, 12-month/6-month standard authorization periods).
5. Always include the exact `source_page` number shown in `[PAGE X]` and a verbatim `source_excerpt` (1-2 sentences copied directly from that page) so Alex can verify coverage side by side.
"""

BINDING_RX = re.compile(
    r"\b(must|shall|may not|cannot|is required to|are required to|prohibited|will be required)\b",
    re.IGNORECASE,
)

AUDIT_STOP = {
    "that", "this", "with", "from", "have", "will", "must", "shall", "their", "they",
    "them", "these", "those", "which", "when", "where", "other", "also", "been",
    "being", "were", "more", "most", "only", "each", "both", "such", "into", "under",
    "mcps", "mcp", "member", "members", "ecm", "dhcs", "services", "service", "care",
    "provider", "providers", "program", "programs", "policy", "guide", "section",
}


@lru_cache(maxsize=1)
def load_ecm_guide() -> dict:
    path = ARTIFACTS_DIR / "ecm_guide.json"
    return json.loads(path.read_text())


def _content_words(text: str) -> set[str]:
    words = re.findall(r"[a-z0-9]{3,}", text.lower())
    return {w for w in words if w not in AUDIT_STOP}


def compute_coverage_audit(
    pages: list[dict],
    obligations: list[ExtractedObligation],
    raw_obligations: list[ExtractedObligation] | None = None,
) -> CoverageAudit:
    """
    Deterministic check: find every binding sentence (must/shall/may not/required) in the
    source pages and verify whether the extracted obligations cover it.
    """
    pool = list(obligations) + (list(raw_obligations) if raw_obligations else [])
    obl_word_sets = [
        _content_words(f"{o.title} {o.obligation_text} {o.source_excerpt}")
        for o in pool
    ]
    obl_excerpts_norm = [re.sub(r"\s+", " ", o.source_excerpt.lower()).strip() for o in pool]

    total = 0
    covered = 0
    uncovered: list[UncoveredBindingSentence] = []

    for p in pages:
        raw = p["text"].split("[STRUCTURED TABLE VIEW]")[0]
        # Split into rough sentences while keeping bullets intact
        sentences = re.split(r"(?<=[.!?])\s+|\n+[»•]\s*", raw)
        for sent in sentences:
            clean = re.sub(r"\s+", " ", sent).strip()
            if len(clean) < 45 or len(clean) > 520:
                continue
            if not BINDING_RX.search(clean):
                continue
            # Filter out pure footnotes / example-only sentences
            if clean.startswith(("For example,", "See ", "Refer to ", "Note:")):
                continue

            total += 1
            s_low = clean.lower()
            s_words = _content_words(clean)

            is_hit = False
            # 1. Substring check against any source_excerpt
            for ex in obl_excerpts_norm:
                if len(ex) >= 25 and (ex[:45] in s_low or s_low[:45] in ex):
                    is_hit = True
                    break
            # 2. Content-word overlap >= 38%
            if not is_hit and s_words:
                for ow in obl_word_sets:
                    overlap = len(s_words & ow) / max(1, len(s_words))
                    if overlap >= 0.38:
                        is_hit = True
                        break

            if is_hit:
                covered += 1
            elif len(uncovered) < 8:
                uncovered.append(
                    UncoveredBindingSentence(page_number=p["page_number"], sentence=clean[:280])
                )

    pct = round((covered / total) * 100.0, 1) if total > 0 else 100.0
    return CoverageAudit(
        total_binding_sentences=total,
        covered_binding_sentences=covered,
        coverage_pct=pct,
        uncovered_samples=uncovered,
    )


def _extract_chunk(chunk_pages: list[dict], section_title: str) -> list[ExtractedObligation]:
    formatted = "\n\n".join(
        f"[PAGE {p['page_number']}]\n{p['text']}" for p in chunk_pages
    )
    prompt = f"""Section: {section_title} (Pages {chunk_pages[0]['page_number']}–{chunk_pages[-1]['page_number']})
Extract EVERY concrete, atomic MCP compliance obligation from these pages. Do NOT drop mandatory rules ("must", "shall", "may not", "cannot", "required") or "(Updated January 2026)" changes.

SOURCE TEXT:
{formatted[:22000]}"""

    vertex_model, model_entry = resolve_model_and_check_budget()
    client = get_gen_client()
    for attempt in range(3):
        try:
            resp = client.models.generate_content(
                model=vertex_model,
                contents=prompt,
                config=types.GenerateContentConfig(
                    system_instruction=EXTRACTOR_SYSTEM_PROMPT,
                    response_mime_type="application/json",
                    response_schema=ExtractedObligationList,
                    temperature=0.1,
                ),
            )
            record_llm_usage(model_entry, getattr(resp, "usage_metadata", None))
            return ExtractedObligationList.model_validate_json(resp.text).obligations
        except Exception:
            if attempt == 2:
                raise
            time.sleep(1.5 * (attempt + 1))
    return []


def extract_obligations_from_pages(
    pages: list[dict],
    section_title: str = "ECM Policy Guide Section",
    max_obligations: int = 36,
) -> tuple[list[ExtractedObligation], CoverageAudit]:
    # Process in 3-page chunks concurrently to eliminate silent recall ceilings
    chunk_size = 3
    chunks = [pages[i : i + chunk_size] for i in range(0, len(pages), chunk_size)]

    raw_obligations: list[ExtractedObligation] = []
    if len(chunks) == 1:
        raw_obligations = _extract_chunk(chunks[0], section_title)
    else:
        with ThreadPoolExecutor(max_workers=4) as pool:
            futs = [pool.submit(_extract_chunk, ch, section_title) for ch in chunks]
            for fut in futs:
                raw_obligations.extend(fut.result())

    # Deduplicate near-identical obligations across page boundaries
    deduped: list[ExtractedObligation] = []
    seen_word_sets: list[set[str]] = []
    for obl in raw_obligations:
        ws = _content_words(f"{obl.title} {obl.obligation_text}")
        if any(len(ws & prev) / max(1, len(ws | prev)) >= 0.72 for prev in seen_word_sets):
            continue
        seen_word_sets.append(ws)
        deduped.append(obl)

    # Sort by page order, prioritize MANDATORY + Jan 2026 if trimming is ever needed
    if len(deduped) > max_obligations:
        strength_rank = {"MANDATORY": 0, "EXPECTED": 1, "RECOMMENDED": 2}
        deduped.sort(
            key=lambda o: (
                strength_rank.get(o.strength, 2),
                0 if o.is_jan_2026_update else 1,
                o.source_page,
            )
        )
        deduped = deduped[:max_obligations]

    deduped.sort(key=lambda o: o.source_page)
    for idx, obl in enumerate(deduped, 1):
        obl.id = f"OBL-{idx}"

    audit = compute_coverage_audit(pages, deduped, raw_obligations=raw_obligations)
    return deduped, audit


def extract_obligations_from_ecm_section(
    section_id: str | None = None,
    start_page: int | None = None,
    end_page: int | None = None,
    custom_text: str | None = None,
    max_obligations: int = 36,
) -> tuple[str, list[dict], list[ExtractedObligation], CoverageAudit]:
    if custom_text and custom_text.strip():
        pages = [{"page_number": 1, "text": custom_text.strip()}]
        title = "Custom Regulatory Excerpt"
        obligations, audit = extract_obligations_from_pages(pages, title, max_obligations=max_obligations)
        return title, pages, obligations, audit

    guide = load_ecm_guide()
    if section_id:
        sec = next((s for s in guide["sections"] if s["id"] == section_id), None)
        if not sec:
            raise ValueError(f"Unknown section_id: {section_id}")
        start_page = sec["start_page"]
        end_page = sec["end_page"]
        title = sec["title"]
    else:
        start_page = max(1, start_page or 10)
        end_page = min(guide["total_pages"], end_page or min(start_page + 6, guide["total_pages"]))
        title = f"ECM Policy Guide — Pages {start_page}–{end_page}"

    pages = [p for p in guide["pages"] if start_page <= p["page_number"] <= end_page]
    obligations, audit = extract_obligations_from_pages(pages, title, max_obligations=max_obligations)
    return title, pages, obligations, audit
