"""
Deterministic Evaluation Harness for the Readily Compliance Workbench.

Evaluates:
1. 20-item hand-audited Golden Benchmark (`artifacts/golden_eval.json`):
   - Target Policy Retrieval Recall (was the expected governing policy placed in Gemini's context?)
   - False-Compliant Rate (Alex's #1 audit-finding metric: P(AI=COMPLIANT | Truth != COMPLIANT))
   - Binary Actionable Triage Accuracy (COMPLIANT vs. Needs Action [PARTIAL/GAP/CONTRADICTION_RISK])
   - Strict 4-Class Exact Status Match
2. Full-Corpus Structural & Citation Integrity across all 64 SRF questions + 74 ECM obligations:
   - Server-verified verbatim quote rate
   - Zero non-Medi-Cal (OneCare/PACE-only) policy leakage
   - Zero invalid policy_id / page_number links
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from backend.config import ARTIFACTS_DIR
from backend.services.search import get_search_index


def main() -> None:
    idx = get_search_index()
    golden = json.loads((ARTIFACTS_DIR / "golden_eval.json").read_text())["items"]
    srf = json.loads((ARTIFACTS_DIR / "srf_baseline.json").read_text())["results"]
    ecm = json.loads((ARTIFACTS_DIR / "ecm_baseline.json").read_text())["sections"]

    ecm_lookup: dict[tuple[str, str], dict] = {}
    for sid, sec in ecm.items():
        for r in sec["results"]:
            ecm_lookup[(sid, r["obligation"]["id"])] = r["assessment"]

    retrieval_hits = 0
    exact_4class = 0
    binary_triage = 0
    non_compliant_truth = 0
    false_compliants = 0
    disagreements: list[str] = []

    for item in golden:
        if item["source"] == "srf":
            pred = srf[item["key"]]
        else:
            pred = ecm_lookup[(item["section_id"], item["key"])]

        inspected_policies = {c["policy_id"] for c in pred.get("retrieved_candidates", [])}
        if pred.get("full_primary_policy_id"):
            inspected_policies.add(pred["full_primary_policy_id"])
        for ev in pred.get("evidence", []):
            inspected_policies.add(ev["policy_id"])

        expected_pols = set(item["expected_policies"])
        if inspected_policies & expected_pols:
            retrieval_hits += 1

        truth = item["expected_status"]
        ai_status = pred["status"]

        if truth != "COMPLIANT":
            non_compliant_truth += 1
            if ai_status == "COMPLIANT":
                false_compliants += 1

        truth_actionable = truth != "COMPLIANT"
        ai_actionable = ai_status != "COMPLIANT"
        if truth_actionable == ai_actionable:
            binary_triage += 1

        if truth == ai_status:
            exact_4class += 1
        else:
            disagreements.append(
                f"  - {item['eval_id']}: expected={truth}, ai={ai_status} "
                f"(contradiction_flags={len(pred.get('contradiction_flags', []))})"
            )

    # Full-baseline citation & scope hygiene audit
    srf_quotes_ok = sum(1 for a in srf.values() for e in a["evidence"] if e["quote_verified"])
    srf_quotes_tot = sum(len(a["evidence"]) for a in srf.values())
    ecm_quotes_ok = sum(
        1 for sec in ecm.values() for r in sec["results"] for e in r["assessment"]["evidence"] if e["quote_verified"]
    )
    ecm_quotes_tot = sum(
        len(r["assessment"]["evidence"]) for sec in ecm.values() for r in sec["results"]
    )

    non_medical_leaks = 0
    broken_links = 0
    all_assessments = list(srf.values()) + [
        r["assessment"] for sec in ecm.values() for r in sec["results"]
    ]
    for a in all_assessments:
        for ev in a["evidence"]:
            pid = ev["policy_id"]
            if pid not in idx.policies or not (1 <= ev["page_number"] <= idx.policies[pid]["page_count"]):
                broken_links += 1
            elif not idx.policies[pid]["is_medi_cal"]:
                non_medical_leaks += 1

    n = len(golden)
    print("=" * 68)
    print("READILY COMPLIANCE WORKBENCH — EVALUATION REPORT")
    print("=" * 68)
    print(f"Golden Benchmark Size         : {n} hand-audited items (16 SRF + 4 ECM)")
    print(f"Target Policy Retrieval Recall: {retrieval_hits}/{n} ({retrieval_hits / n * 100:.1f}%)")
    print(f"False-Compliant Rate          : {false_compliants}/{non_compliant_truth} ({false_compliants / non_compliant_truth * 100:.1f}%)  [0 = never missed a gap/conflict]")
    print(f"Binary Triage Accuracy        : {binary_triage}/{n} ({binary_triage / n * 100:.1f}%)  [Compliant vs. Needs Action]")
    print(f"Strict 4-Class Status Match   : {exact_4class}/{n} ({exact_4class / n * 100:.1f}%)")
    if disagreements:
        print("4-Class Nuance Notes:")
        for d in disagreements:
            print(d)
    print("-" * 68)
    print(f"Full Baseline Total Checked   : {len(srf)} SRF questions + {sum(len(s['results']) for s in ecm.values())} ECM obligations = {len(all_assessments)} items")
    print(f"SRF Verbatim Quotes Verified  : {srf_quotes_ok}/{srf_quotes_tot} ({srf_quotes_ok / srf_quotes_tot * 100:.1f}%)")
    print(f"ECM Verbatim Quotes Verified  : {ecm_quotes_ok}/{ecm_quotes_tot} ({ecm_quotes_ok / ecm_quotes_tot * 100:.1f}%)")
    print(f"Non-Medi-Cal Policy Leaks     : {non_medical_leaks}")
    print(f"Broken Citation Links (404s)  : {broken_links}")
    print("=" * 68)


if __name__ == "__main__":
    main()
