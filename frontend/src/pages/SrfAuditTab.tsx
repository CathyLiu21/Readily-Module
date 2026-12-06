import { useEffect, useMemo, useState } from 'react';
import {
  AlertOctagon,
  BookOpen,
  Check,
  Download,
  Plus,
  Repeat,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { api, downloadCsv } from '../lib/api';
import type {
  AnalystReview,
  ComplianceAssessment,
  SrfPayload,
  SrfQuestionItem,
} from '../types';
import { AssessmentDetail } from '../components/AssessmentDetail';
import { SourceInspector, type InspectorTarget } from '../components/SourceInspector';
import { StatusDot } from '../components/StatusBadge';

type FilterKey =
  | 'ALL'
  | 'NEEDS_ATTENTION'
  | 'COMPLIANT'
  | 'PARTIAL'
  | 'GAP'
  | 'CONTRADICTION_RISK'
  | 'TERMINOLOGY'
  | 'UNREVIEWED';

interface Props {
  srf: SrfPayload;
  onUpdateQuestionAssessment: (qId: number, assessment: ComplianceAssessment) => void;
  reviews: Record<string, AnalystReview>;
  onSaveReview: (key: string, review: AnalystReview) => void;
  focusQuestionId?: number | null;
}

const STATUS_PRIORITY: Record<string, number> = {
  CONTRADICTION_RISK: 0,
  GAP: 1,
  PARTIAL: 2,
  COMPLIANT: 3,
};

export function SrfAuditTab({
  srf,
  onUpdateQuestionAssessment,
  reviews,
  onSaveReview,
  focusQuestionId,
}: Props) {
  const [selectedId, setSelectedId] = useState<number>(focusQuestionId ?? srf.items[0]?.id ?? 1);
  const [filter, setFilter] = useState<FilterKey>('ALL');
  const [searchText, setSearchText] = useState('');
  const [sortRiskFirst, setSortRiskFirst] = useState(true);
  const [analyzingId, setAnalyzingId] = useState<number | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [inspector, setInspector] = useState<InspectorTarget | null>(null);

  useEffect(() => {
    if (focusQuestionId) {
      setFilter('ALL');
      setSearchText('');
      setCustomResult(null);
      setSelectedId(focusQuestionId);
    }
  }, [focusQuestionId]);

  // Custom question modal
  const [showCustomModal, setShowCustomModal] = useState(false);
  const [customQuery, setCustomQuery] = useState(
    'Does your P&P state that you will respond to retrospective authorization requests within 14 calendar days?'
  );
  const [customResult, setCustomResult] = useState<{
    text: string;
    assessment: ComplianceAssessment;
  } | null>(null);
  const [customLoading, setCustomLoading] = useState(false);

  const selectedItem: SrfQuestionItem | undefined = useMemo(
    () => srf.items.find((x) => x.id === selectedId) ?? srf.items[0],
    [srf.items, selectedId]
  );

  // Auto-open top evidence page (and dual-highlight same-page contradictions) whenever selected question changes
  useEffect(() => {
    const a = selectedItem?.assessment;
    const cf0 = a?.contradiction_flags?.[0];
    if (
      cf0 &&
      cf0.conflict_type !== 'REGULATORY_MISMATCH' &&
      cf0.policy_a === cf0.policy_b &&
      cf0.page_a === cf0.page_b
    ) {
      const samePageEvs = (a?.evidence ?? []).filter(
        (e) => e.policy_id === cf0.policy_a && e.page_number === cf0.page_a
      );
      if (samePageEvs.length >= 2) {
        setInspector({
          kind: 'policy',
          policyId: cf0.policy_a,
          pageNumber: cf0.page_a,
          highlightQuote: samePageEvs[0].quote,
          secondaryQuote: samePageEvs[1].quote,
        });
        return;
      }
    }

    const firstEv = a?.evidence?.[0];
    if (firstEv) {
      setInspector({
        kind: 'policy',
        policyId: firstEv.policy_id,
        pageNumber: firstEv.page_number,
        highlightQuote: firstEv.quote,
      });
    } else if (a?.retrieved_candidates?.[0]) {
      const c = a.retrieved_candidates[0];
      setInspector({
        kind: 'policy',
        policyId: c.policy_id,
        pageNumber: c.page_number,
      });
    }
  }, [selectedId]);

  const counts = useMemo(() => {
    let compliant = 0;
    let partial = 0;
    let gap = 0;
    let contradiction = 0;
    let terminology = 0;
    let reviewed = 0;

    for (const item of srf.items) {
      const st = item.assessment?.status;
      if (st === 'COMPLIANT') compliant++;
      else if (st === 'PARTIAL') partial++;
      else if (st === 'GAP') gap++;
      else if (st === 'CONTRADICTION_RISK') contradiction++;
      if ((item.assessment?.terminology_flags?.length ?? 0) > 0) terminology++;
      if (reviews[`srf-${item.id}`]) reviewed++;
    }
    return {
      total: srf.items.length,
      compliant,
      partial,
      gap,
      contradiction,
      terminology,
      reviewed,
      needsAttention: partial + gap + contradiction,
    };
  }, [srf.items, reviews]);

  const filteredItems = useMemo(() => {
    let list = srf.items.filter((item) => {
      const st = item.assessment?.status;
      if (filter === 'COMPLIANT' && st !== 'COMPLIANT') return false;
      if (filter === 'PARTIAL' && st !== 'PARTIAL') return false;
      if (filter === 'GAP' && st !== 'GAP') return false;
      if (filter === 'CONTRADICTION_RISK' && st !== 'CONTRADICTION_RISK') return false;
      if (filter === 'NEEDS_ATTENTION' && st === 'COMPLIANT') return false;
      if (filter === 'TERMINOLOGY' && (item.assessment?.terminology_flags?.length ?? 0) === 0)
        return false;
      if (filter === 'UNREVIEWED' && Boolean(reviews[`srf-${item.id}`])) return false;

      if (searchText.trim()) {
        const q = searchText.toLowerCase();
        return (
          String(item.id).includes(q) ||
          item.question_text.toLowerCase().includes(q) ||
          item.category.toLowerCase().includes(q) ||
          (item.assessment?.suggested_citation ?? '').toLowerCase().includes(q)
        );
      }
      return true;
    });

    if (sortRiskFirst) {
      list = [...list].sort(
        (a, b) =>
          (STATUS_PRIORITY[a.assessment?.status ?? 'PARTIAL'] ?? 9) -
          (STATUS_PRIORITY[b.assessment?.status ?? 'PARTIAL'] ?? 9)
      );
    }
    return list;
  }, [srf.items, filter, searchText, sortRiskFirst, reviews]);

  const handleReanalyze = async (qid: number) => {
    setAnalyzingId(qid);
    setActionError(null);
    try {
      const res = await api.analyzeSrfQuestion(qid);
      onUpdateQuestionAssessment(qid, res);
      if (res.evidence[0]) {
        setInspector({
          kind: 'policy',
          policyId: res.evidence[0].policy_id,
          pageNumber: res.evidence[0].page_number,
          highlightQuote: res.evidence[0].quote,
        });
      }
    } catch (e: unknown) {
      setActionError(e instanceof Error ? e.message : 'Live verification failed');
    } finally {
      setAnalyzingId(null);
    }
  };

  const handleRunCustom = async () => {
    if (!customQuery.trim()) return;
    setCustomLoading(true);
    setActionError(null);
    try {
      const assess = await api.analyzeCustom({
        requirement_text: customQuery,
        context_label: 'Ad-Hoc DHCS Questionnaire Check',
        source_reference: 'Custom Analyst Question',
      });
      setCustomResult({ text: customQuery, assessment: assess });
      if (assess.evidence[0]) {
        setInspector({
          kind: 'policy',
          policyId: assess.evidence[0].policy_id,
          pageNumber: assess.evidence[0].page_number,
          highlightQuote: assess.evidence[0].quote,
        });
      }
      setShowCustomModal(false);
    } catch (e: unknown) {
      setActionError(e instanceof Error ? e.message : 'Custom question verification failed');
      setShowCustomModal(false);
    } finally {
      setCustomLoading(false);
    }
  };

  const handleExportCsv = () => {
    const headers = [
      'Question #',
      'Category',
      'APL Reference',
      'Question',
      'AI Status',
      'AI Suggested Answer',
      'Alex Sign-Off',
      'Final Citation',
      'Primary Verbatim Quote',
      'Terminology / Contradiction Flags',
      'Analyst Notes',
    ];
    const rows = srf.items.map((item) => {
      const rev = reviews[`srf-${item.id}`];
      const a = item.assessment;
      const flags = [
        ...(a?.contradiction_flags ?? []).map((c) => `CONTRADICTION: ${c.description}`),
        ...(a?.terminology_flags ?? []).map((t) => `TERM: ${t.regulator_term} <-> ${t.plan_term}`),
      ].join(' | ');
      return [
        String(item.id),
        item.category,
        item.apl_reference,
        item.question_text,
        a?.status ?? 'UNANALYZED',
        a?.suggested_answer ?? '',
        rev?.decision ?? 'PENDING_REVIEW',
        rev?.citation ?? a?.suggested_citation ?? '',
        a?.evidence?.[0] ? `[${a.evidence[0].policy_id} p.${a.evidence[0].page_number}] ${a.evidence[0].quote}` : '',
        flags,
        rev?.notes ?? '',
      ];
    });
    downloadCsv('DHCS_APL_25-008_Hospice_SRF_Submission.csv', headers, rows);
  };

  return (
    <div className="flex h-full flex-col">
      {/* Triage Bar */}
      <div className="border-b border-slate-200 bg-white px-5 py-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-bold text-slate-900">
                APL 25-008: Hospice Services Submission Review Form
              </h2>
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-900">
                64 DHCS Questions · Checked vs. 373 P&amp;Ps
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Review progress */}
            <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1 text-xs">
              <span className="font-semibold text-slate-900">Alex Reviewed:</span>
              <span className="font-bold text-[#0F2942]">
                {counts.reviewed}/{counts.total}
              </span>
              <div className="h-1.5 w-16 overflow-hidden rounded-full bg-slate-200">
                <div
                  className="h-full bg-emerald-500 transition-all"
                  style={{ width: `${(counts.reviewed / Math.max(1, counts.total)) * 100}%` }}
                />
              </div>
            </div>

            <button
              onClick={() => setShowCustomModal(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-900 hover:bg-slate-50"
            >
              <Plus className="h-3.5 w-3.5" />
              Test Custom Question
            </button>

            <button
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F2942] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#173b5e]"
            >
              <Download className="h-3.5 w-3.5" />
              Export Submission CSV
            </button>
          </div>
        </div>

        {/* Slim Filter Pills */}
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          {(
            [
              ['ALL', `All (${counts.total})`, 'slate'],
              ['CONTRADICTION_RISK', `Contradictions (${counts.contradiction})`, 'orange'],
              ['GAP', `Gaps (${counts.gap})`, 'rose'],
              ['PARTIAL', `Partial (${counts.partial})`, 'amber'],
              ['COMPLIANT', `Compliant (${counts.compliant})`, 'emerald'],
            ] as [FilterKey, string, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              onClick={() => {
                setCustomResult(null);
                setFilter(key);
              }}
              className={`rounded-full px-3 py-1 text-[11px] font-semibold transition ${filter === key
                ? 'bg-[#0F2942] text-white'
                : 'border border-slate-300 bg-slate-50 text-slate-900 hover:bg-slate-100'
                }`}
            >
              {label}
            </button>
          ))}

          <label className="ml-auto inline-flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-slate-900">
            <input
              type="checkbox"
              checked={sortRiskFirst}
              onChange={(e) => setSortRiskFirst(e.target.checked)}
              className="rounded border-slate-300"
            />
            Risk-first order
          </label>
        </div>

        {actionError && (
          <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs text-rose-800">
            <span>{actionError}</span>
            <button onClick={() => setActionError(null)} className="text-rose-500 hover:text-rose-800">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* 3-Pane Split Workbench */}
      <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-12">
        {/* Left Pane: Question Queue */}
        <div className="flex min-h-0 flex-col overflow-hidden border-r border-slate-200 bg-white lg:col-span-3">
          <div className="border-b border-slate-200 p-2.5">
            <div className="relative">
              <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-800" />
              <input
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="Filter Q#, topic, policy ID..."
                className="w-full rounded-md border border-slate-300 bg-slate-50 py-1.5 pl-8 pr-3 text-xs text-slate-900 focus:border-[#0F2942] focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          <div className="flex-1 divide-y divide-slate-100 overflow-y-auto">
            {filteredItems.map((item) => {
              const active = !customResult && item.id === selectedItem?.id;
              const rev = reviews[`srf-${item.id}`];
              const hasContradiction = (item.assessment?.contradiction_flags?.length ?? 0) > 0;
              const hasTerm = (item.assessment?.terminology_flags?.length ?? 0) > 0;

              return (
                <button
                  key={item.id}
                  onClick={() => {
                    setCustomResult(null);
                    setSelectedId(item.id);
                  }}
                  className={`w-full px-3 py-2.5 text-left transition ${active ? 'bg-sky-50/90 border-l-3 border-l-[#0F2942]' : 'hover:bg-slate-50'
                    }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1.5">
                      <StatusDot status={item.assessment?.status} />
                      <span className="text-xs font-bold text-slate-950">Q{item.id}</span>
                      <span className="text-[10px] font-medium text-slate-800">{item.apl_reference}</span>
                    </div>
                    <div className="flex items-center gap-1">
                      {hasContradiction && (
                        <span title="Contradiction / Caveat Flag">
                          <AlertOctagon className="h-3.5 w-3.5 text-orange-500" />
                        </span>
                      )}
                      {hasTerm && (
                        <span title="Terminology Mismatch Flag">
                          <Repeat className="h-3.5 w-3.5 text-purple-500" />
                        </span>
                      )}
                      {rev && (
                        <span className="rounded-full bg-emerald-100 p-0.5 text-emerald-700" title="Reviewed by Alex">
                          <Check className="h-2.5 w-2.5" />
                        </span>
                      )}
                    </div>
                  </div>
                  <p className="mt-1 line-clamp-2 text-[11.5px] leading-snug text-slate-900">
                    {item.question_text}
                  </p>
                </button>
              );
            })}
            {filteredItems.length === 0 && (
              <div className="p-6 text-center text-xs font-medium text-slate-800">No questions match this filter.</div>
            )}
          </div>
        </div>

        {/* Center Pane: Assessment & Verification */}
        <div className="min-h-0 overflow-hidden border-r border-slate-200 lg:col-span-5">
          {customResult ? (
            <AssessmentDetail
              itemKey={`custom-${customResult.text.slice(0, 20)}`}
              headerBadge="Ad-Hoc Live Check"
              sourceRef="Live Gemini Verification vs. 373 CalOptima P&Ps"
              requirementText={customResult.text}
              assessment={customResult.assessment}
              review={reviews[`custom-${customResult.text.slice(0, 20)}`]}
              onSaveReview={onSaveReview}
              onInspect={setInspector}
              extraHeaderAction={
                <button
                  onClick={() => setCustomResult(null)}
                  className="rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-900 hover:bg-slate-50"
                >
                  Back to Q{selectedItem?.id}
                </button>
              }
            />
          ) : selectedItem ? (
            <AssessmentDetail
              itemKey={`srf-${selectedItem.id}`}
              headerBadge={`Question #${selectedItem.id} · ${selectedItem.category}`}
              sourceRef={`Reference: ${selectedItem.apl_reference}`}
              requirementText={selectedItem.question_text}
              assessment={selectedItem.assessment}
              analyzing={analyzingId === selectedItem.id}
              onReanalyze={() => handleReanalyze(selectedItem.id)}
              review={reviews[`srf-${selectedItem.id}`]}
              onSaveReview={onSaveReview}
              onInspect={setInspector}
              dhcsInspectTarget={{
                kind: 'srf',
                pageNumber: selectedItem.source_page ?? 1,
                highlightQuote: `${selectedItem.id}. ${selectedItem.question_text}`,
                label: `Question #${selectedItem.id} · ${selectedItem.apl_reference}`,
              }}
              extraHeaderAction={
                <button
                  onClick={() =>
                    setInspector({
                      kind: 'srf',
                      pageNumber: selectedItem.source_page ?? 1,
                      highlightQuote: `${selectedItem.id}. ${selectedItem.question_text}`,
                      label: `Question #${selectedItem.id} · ${selectedItem.apl_reference}`,
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-md border border-sky-200 bg-sky-50 px-2.5 py-1 text-xs font-semibold text-sky-800 hover:bg-sky-100"
                  title={`Open Regulatory Questionnaire.pdf page ${selectedItem.source_page ?? 1} (${selectedItem.apl_reference})`}
                >
                  <BookOpen className="h-3.5 w-3.5" />
                  Verify SRF p.{selectedItem.source_page ?? 1}
                </button>
              }
            />
          ) : null}
        </div>

        {/* Right Pane: Source Inspector */}
        <div className="min-h-0 overflow-hidden lg:col-span-4">
          <SourceInspector
            target={inspector}
            onChangePage={(p) => setInspector((prev) => (prev ? { ...prev, pageNumber: p } : prev))}
          />
        </div>
      </div>

      {/* Custom Question Modal */}
      {showCustomModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-[#0F2942]" />
                <h3 className="text-sm font-bold text-slate-900">
                  Live Check Any Questionnaire Item
                </h3>
              </div>
              <button
                onClick={() => setShowCustomModal(false)}
                className="rounded p-1 text-slate-800 hover:text-slate-950"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-1.5 text-xs text-slate-900">
              Try Alex&apos;s exact example from the prompt (terminology mismatch: &ldquo;retrospective request&rdquo; vs. &ldquo;post-service review&rdquo;) or paste any DHCS question:
            </p>
            <textarea
              rows={4}
              value={customQuery}
              onChange={(e) => setCustomQuery(e.target.value)}
              className="mt-3 w-full rounded-lg border border-slate-300 p-3 text-xs text-slate-900 focus:border-[#0F2942] focus:outline-none"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                onClick={() => setShowCustomModal(false)}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-900 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                onClick={handleRunCustom}
                disabled={customLoading}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F2942] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#173b5e] disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {customLoading ? 'Searching 373 P&Ps...' : 'Verify Against 373 P&Ps'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
