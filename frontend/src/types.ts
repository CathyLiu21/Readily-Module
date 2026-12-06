export type ComplianceStatus = 'COMPLIANT' | 'PARTIAL' | 'GAP' | 'CONTRADICTION_RISK';
export type SuggestedAnswer = 'Yes' | 'No' | 'Needs Review';

export interface SubClauseCheck {
  clause: string;
  status: 'MET' | 'PARTIAL' | 'MISSING';
  note: string;
}

export interface EvidenceItem {
  policy_id: string;
  policy_title: string;
  revised_date: string;
  page_number: number;
  quote: string;
  relevance_note: string;
  quote_verified: boolean;
}

export interface TerminologyFlag {
  regulator_term: string;
  plan_term: string;
  explanation: string;
}

export interface ContradictionFlag {
  conflict_type?: 'INTERNAL_POLICY_CONFLICT' | 'REGULATORY_MISMATCH';
  description: string;
  policy_a: string;
  page_a: number;
  policy_b: string;
  page_b: number;
  policy_a_valid?: boolean;
  policy_b_valid?: boolean;
}

export interface CandidatePageRef {
  policy_id: string;
  policy_title: string;
  revised_date: string;
  applicable_to?: string;
  page_number: number;
  score: number;
  rel_path: string;
}

export interface CorpusTermHit {
  term: string;
  page_hits: number;
  policy_hits: number;
}

export interface GapCorpusCheck {
  medi_cal_policies_scanned: number;
  medi_cal_pages_scanned: number;
  checked_terms: CorpusTermHit[];
  unretrieved_pages: CandidatePageRef[];
  summary_note: string;
}

export interface ComplianceAssessment {
  status: ComplianceStatus;
  suggested_answer: SuggestedAnswer;
  confidence: 'High' | 'Medium' | 'Low';
  summary: string;
  suggested_citation: string;
  sub_checks: SubClauseCheck[];
  evidence: EvidenceItem[];
  terminology_flags: TerminologyFlag[];
  contradiction_flags: ContradictionFlag[];
  recommended_action: string;
  retrieved_candidates: CandidatePageRef[];
  full_primary_policy_id?: string | null;
  full_primary_policy_pages?: number;
  gap_corpus_check?: GapCorpusCheck | null;
}

export interface SrfQuestionItem {
  id: number;
  question_text: string;
  apl_reference: string;
  category: string;
  source_page?: number;
  assessment: ComplianceAssessment | null;
}

export interface SrfPayload {
  form_title: string;
  apl_id: string;
  source_file: string;
  total_pages?: number;
  question_count: number;
  items: SrfQuestionItem[];
}

export interface EcmSectionMeta {
  id: string;
  title: string;
  start_page: number;
  end_page: number;
  page_count: number;
  has_jan_2026_update: boolean;
  jan_2026_highlights: string[];
  precomputed: boolean;
  precomputed_obligation_count: number;
}

export interface ExtractedObligation {
  id: string;
  title: string;
  obligation_text: string;
  strength: 'MANDATORY' | 'EXPECTED' | 'RECOMMENDED';
  is_jan_2026_update: boolean;
  category: string;
  source_page: number;
  source_excerpt: string;
}

export interface ObligationGapResult {
  obligation: ExtractedObligation;
  assessment: ComplianceAssessment;
}

export interface CoverageAudit {
  total_binding_sentences: number;
  covered_binding_sentences: number;
  coverage_pct: number;
  uncovered_samples: { page_number: number; sentence: string }[];
}

export interface EcmSectionResult {
  section_id: string;
  section_title: string;
  source_pages: number[];
  coverage_audit?: CoverageAudit;
  results: ObligationGapResult[];
}

export interface EcmGuidePayload {
  guide_title: string;
  updated: string;
  source_file: string;
  total_pages: number;
  sections: EcmSectionMeta[];
  baseline_results: Record<string, EcmSectionResult>;
}

export interface PolicyPageDetail {
  policy_id: string;
  policy_title: string;
  department: string;
  section: string;
  revised_date: string;
  applicable_to?: string;
  folder: string;
  rel_path: string;
  page_number: number;
  page_count: number;
  text: string;
}

export interface SearchHit {
  policy_id: string;
  policy_title: string;
  department: string;
  revised_date: string;
  applicable_to?: string;
  folder: string;
  rel_path: string;
  page_number: number;
  page_count: number;
  score: number;
  snippet: string;
}

export interface PolicyUpdateBrief {
  target_policy_id: string;
  target_policy_title: string;
  current_revised_date: string;
  priority: 'High' | 'Medium' | 'Low';
  gap_summary: string;
  regulatory_basis: string;
  current_policy_language: string;
  suggested_redline_language: string;
  implementation_notes: string;
}

export interface AnalystReview {
  decision: 'APPROVED_YES' | 'CONFIRMED_GAP' | 'FLAGGED_OWNER';
  citation: string;
  notes: string;
  requirement_text?: string;
  ai_status?: string;
  ai_citation?: string;
  updatedAt: string;
}

export interface AppStats {
  policies_count: number;
  medi_cal_policies_count?: number;
  pages_count: number;
  folders: Record<string, number>;
  srf_question_count: number;
  srf_precomputed_count: number;
  ecm_total_pages: number;
  ecm_sections_count: number;
  ecm_precomputed_sections: string[];
  model: string;
}

export interface LLMModelOption {
  id: string;
  vertex_model: string;
  label: string;
  input_per_1m: number;
  output_per_1m: number;
  context_window: string;
  best_for: string;
  disabled_in_demo?: boolean;
}

export interface LLMSettingsState {
  active_model: string;
  resolved_vertex_model: string;
  budget_limit_usd: number;
  spent_usd: number;
  remaining_usd: number;
  budget_exhausted: boolean;
  public_demo_mode?: boolean;
  live_llm_enabled?: boolean;
  total_input_tokens: number;
  total_output_tokens: number;
  call_count: number;
  updated_at: string;
  models: LLMModelOption[];
}
