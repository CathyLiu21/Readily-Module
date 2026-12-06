from __future__ import annotations

from typing import Literal
from pydantic import BaseModel, Field


class SubClauseCheck(BaseModel):
    clause: str = Field(description="A single atomic requirement extracted from the question or obligation.")
    status: Literal["MET", "PARTIAL", "MISSING"] = Field(description="Whether the retrieved P&Ps satisfy this clause.")
    note: str = Field(description="Concise explanation referencing Policy ID and page number.")


class EvidenceItem(BaseModel):
    policy_id: str = Field(description="CalOptima Policy ID, e.g., GG.1503 or AA.1000")
    policy_title: str = Field(description="Policy title")
    revised_date: str = Field(default="", description="Policy revised date, e.g., 09/01/2024")
    page_number: int = Field(description="1-based PDF page number where the quote appears")
    quote: str = Field(description="Exact verbatim quote copied directly from the provided policy page text")
    relevance_note: str = Field(description="Why this quote supports, partially supports, or contradicts the requirement")
    quote_verified: bool = Field(default=False, description="Server-side substring verification flag")


class TerminologyFlag(BaseModel):
    regulator_term: str = Field(description="Term used by DHCS in the questionnaire or Policy Guide")
    plan_term: str = Field(description="Different or related term used in CalOptima's P&P")
    explanation: str = Field(description="Why the analyst should review whether these terms are legally equivalent")


class ContradictionFlag(BaseModel):
    conflict_type: Literal["INTERNAL_POLICY_CONFLICT", "REGULATORY_MISMATCH"] = Field(
        default="INTERNAL_POLICY_CONFLICT",
        description="INTERNAL_POLICY_CONFLICT when two CalOptima P&P pages conflict; REGULATORY_MISMATCH when a CalOptima P&P conflicts with a DHCS APL/Policy Guide.",
    )
    description: str = Field(description="Clear description of the potential contradiction, exception, or caveat")
    policy_a: str = Field(description="CalOptima Policy ID involved (e.g., GG.1503)")
    page_a: int = Field(description="1-based page number in policy_a")
    policy_b: str = Field(description="Second CalOptima Policy ID (for internal conflict) or DHCS ref (e.g., APL 25-008) for regulatory mismatch")
    page_b: int = Field(description="1-based page number in policy_b")
    policy_a_valid: bool = Field(default=False, description="Server-validated: true iff policy_a exists in policies.db")
    policy_b_valid: bool = Field(default=False, description="Server-validated: true iff policy_b exists in policies.db")


class LLMComplianceVerdict(BaseModel):
    """Schema strictly enforced on Gemini structured output."""
    status: Literal["COMPLIANT", "PARTIAL", "GAP", "CONTRADICTION_RISK"]
    suggested_answer: Literal["Yes", "No", "Needs Review"]
    confidence: Literal["High", "Medium", "Low"]
    summary: str = Field(description="2-3 crisp sentences explaining the finding for a compliance analyst.")
    suggested_citation: str = Field(
        description="Submission-ready citation string, e.g., 'GG.1503, pp. 2-3; AA.1000, p. 35' or 'No compliant P&P citation found — update required'"
    )
    sub_checks: list[SubClauseCheck] = Field(default_factory=list)
    evidence: list[EvidenceItem] = Field(default_factory=list)
    terminology_flags: list[TerminologyFlag] = Field(default_factory=list)
    contradiction_flags: list[ContradictionFlag] = Field(default_factory=list)
    recommended_action: str = Field(
        default="",
        description="If PARTIAL, GAP, or CONTRADICTION_RISK, concrete guidance on what P&P needs updating. Empty if COMPLIANT.",
    )


class CandidatePageRef(BaseModel):
    policy_id: str
    policy_title: str
    revised_date: str
    applicable_to: str = "Medi-Cal"
    page_number: int
    score: float
    rel_path: str


class CorpusTermHit(BaseModel):
    term: str
    page_hits: int
    policy_hits: int


class GapCorpusCheck(BaseModel):
    medi_cal_policies_scanned: int
    medi_cal_pages_scanned: int
    checked_terms: list[CorpusTermHit] = Field(default_factory=list)
    unretrieved_pages: list[CandidatePageRef] = Field(default_factory=list)
    summary_note: str = ""


class ComplianceAssessment(LLMComplianceVerdict):
    retrieved_candidates: list[CandidatePageRef] = Field(default_factory=list)
    full_primary_policy_id: str | None = None
    full_primary_policy_pages: int = 0
    gap_corpus_check: GapCorpusCheck | None = None


class ExtractedObligation(BaseModel):
    id: str = Field(description="Short sequential ID like OBL-1, OBL-2")
    title: str = Field(description="Short 4-9 word title summarizing the obligation")
    obligation_text: str = Field(description="Clear, standalone statement of the concrete MCP obligation")
    strength: Literal["MANDATORY", "EXPECTED", "RECOMMENDED"] = Field(
        description="MANDATORY for must/shall/may not/required; EXPECTED for should/expected; RECOMMENDED for encouraged/may"
    )
    is_jan_2026_update: bool = Field(
        description="True if this obligation comes from a section or clause marked Updated January 2026 or effective 2025/2026"
    )
    category: str = Field(description="Short category like Eligibility, Authorization, Referral Standards, Outreach, Overlaps, Data Sharing, Oversight")
    source_page: int = Field(description="1-based page number in ECM Policy Guidelines.pdf (or 1 for custom text)")
    source_excerpt: str = Field(description="Exact verbatim excerpt from the source paragraph supporting this extracted obligation")


class ExtractedObligationList(BaseModel):
    obligations: list[ExtractedObligation]


class UncoveredBindingSentence(BaseModel):
    page_number: int
    sentence: str


class CoverageAudit(BaseModel):
    total_binding_sentences: int
    covered_binding_sentences: int
    coverage_pct: float
    uncovered_samples: list[UncoveredBindingSentence] = Field(default_factory=list)


class ObligationGapResult(BaseModel):
    obligation: ExtractedObligation
    assessment: ComplianceAssessment


class PolicyUpdateBrief(BaseModel):
    target_policy_id: str = Field(description="Most appropriate CalOptima Policy ID to update, or NEW POLICY")
    target_policy_title: str
    current_revised_date: str
    priority: Literal["High", "Medium", "Low"]
    gap_summary: str
    regulatory_basis: str
    current_policy_language: str
    suggested_redline_language: str = Field(description="Concrete policy text ready to insert/revise in the P&P")
    implementation_notes: str


class AnalystReviewRecord(BaseModel):
    item_key: str
    decision: Literal["APPROVED_YES", "CONFIRMED_GAP", "FLAGGED_OWNER"]
    citation: str = ""
    notes: str = ""
    requirement_text: str = ""
    ai_status: str = ""
    ai_citation: str = ""
    updated_at: str = ""


# API Request Schemas
class AnalyzeRequirementRequest(BaseModel):
    requirement_text: str
    context_label: str = "Custom Regulatory Requirement"
    source_reference: str = ""
    regulatory_date: str = "2025/2026"


class ExtractEcmSectionRequest(BaseModel):
    section_id: str | None = None
    start_page: int | None = None
    end_page: int | None = None
    custom_text: str | None = None
    max_obligations: int = 36


class UpdateLLMSettingsRequest(BaseModel):
    active_model: str | None = None
    budget_limit_usd: float | None = None
    reset_spend: bool = False


class PolicyUpdateBriefRequest(BaseModel):
    requirement_text: str
    source_reference: str
    assessment: ComplianceAssessment
