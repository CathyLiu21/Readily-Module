"""
Trust-First Compliance Verifier & Policy Update Brief Generator powered by Gemini.

Key reliability upgrades:
  - Medi-Cal program scoping (filters out OneCare MA.* and PACE PA.* policies from Medi-Cal audits)
  - Two-stage retrieval: passes the FULL primary policy (when <= 24 pages, e.g., all 18 pages of GG.1503
    or all 22 pages of GG.1354) alongside cross-document hits so mid-document contradictions are never missed
  - Strict server-side validation of policy_id / page_number on both evidence and contradiction_flags (zero 404s!)
"""

from __future__ import annotations

import json
import time

from google.genai import types

from backend.config import get_gen_client
from backend.models import (
    CandidatePageRef,
    ComplianceAssessment,
    LLMComplianceVerdict,
    PolicyUpdateBrief,
)
from backend.services.budget import record_llm_usage, resolve_model_and_check_budget
from backend.services.search import PageRecord, get_search_index, resolve_and_verify_quote

VERIFIER_SYSTEM_PROMPT = """You are a meticulous California Medi-Cal Managed Care compliance analyst assistant supporting Alex at CalOptima Health.
Alex's #1 rule: "When I get it wrong, we get a finding from DHCS. I would rather be thorough and honest about gaps than fast and wrong."

You will be given:
1. A specific DHCS regulatory requirement (either a Submission Review Form question or an extracted obligation from a DHCS Policy Guide).
2. Medi-Cal-applicable CalOptima Health P&P pages — including the FULL primary policy when applicable, plus top cross-document hits (e.g., AA.1000 Glossary, related billing/clinical policies).

Your strict rules:
- NEVER fabricate or paraphrase a quote. Every `quote` in `evidence` MUST be copied VERBATIM (character-for-character substring) from the provided page text (not from table pipe characters unless verbatim). Keep quotes focused (1-4 sentences max) so they highlight cleanly.
- ONLY cite CalOptima Policy IDs that actually appear in the provided headers (e.g., GG.1503, AA.1000).
- Break multi-part requirements into atomic `sub_checks` (2-5 items) and honestly mark each `MET`, `PARTIAL`, or `MISSING`.
- Determine overall `status` rigorously:
  * `COMPLIANT`: Every material element of the requirement is explicitly stated in the Medi-Cal P&Ps with no unresolved internal contradiction. (`suggested_answer = "Yes"`)
  * `PARTIAL`: Some elements are covered, or the policy covers the concept generally but omits specific DHCS numbers/lists/timeframes/new 2025-2026 rules. (`suggested_answer = "Needs Review"` or `"No"`)
  * `GAP`: The requirement is absent from the retrieved Medi-Cal P&Ps. (`suggested_answer = "No"`)
  * `CONTRADICTION_RISK`: One P&P page appears to satisfy the requirement, but another sentence/page in the same or another CalOptima Medi-Cal P&P (or Glossary AA.1000) qualifies, restricts, or contradicts it (e.g., conflicting timeframe, conflicting definition, or conflicting rule). (`suggested_answer = "Needs Review"`)
- Explicitly populate `terminology_flags` whenever DHCS uses one term and CalOptima's P&P uses another (e.g., "retrospective request" vs "post-service review", "streamlined authorization" vs "presumptive authorization", "dual eligible" vs "Medi-Medi").
- For `contradiction_flags`:
  * Use `conflict_type = "INTERNAL_POLICY_CONFLICT"` when two CalOptima P&P pages conflict with each other (BOTH `policy_a` and `policy_b` MUST be CalOptima Policy IDs from the provided headers).
  * Use `conflict_type = "REGULATORY_MISMATCH"` when a CalOptima P&P explicitly states a rule that conflicts with the DHCS APL / Policy Guide (put the CalOptima Policy ID in `policy_a` and the DHCS source like `APL 25-008` or `ECM Guide` in `policy_b`).
- Be concise, precise, and audit-ready.
"""


def _format_context_pages(pages: list[PageRecord]) -> str:
    blocks: list[str] = []
    for p in pages:
        header = (
            f"=== POLICY {p.policy_id} [{p.applicable_to}] | {p.policy_title} | "
            f"Revised: {p.revised_date or 'Unknown'} | Page {p.page_number} of {p.page_count} ==="
        )
        blocks.append(f"{header}\n{p.text[:4500]}")
    return "\n\n".join(blocks)


def verify_requirement(
    requirement_text: str,
    context_label: str = "DHCS Regulatory Requirement",
    source_reference: str = "",
    regulatory_date: str = "2025/2026",
    top_k: int = 10,
    medi_cal_only: bool = True,
) -> ComplianceAssessment:
    index = get_search_index()

    # Stage 1: Fast hybrid retrieval scoped to Medi-Cal P&Ps (include domain label so program-specific
    # questions that omit the program name still retrieve the core program P&P alongside general ones)
    search_query = f"{context_label}: {requirement_text}" if context_label else requirement_text
    ranked_hits = index.hybrid_search(
        search_query,
        top_k=max(top_k, 12),
        expand_neighbors=False,
        max_per_policy=4,
        medi_cal_only=medi_cal_only,
    )

    # Stage 2: Full primary policy context expansion (pick highest-ranked policy in top 3 with <= 24 pages)
    context_pages: list[PageRecord] = []
    seen_keys: set[tuple[str, int]] = set()
    full_primary_id: str | None = None
    full_primary_pages: int = 0

    for cand in ranked_hits[:3]:
        cand_meta = index.policies[cand.policy_id]
        if cand_meta["page_count"] <= 24:
            all_primary = index.fetch_all_pages(cand.policy_id)
            full_primary_id = cand.policy_id
            full_primary_pages = len(all_primary)
            for p in all_primary:
                context_pages.append(p)
                seen_keys.add((p.policy_id, p.page_number))
            break

    # Append top cross-document hits from other Medi-Cal policies (up to 8 extra pages)
    secondary_added = 0
    for hit in ranked_hits:
        key = (hit.policy_id, hit.page_number)
        if key in seen_keys:
            continue
        context_pages.append(hit)
        seen_keys.add(key)
        secondary_added += 1
        if full_primary_id and secondary_added >= 8:
            break

    context_str = _format_context_pages(context_pages)

    scope_note = (
        f"Full {full_primary_pages}-page primary policy {full_primary_id} + {secondary_added} cross-policy pages loaded."
        if full_primary_id
        else f"{len(context_pages)} top Medi-Cal P&P pages loaded."
    )

    prompt = f"""Regulatory Context: {context_label}
Source Reference: {source_reference or 'N/A'} (Regulatory Date: {regulatory_date})
Context Scope: {scope_note}

REQUIREMENT TO VERIFY:
{requirement_text}

RETRIEVED CALOPTIMA HEALTH MEDI-CAL P&P PAGES:
{context_str}

Analyze strictly against the retrieved P&P pages above and return the structured compliance assessment."""

    vertex_model, model_entry = resolve_model_and_check_budget()
    client = get_gen_client()
    verdict: LLMComplianceVerdict | None = None
    for attempt in range(3):
        try:
            resp = client.models.generate_content(
                model=vertex_model,
                contents=prompt,
                config=types.GenerateContentConfig(
                    system_instruction=VERIFIER_SYSTEM_PROMPT,
                    response_mime_type="application/json",
                    response_schema=LLMComplianceVerdict,
                    temperature=0.1,
                ),
            )
            record_llm_usage(model_entry, getattr(resp, "usage_metadata", None))
            verdict = LLMComplianceVerdict.model_validate_json(resp.text)
            break
        except Exception:
            if attempt == 2:
                raise
            time.sleep(1.5 * (attempt + 1))

    assert verdict is not None

    # Server-side quote verification, page-snap correction & strict policy_id validation
    page_lookup = {(p.policy_id, p.page_number): p for p in context_pages}
    valid_evidence = []
    for ev in verdict.evidence:
        if ev.policy_id not in index.policies:
            continue
        rec, is_verified = resolve_and_verify_quote(
            index, ev.policy_id, ev.page_number, ev.quote, page_lookup=page_lookup
        )
        if rec is not None:
            ev.policy_title = rec.policy_title
            ev.revised_date = rec.revised_date
            ev.page_number = rec.page_number
            ev.quote_verified = is_verified
            valid_evidence.append(ev)
    verdict.evidence = valid_evidence

    gap_check = (
        index.run_gap_corpus_check(requirement_text, seen_keys)
        if verdict.status == "GAP"
        else None
    )

    for cf in verdict.contradiction_flags:
        meta_a = index.policies.get(cf.policy_a)
        meta_b = index.policies.get(cf.policy_b)
        cf.policy_a_valid = bool(meta_a and 1 <= cf.page_a <= meta_a["page_count"])
        cf.policy_b_valid = bool(meta_b and 1 <= cf.page_b <= meta_b["page_count"])
        if not (cf.policy_a_valid and cf.policy_b_valid):
            cf.conflict_type = "REGULATORY_MISMATCH"

    candidates = [
        CandidatePageRef(
            policy_id=p.policy_id,
            policy_title=p.policy_title,
            revised_date=p.revised_date,
            applicable_to=p.applicable_to,
            page_number=p.page_number,
            score=round(p.score, 4),
            rel_path=p.rel_path,
        )
        for p in ranked_hits[:10]
    ]

    return ComplianceAssessment(
        **verdict.model_dump(),
        retrieved_candidates=candidates,
        full_primary_policy_id=full_primary_id,
        full_primary_policy_pages=full_primary_pages,
        gap_corpus_check=gap_check,
    )


def generate_policy_update_brief(
    requirement_text: str,
    source_reference: str,
    assessment: ComplianceAssessment,
) -> PolicyUpdateBrief:
    """Draft an actionable Policy Update Ticket / Redline Brief for a compliance gap."""
    prompt = f"""You are a senior Medi-Cal healthcare compliance writer at CalOptima Health.
Alex (compliance analyst) identified a compliance gap or outdated P&P clause and needs a crisp, ready-to-send Policy Update Brief for the internal Policy Owner.

DHCS REQUIREMENT ({source_reference}):
{requirement_text}

COMPLIANCE ASSESSMENT:
{json.dumps(assessment.model_dump(exclude={'retrieved_candidates', 'gap_corpus_check'}), indent=2)}

Draft a concrete Policy Update Brief identifying:
- The best existing CalOptima Medi-Cal Policy ID to update (based on the evidence/candidates, or NEW POLICY if none fits)
- Priority (High for mandatory/statutory gaps or audit-finding risks; Medium for partial/terminology updates; Low for clarifications)
- Exact gap summary & regulatory basis
- Current P&P language (or "Not currently addressed in existing P&P")
- Ready-to-insert suggested policy redline language written in CalOptima Health's formal P&P style ("CalOptima Health shall...")
- Brief operational implementation notes for the policy owner."""

    vertex_model, model_entry = resolve_model_and_check_budget()
    client = get_gen_client()
    resp = client.models.generate_content(
        model=vertex_model,
        contents=prompt,
        config=types.GenerateContentConfig(
            response_mime_type="application/json",
            response_schema=PolicyUpdateBrief,
            temperature=0.2,
        ),
    )
    record_llm_usage(model_entry, getattr(resp, "usage_metadata", None))
    return PolicyUpdateBrief.model_validate_json(resp.text)
