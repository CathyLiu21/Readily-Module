import type {
  AnalystReview,
  AppStats,
  ComplianceAssessment,
  EcmGuidePayload,
  EcmSectionResult,
  LLMSettingsState,
  PolicyPageDetail,
  PolicyUpdateBrief,
  SearchHit,
  SrfPayload,
} from '../types';

function notifyUsageChanged() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('llm-usage-updated'));
  }
}

async function fetchJson<T>(url: string, init?: RequestInit, tracksLlm = false): Promise<T> {
  try {
    const res = await fetch(url, init);
    if (!res.ok) {
      const txt = await res.text();
      try {
        const parsed = JSON.parse(txt);
        if (parsed?.detail) throw new Error(String(parsed.detail));
      } catch (inner) {
        if (inner instanceof Error && !txt.startsWith('{')) {
          throw inner;
        }
        if (inner instanceof Error && txt.includes('"detail"')) {
          throw inner;
        }
      }
      throw new Error(txt || `Request failed: ${res.status}`);
    }
    return (await res.json()) as T;
  } finally {
    if (tracksLlm) notifyUsageChanged();
  }
}

export const api = {
  getStats: () => fetchJson<AppStats>('/api/stats'),
  getSrf: () => fetchJson<SrfPayload>('/api/srf'),
  getSrfPage: (pageNumber: number) =>
    fetchJson<{ page_number: number; total_pages: number; text: string }>(
      `/api/srf/page/${pageNumber}`
    ),
  getLlmSettings: () => fetchJson<LLMSettingsState>('/api/llm-settings'),
  updateLlmSettings: (body: {
    active_model?: string;
    budget_limit_usd?: number;
    reset_spend?: boolean;
  }) =>
    fetchJson<LLMSettingsState>('/api/llm-settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),

  analyzeSrfQuestion: (questionId: number) =>
    fetchJson<ComplianceAssessment>(`/api/srf/${questionId}/analyze`, { method: 'POST' }, true),

  getEcmGuide: () => fetchJson<EcmGuidePayload>('/api/ecm/guide'),
  getEcmPage: (pageNumber: number) =>
    fetchJson<{ page_number: number; text: string }>(`/api/ecm/page/${pageNumber}`),
  extractAndCheckEcm: (body: {
    section_id?: string;
    start_page?: number;
    end_page?: number;
    custom_text?: string;
    max_obligations?: number;
  }) =>
    fetchJson<EcmSectionResult>(
      '/api/ecm/extract-and-check',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      true
    ),

  analyzeCustom: (body: {
    requirement_text: string;
    context_label?: string;
    source_reference?: string;
  }) =>
    fetchJson<ComplianceAssessment>(
      '/api/analyze',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      true
    ),

  draftBrief: (body: {
    requirement_text: string;
    source_reference: string;
    assessment: ComplianceAssessment;
  }) =>
    fetchJson<PolicyUpdateBrief>(
      '/api/brief',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      true
    ),

  getReviews: () => fetchJson<{ reviews: Record<string, AnalystReview> }>('/api/reviews'),
  saveReview: (itemKey: string, review: AnalystReview) =>
    fetchJson<{ review: AnalystReview }>(`/api/reviews/${encodeURIComponent(itemKey)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        item_key: itemKey,
        decision: review.decision,
        citation: review.citation,
        notes: review.notes,
        requirement_text: review.requirement_text ?? '',
        ai_status: review.ai_status ?? '',
        ai_citation: review.ai_citation ?? '',
        updated_at: review.updatedAt,
      }),
    }),

  getPolicyPage: (policyId: string, pageNumber: number) =>
    fetchJson<PolicyPageDetail>(
      `/api/policies/${encodeURIComponent(policyId)}/page/${pageNumber}`
    ),

  searchCorpus: (q: string, limit = 15, mediCalOnly = false) =>
    fetchJson<{ query: string; medi_cal_only?: boolean; hits: SearchHit[] }>(
      `/api/search?q=${encodeURIComponent(q)}&limit=${limit}&medi_cal_only=${mediCalOnly}`
    ),
};

const STORAGE_KEY = 'readily_alex_reviews_v1';

export function loadReviews(): Record<string, AnalystReview> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function saveReviews(reviews: Record<string, AnalystReview>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(reviews));
  } catch {
    // ignore quota errors
  }
}

export function downloadCsv(filename: string, headers: string[], rows: string[][]): void {
  const esc = (v: string) => `"${(v ?? '').replace(/"/g, '""')}"`;
  const lines = [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))];
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
