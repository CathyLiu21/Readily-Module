import { useEffect, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Columns2,
  Copy,
  FileEdit,
  Flag,
  Loader2,
  RefreshCw,
  Repeat,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import { api } from '../lib/api';
import type {
  AnalystReview,
  ComplianceAssessment,
  PolicyUpdateBrief,
} from '../types';
import { ComplianceStatusBadge, VerifiedQuoteBadge } from './StatusBadge';
import type { InspectorTarget } from './SourceInspector';

interface Props {
  itemKey: string;
  headerBadge: string;
  sourceRef: string;
  requirementTitle?: string;
  requirementText: string;
  assessment: ComplianceAssessment | null;
  analyzing?: boolean;
  onReanalyze?: () => void;
  review?: AnalystReview;
  onSaveReview: (itemKey: string, review: AnalystReview) => void;
  onInspect: (target: InspectorTarget) => void;
  dhcsInspectTarget?: InspectorTarget | null;
  extraHeaderAction?: React.ReactNode;
}

function extractClauseLabel(quote: string | undefined, fallback: string): string {
  if (!quote) return fallback;
  const colonIdx = quote.indexOf(':');
  if (colonIdx > 1 && colonIdx <= 32) {
    const term = quote.slice(0, colonIdx).trim();
    if (/^[A-Za-z0-9\s\-()/&']+$/.test(term)) {
      return `“${term}”`;
    }
  }
  return fallback;
}

export function AssessmentDetail({
  itemKey,
  headerBadge,
  sourceRef,
  requirementTitle,
  requirementText,
  assessment,
  analyzing,
  onReanalyze,
  review,
  onSaveReview,
  onInspect,
  dhcsInspectTarget,
  extraHeaderAction,
}: Props) {
  const [citationInput, setCitationInput] = useState('');
  const [notesInput, setNotesInput] = useState('');
  const [showNotes, setShowNotes] = useState(false);
  const [showCandidates, setShowCandidates] = useState(false);
  const [expandedCompareIdx, setExpandedCompareIdx] = useState<number | null>(
    assessment?.contradiction_flags?.length ? 0 : null
  );

  const [briefLoading, setBriefLoading] = useState(false);
  const [brief, setBrief] = useState<PolicyUpdateBrief | null>(null);
  const [briefError, setBriefError] = useState<string | null>(null);
  const [copiedBrief, setCopiedBrief] = useState(false);

  useEffect(() => {
    setCitationInput(review?.citation ?? assessment?.suggested_citation ?? '');
    setNotesInput(review?.notes ?? '');
    setShowNotes(Boolean(review?.notes));
    setBrief(null);
    setBriefError(null);
    setShowCandidates(false);
    setExpandedCompareIdx(assessment?.contradiction_flags?.length ? 0 : null);
  }, [itemKey, assessment?.suggested_citation, assessment?.contradiction_flags?.length]);

  const handleDecision = (decision: AnalystReview['decision']) => {
    onSaveReview(itemKey, {
      decision,
      citation: citationInput,
      notes: notesInput,
      requirement_text: requirementText,
      ai_status: assessment?.status ?? '',
      ai_citation: assessment?.suggested_citation ?? '',
      updatedAt: new Date().toISOString(),
    });
  };

  const handleDraftBrief = async () => {
    if (!assessment) return;
    setBriefLoading(true);
    setBriefError(null);
    try {
      const res = await api.draftBrief({
        requirement_text: requirementText,
        source_reference: sourceRef,
        assessment,
      });
      setBrief(res);
    } catch (e: unknown) {
      setBriefError(e instanceof Error ? e.message : 'Failed to generate brief');
    } finally {
      setBriefLoading(false);
    }
  };

  const copyBriefText = () => {
    if (!brief) return;
    const text = [
      `POLICY UPDATE BRIEF — ${brief.target_policy_id}: ${brief.target_policy_title}`,
      `Priority: ${brief.priority} | Current Revision: ${brief.current_revised_date || 'N/A'}`,
      `Regulatory Basis: ${brief.regulatory_basis}`,
      ``,
      `GAP SUMMARY:`,
      brief.gap_summary,
      ``,
      `CURRENT P&P LANGUAGE:`,
      brief.current_policy_language,
      ``,
      `SUGGESTED REDLINE LANGUAGE:`,
      brief.suggested_redline_language,
      ``,
      `IMPLEMENTATION NOTES:`,
      brief.implementation_notes,
    ].join('\n');
    navigator.clipboard.writeText(text);
    setCopiedBrief(true);
    setTimeout(() => setCopiedBrief(false), 2000);
  };

  return (
    <div className="flex h-full flex-col overflow-y-auto bg-slate-50/40">
      {/* Requirement Header Card */}
      <div className="border-b border-slate-200 bg-white px-5 py-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-900">
              {headerBadge}
            </span>
            <span className="text-xs font-medium text-slate-800">{sourceRef}</span>
            {review && (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-2 py-0.5 text-[11px] font-semibold text-white">
                <Check className="h-3 w-3" />
                Alex Reviewed:{' '}
                {review.decision === 'APPROVED_YES'
                  ? 'Approved Yes'
                  : review.decision === 'CONFIRMED_GAP'
                  ? 'Confirmed Gap'
                  : 'Flagged for Owner'}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {extraHeaderAction}
            {onReanalyze && (
              <button
                onClick={onReanalyze}
                disabled={analyzing}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-900 hover:bg-slate-50 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${analyzing ? 'animate-spin' : ''}`} />
                {analyzing ? 'Analyzing...' : 'Re-run Live'}
              </button>
            )}
          </div>
        </div>

        {requirementTitle && (
          <h2 className="mt-2 text-sm font-bold text-slate-900">{requirementTitle}</h2>
        )}
        <p className="mt-1.5 text-[13px] leading-relaxed text-slate-800">{requirementText}</p>
      </div>

      {/* Main Content */}
      {analyzing ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-10 text-slate-900">
          <Loader2 className="h-7 w-7 animate-spin text-[#0F2942]" />
          <p className="text-sm font-medium text-slate-900">
            Searching 373 CalOptima P&Ps &amp; verifying quotes with Gemini...
          </p>
        </div>
      ) : !assessment ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-10 text-center">
          <p className="text-sm font-medium text-slate-900">No compliance assessment run yet for this item.</p>
          {onReanalyze && (
            <button
              onClick={onReanalyze}
              className="rounded-lg bg-[#0F2942] px-4 py-2 text-xs font-semibold text-white hover:bg-[#173b5e]"
            >
              Run Live Verification
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-4 p-5">
          {/* Verdict Banner (Slim & Focused) */}
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2.5">
                <ComplianceStatusBadge status={assessment.status} />
                <span className="text-xs font-medium text-slate-800">
                  Suggested Answer:{' '}
                  <strong className="text-slate-950">{assessment.suggested_answer}</strong>
                </span>
              </div>

              {assessment.status !== 'COMPLIANT' && (
                <button
                  onClick={handleDraftBrief}
                  disabled={briefLoading}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#0F2942] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#173b5e] disabled:opacity-50"
                >
                  {briefLoading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <FileEdit className="h-3.5 w-3.5" />
                  )}
                  Draft Update Brief
                </button>
              )}
            </div>

            <p className="mt-2.5 text-[13px] leading-relaxed text-slate-900">{assessment.summary}</p>

            {assessment.recommended_action && (
              <div className="mt-2.5 rounded-lg border border-sky-200 bg-sky-50/70 px-3 py-2 text-xs text-sky-900">
                <strong className="font-semibold">Next Step: </strong>
                {assessment.recommended_action}
              </div>
            )}

            {assessment.gap_corpus_check && (
              <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/60 px-3 py-2 text-xs text-emerald-950">
                <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-700" />
                <span className="flex-1">{assessment.gap_corpus_check.summary_note}</span>
                {assessment.gap_corpus_check.unretrieved_pages.map((up, idx) => (
                  <button
                    key={idx}
                    onClick={() =>
                      onInspect({
                        kind: 'policy',
                        policyId: up.policy_id,
                        pageNumber: up.page_number,
                      })
                    }
                    className="inline-flex items-center gap-1 rounded border border-emerald-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-emerald-900 hover:bg-emerald-100"
                  >
                    Check {up.policy_id} p.{up.page_number} <ArrowRight className="h-3 w-3" />
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Contradiction / Caveat Alerts */}
          {assessment.contradiction_flags.length > 0 && (
            <div className="rounded-xl border border-orange-300 bg-orange-50/80 p-4">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-orange-800">
                <AlertOctagon className="h-4 w-4" />
                Contradiction / Caveat Watch
                {assessment.contradiction_flags.length > 1
                  ? ` (${assessment.contradiction_flags.length})`
                  : ''}
              </div>
              <div className="mt-2.5 space-y-2.5">
                {assessment.contradiction_flags.map((cf, i) => {
                  const isRegMismatch = cf.conflict_type === 'REGULATORY_MISMATCH';
                  const evA =
                    assessment.evidence.find(
                      (e) => e.policy_id === cf.policy_a && e.page_number === cf.page_a
                    ) ?? assessment.evidence.find((e) => e.policy_id === cf.policy_a);
                  const evB =
                    assessment.evidence.find(
                      (e) => e !== evA && e.policy_id === cf.policy_b && e.page_number === cf.page_b
                    ) ??
                    assessment.evidence.find((e) => e !== evA && e.policy_id === cf.policy_b) ??
                    assessment.evidence.find(
                      (e) => e.policy_id === cf.policy_b && e.page_number === cf.page_b
                    );
                  const samePageInternal =
                    cf.policy_b_valid !== false &&
                    cf.policy_a === cf.policy_b &&
                    cf.page_a === cf.page_b;
                  const hasDistinctQuotesOnSamePage =
                    samePageInternal && Boolean(evA?.quote && evB?.quote && evA.quote !== evB.quote);
                  const clauseLabelA = hasDistinctQuotesOnSamePage
                    ? ` · ${extractClauseLabel(evA?.quote, 'Clause 1')}`
                    : '';
                  const clauseLabelB = hasDistinctQuotesOnSamePage
                    ? ` · ${extractClauseLabel(evB?.quote, 'Clause 2')}`
                    : '';
                  const isComparing = expandedCompareIdx === i;

                  return (
                    <div key={i} className="rounded-lg bg-white/90 p-3 text-xs text-slate-800 border border-orange-200">
                      <div className="mb-1.5 flex items-center justify-between gap-2">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                            isRegMismatch
                              ? 'bg-rose-100 text-rose-800'
                              : 'bg-orange-100 text-orange-900'
                          }`}
                        >
                          {isRegMismatch
                            ? 'P&P vs. DHCS Rule Conflict'
                            : 'Internal P&P Contradiction'}
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {hasDistinctQuotesOnSamePage && (
                            <button
                              onClick={() =>
                                onInspect({
                                  kind: 'policy',
                                  policyId: cf.policy_a,
                                  pageNumber: cf.page_a,
                                  highlightQuote: evA?.quote,
                                  secondaryQuote: evB?.quote,
                                })
                              }
                              className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-950 hover:bg-amber-200"
                            >
                              Highlight Both on p.{cf.page_a} <ArrowRight className="h-3 w-3" />
                            </button>
                          )}
                          <button
                            onClick={() => setExpandedCompareIdx(isComparing ? null : i)}
                            className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-semibold transition ${
                              isComparing
                                ? 'bg-[#0F2942] text-white'
                                : 'border border-slate-300 bg-slate-50 text-slate-900 hover:bg-slate-100'
                            }`}
                          >
                            <Columns2 className="h-3 w-3" />
                            {isComparing ? 'Hide Side-by-Side' : 'Compare Side-by-Side'}
                          </button>
                        </div>
                      </div>
                      <p className="leading-relaxed">{cf.description}</p>

                      {!isComparing && (
                        <div className="mt-2 flex flex-wrap gap-2">
                          {cf.policy_a_valid !== false ? (
                            <button
                              onClick={() =>
                                onInspect({
                                  kind: 'policy',
                                  policyId: cf.policy_a,
                                  pageNumber: cf.page_a,
                                  highlightQuote: evA?.quote,
                                })
                              }
                              className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-100 px-2 py-0.5 font-semibold text-amber-950 hover:bg-amber-200"
                            >
                              Inspect {cf.policy_a} p.{cf.page_a}
                              {clauseLabelA} <ArrowRight className="h-3 w-3" />
                            </button>
                          ) : (
                            <span className="inline-flex items-center rounded bg-slate-100 px-2 py-0.5 font-medium text-slate-900">
                              Ref: {cf.policy_a} p.{cf.page_a}
                            </span>
                          )}
                          {samePageInternal && !hasDistinctQuotesOnSamePage ? null : cf.policy_b_valid !== false ? (
                            <button
                              onClick={() =>
                                onInspect({
                                  kind: 'policy',
                                  policyId: cf.policy_b,
                                  pageNumber: cf.page_b,
                                  secondaryQuote: evB?.quote,
                                })
                              }
                              className="inline-flex items-center gap-1 rounded border border-rose-300 bg-rose-100 px-2 py-0.5 font-semibold text-rose-950 hover:bg-rose-200"
                            >
                              Inspect {cf.policy_b} p.{cf.page_b}
                              {clauseLabelB} <ArrowRight className="h-3 w-3" />
                            </button>
                          ) : dhcsInspectTarget ? (
                            <button
                              onClick={() => onInspect(dhcsInspectTarget)}
                              title={
                                dhcsInspectTarget.kind === 'srf'
                                  ? `Open Regulatory Questionnaire.pdf page ${dhcsInspectTarget.pageNumber} (${cf.policy_b} p.${cf.page_b})`
                                  : `Open ECM Policy Guidelines.pdf page ${dhcsInspectTarget.pageNumber}`
                              }
                              className="inline-flex items-center gap-1 rounded bg-sky-100 px-2 py-0.5 font-semibold text-sky-900 hover:bg-sky-200"
                            >
                              {dhcsInspectTarget.kind === 'srf'
                                ? `Verify SRF p.${dhcsInspectTarget.pageNumber}`
                                : `Verify Guide p.${dhcsInspectTarget.pageNumber}`}
                              <ArrowRight className="h-3 w-3" />
                            </button>
                          ) : (
                            <span className="inline-flex items-center rounded bg-slate-100 px-2 py-0.5 font-medium text-slate-900">
                              DHCS Ref: {cf.policy_b} p.{cf.page_b}
                            </span>
                          )}
                        </div>
                      )}

                      {isComparing && (
                        <div className="mt-3 grid grid-cols-1 gap-2.5 border-t border-orange-200 pt-3 sm:grid-cols-2">
                          {isRegMismatch ? (
                            <>
                              {/* Left: DHCS Rule */}
                              <div className="rounded-lg border border-sky-200 bg-sky-50/70 p-2.5">
                                <div className="flex items-center justify-between gap-1">
                                  <span className="text-[10px] font-bold uppercase tracking-wide text-sky-800">
                                    DHCS Rule · {cf.policy_b} p.{cf.page_b}
                                  </span>
                                  {dhcsInspectTarget && (
                                    <button
                                      onClick={() => onInspect(dhcsInspectTarget)}
                                      className="text-[10px] font-semibold text-sky-700 hover:underline"
                                    >
                                      Open Source →
                                    </button>
                                  )}
                                </div>
                                <p className="mt-1.5 text-[11.5px] leading-relaxed text-slate-800">
                                  {requirementText}
                                </p>
                                <p className="mt-1.5 text-[10.5px] text-sky-700">
                                  {dhcsInspectTarget?.kind === 'srf'
                                    ? `Source: Regulatory Questionnaire.pdf, p.${dhcsInspectTarget.pageNumber} (${sourceRef})`
                                    : sourceRef}
                                </p>
                              </div>

                              {/* Right: CalOptima P&P */}
                              <div className="rounded-lg border border-orange-200 bg-orange-50/60 p-2.5">
                                <div className="flex items-center justify-between gap-1">
                                  <span className="text-[10px] font-bold uppercase tracking-wide text-orange-900">
                                    CalOptima P&amp;P · {cf.policy_a} p.{cf.page_a}
                                  </span>
                                  {cf.policy_a_valid !== false && (
                                    <button
                                      onClick={() =>
                                        onInspect({
                                          kind: 'policy',
                                          policyId: cf.policy_a,
                                          pageNumber: cf.page_a,
                                          highlightQuote: evA?.quote,
                                        })
                                      }
                                      className="text-[10px] font-semibold text-orange-800 hover:underline"
                                    >
                                      Open Source →
                                    </button>
                                  )}
                                </div>
                                <p className="mt-1.5 text-[11.5px] leading-relaxed text-slate-800">
                                  {evA?.quote ? (
                                    <>&ldquo;{evA.quote}&rdquo;</>
                                  ) : (
                                    `Open ${cf.policy_a} p.${cf.page_a} in the Source Inspector to view the full page text.`
                                  )}
                                </p>
                                {evA?.revised_date && (
                                  <p className="mt-1.5 text-[10.5px] text-orange-800">
                                    {evA.policy_title} · Revised {evA.revised_date}
                                  </p>
                                )}
                              </div>
                            </>
                          ) : (
                            <>
                              {/* Left: Internal CalOptima P&P Clause A (policy_a) */}
                              <div className="rounded-lg border border-amber-300 bg-amber-50/70 p-2.5">
                                <div className="flex items-center justify-between gap-1">
                                  <span className="text-[10px] font-bold uppercase tracking-wide text-amber-950">
                                    Clause A · {cf.policy_a} p.{cf.page_a}
                                    {clauseLabelA}
                                  </span>
                                  {cf.policy_a_valid !== false && (
                                    <button
                                      onClick={() =>
                                        onInspect({
                                          kind: 'policy',
                                          policyId: cf.policy_a,
                                          pageNumber: cf.page_a,
                                          highlightQuote: evA?.quote,
                                        })
                                      }
                                      className="text-[10px] font-bold text-amber-900 hover:underline"
                                    >
                                      Focus Clause A →
                                    </button>
                                  )}
                                </div>
                                <p className="mt-1.5 text-[11.5px] leading-relaxed text-slate-900">
                                  {evA?.quote ? (
                                    <>&ldquo;{evA.quote}&rdquo;</>
                                  ) : (
                                    `Open ${cf.policy_a} p.${cf.page_a} in the Source Inspector to view the full page text.`
                                  )}
                                </p>
                                {evA?.revised_date && (
                                  <p className="mt-1.5 text-[10.5px] font-medium text-amber-900">
                                    {evA.policy_title} · Revised {evA.revised_date}
                                  </p>
                                )}
                              </div>

                              {/* Right: Internal CalOptima P&P Clause B (policy_b) */}
                              <div className="rounded-lg border border-rose-300 bg-rose-50/70 p-2.5">
                                <div className="flex items-center justify-between gap-1">
                                  <span className="text-[10px] font-bold uppercase tracking-wide text-rose-950">
                                    Clause B (Conflicting) · {cf.policy_b} p.{cf.page_b}
                                    {clauseLabelB}
                                  </span>
                                  {cf.policy_b_valid !== false && (
                                    <button
                                      onClick={() =>
                                        onInspect({
                                          kind: 'policy',
                                          policyId: cf.policy_b,
                                          pageNumber: cf.page_b,
                                          secondaryQuote: evB?.quote,
                                        })
                                      }
                                      className="text-[10px] font-bold text-rose-900 hover:underline"
                                    >
                                      Focus Clause B →
                                    </button>
                                  )}
                                </div>
                                <p className="mt-1.5 text-[11.5px] leading-relaxed text-slate-900">
                                  {evB?.quote ? (
                                    <>&ldquo;{evB.quote}&rdquo;</>
                                  ) : (
                                    `Open ${cf.policy_b} p.${cf.page_b} in the Source Inspector to view the full page text.`
                                  )}
                                </p>
                                {evB?.revised_date && (
                                  <p className="mt-1.5 text-[10.5px] font-medium text-rose-900">
                                    {evB.policy_title} · Revised {evB.revised_date}
                                  </p>
                                )}
                              </div>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Terminology Equivalence Flags (Compact) */}
          {assessment.terminology_flags.length > 0 && (
            <div className="rounded-xl border border-purple-200 bg-purple-50/70 px-4 py-3">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-purple-800">
                <Repeat className="h-3.5 w-3.5" />
                Terminology Check ({assessment.terminology_flags.length})
              </div>
              <div className="mt-2 space-y-1.5">
                {assessment.terminology_flags.map((tf, i) => (
                  <div key={i} className="text-xs">
                    <span className="font-semibold text-purple-950">
                      DHCS &ldquo;{tf.regulator_term}&rdquo; ↔ Plan &ldquo;{tf.plan_term}&rdquo;:
                    </span>{' '}
                    <span className="text-slate-900">{tf.explanation}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Verbatim Evidence Cards (Primary Focus) */}
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
            <h3 className="text-xs font-bold uppercase tracking-wide text-[#0F2942]">
              Verbatim P&amp;P Evidence ({assessment.evidence.length})
            </h3>
            {assessment.evidence.length === 0 ? (
              <p className="mt-2 text-xs text-slate-800 italic">
                No direct supporting evidence found across Medi-Cal P&amp;Ps.
              </p>
            ) : (
              <div className="mt-3 space-y-3">
                {assessment.evidence.map((ev, i) => (
                  <div
                    key={i}
                    className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 transition hover:border-slate-300"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded bg-[#0F2942] px-1.5 py-0.5 text-[11px] font-bold text-white">
                          {ev.policy_id} · p.{ev.page_number}
                        </span>
                        <span className="text-xs font-semibold text-slate-950">
                          {ev.policy_title}
                        </span>
                        {ev.revised_date && (
                          <span className="text-[11px] font-medium text-slate-800">
                            (Rev. {ev.revised_date})
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <VerifiedQuoteBadge verified={ev.quote_verified} />
                        <button
                          onClick={() =>
                            onInspect({
                              kind: 'policy',
                              policyId: ev.policy_id,
                              pageNumber: ev.page_number,
                              highlightQuote: ev.quote,
                            })
                          }
                          className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-900 hover:bg-slate-100"
                        >
                          Inspect Page <ArrowRight className="h-3 w-3" />
                        </button>
                      </div>
                    </div>

                    <blockquote className="mt-2 border-l-3 border-amber-400 bg-amber-50/50 pl-3 py-1.5 pr-2 text-xs italic leading-relaxed text-slate-950">
                      &ldquo;{ev.quote}&rdquo;
                    </blockquote>
                    <p className="mt-1.5 text-[11px] text-slate-900">{ev.relevance_note}</p>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Generated Policy Update Brief */}
          {briefError && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">
              {briefError}
            </div>
          )}
          {brief && (
            <div className="rounded-xl border-2 border-[#0F2942]/20 bg-white p-4 shadow-sm">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <FileEdit className="h-4 w-4 text-[#0F2942]" />
                  <h3 className="text-xs font-bold uppercase tracking-wide text-[#0F2942]">
                    Policy Update Brief — {brief.target_policy_id}
                  </h3>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                      brief.priority === 'High'
                        ? 'bg-rose-100 text-rose-700'
                        : brief.priority === 'Medium'
                        ? 'bg-amber-100 text-amber-800'
                        : 'bg-slate-100 text-slate-900'
                    }`}
                  >
                    {brief.priority} Priority
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={copyBriefText}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-900 hover:bg-slate-50"
                  >
                    {copiedBrief ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedBrief ? 'Copied!' : 'Copy Ticket'}
                  </button>
                  <button
                    onClick={() => setBrief(null)}
                    className="rounded p-1 text-slate-800 hover:text-slate-950"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>
              <div className="mt-3 space-y-2.5 text-xs">
                <div>
                  <span className="font-semibold text-slate-800">Target Policy: </span>
                  <span className="font-semibold text-slate-950">
                    {brief.target_policy_id} — {brief.target_policy_title}
                  </span>{' '}
                  {brief.current_revised_date && (
                    <span className="text-slate-800">(Rev. {brief.current_revised_date})</span>
                  )}
                </div>
                <div>
                  <span className="font-semibold text-slate-800">Gap Summary: </span>
                  <span className="text-slate-900">{brief.gap_summary}</span>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                  <div className="text-[11px] font-bold uppercase text-[#0F2942]">Current Language</div>
                  <p className="mt-1 text-slate-900">{brief.current_policy_language}</p>
                </div>
                <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-2.5">
                  <div className="text-[11px] font-bold uppercase text-emerald-800">
                    Suggested Redline Language (Ready to Insert)
                  </div>
                  <p className="mt-1 whitespace-pre-wrap font-medium text-emerald-950">
                    {brief.suggested_redline_language}
                  </p>
                </div>
                <div>
                  <span className="font-semibold text-slate-800">Implementation Notes: </span>
                  <span className="text-slate-900">{brief.implementation_notes}</span>
                </div>
              </div>
            </div>
          )}

          {/* Alex's Human Sign-Off Card (Slim) */}
          <div className="rounded-xl border border-slate-300 bg-white p-4 shadow-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wide text-[#0F2942]">
                Analyst Sign-Off (Alex)
              </h3>
              <div className="flex items-center gap-3 text-[11px]">
                {!showNotes && (
                  <button
                    onClick={() => setShowNotes(true)}
                    className="font-semibold text-sky-800 hover:underline"
                  >
                    + Add note
                  </button>
                )}
                {review?.updatedAt && (
                  <span className="font-medium text-slate-800">
                    Saved {new Date(review.updatedAt).toLocaleTimeString()}
                  </span>
                )}
              </div>
            </div>
            <div className="mt-2.5 grid gap-2.5">
              <div>
                <label className="block text-[11px] font-semibold text-slate-900">
                  Final Citation
                </label>
                <input
                  value={citationInput}
                  onChange={(e) => setCitationInput(e.target.value)}
                  placeholder="e.g., GG.1503, pp. 3-4"
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-[#0F2942] focus:outline-none"
                />
              </div>
              {showNotes && (
                <div>
                  <label className="block text-[11px] font-semibold text-slate-900">
                    Analyst Notes
                  </label>
                  <textarea
                    rows={2}
                    value={notesInput}
                    onChange={(e) => setNotesInput(e.target.value)}
                    placeholder="Optional note for audit trail or policy owner..."
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-[#0F2942] focus:outline-none"
                  />
                </div>
              )}
              <div className="flex flex-wrap gap-2 pt-0.5">
                <button
                  onClick={() => handleDecision('APPROVED_YES')}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                    review?.decision === 'APPROVED_YES'
                      ? 'bg-emerald-600 text-white'
                      : 'border border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                  }`}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Approve (Yes)
                </button>
                <button
                  onClick={() => handleDecision('CONFIRMED_GAP')}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                    review?.decision === 'CONFIRMED_GAP'
                      ? 'bg-rose-600 text-white'
                      : 'border border-rose-300 bg-rose-50 text-rose-800 hover:bg-rose-100'
                  }`}
                >
                  <XCircle className="h-3.5 w-3.5" />
                  Confirm Gap (No)
                </button>
                <button
                  onClick={() => handleDecision('FLAGGED_OWNER')}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                    review?.decision === 'FLAGGED_OWNER'
                      ? 'bg-amber-600 text-white'
                      : 'border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
                  }`}
                >
                  <Flag className="h-3.5 w-3.5" />
                  Flag Owner
                </button>
              </div>
            </div>
          </div>

          {/* Single Collapsible Drawer: Clause Breakdown & Pages Checked */}
          {(assessment.sub_checks.length > 0 || assessment.retrieved_candidates.length > 0) && (
            <div className="rounded-xl border border-slate-200 bg-white">
              <button
                onClick={() => setShowCandidates((s) => !s)}
                className="flex w-full items-center justify-between px-4 py-2.5 text-xs font-semibold text-slate-900 hover:text-[#0F2942]"
              >
                <span>
                  More Details: Clause Breakdown ({assessment.sub_checks.length}) &amp; Candidate Pages Checked ({assessment.retrieved_candidates.length})
                </span>
                {showCandidates ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
              </button>
              {showCandidates && (
                <div className="space-y-4 border-t border-slate-100 p-4">
                  {assessment.sub_checks.length > 0 && (
                    <div className="divide-y divide-slate-100">
                      {assessment.sub_checks.map((sc, i) => (
                        <div key={i} className="flex items-start gap-2.5 py-2 first:pt-0 last:pb-0">
                          {sc.status === 'MET' ? (
                            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                          ) : sc.status === 'PARTIAL' ? (
                            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
                          ) : (
                            <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-500" />
                          )}
                          <div className="min-w-0 flex-1 text-xs">
                            <p className="font-semibold text-slate-950">{sc.clause}</p>
                            <p className="mt-0.5 text-slate-900">{sc.note}</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  {assessment.retrieved_candidates.length > 0 && (
                    <div className="border-t border-slate-100 pt-3">
                      <div className="mb-2 text-[11px] font-semibold text-slate-900">
                        Top Medi-Cal Pages Checked
                        {assessment.full_primary_policy_id && (
                          <span className="ml-1.5 font-normal text-slate-800">
                            (Full {assessment.full_primary_policy_pages}p {assessment.full_primary_policy_id} scanned)
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {assessment.retrieved_candidates.map((c, i) => (
                          <button
                            key={i}
                            onClick={() =>
                              onInspect({ kind: 'policy', policyId: c.policy_id, pageNumber: c.page_number })
                            }
                            className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-slate-50 px-2 py-1 text-[11px] text-slate-900 hover:border-[#0F2942] hover:bg-white"
                            title={`${c.policy_title} (Rev. ${c.revised_date})`}
                          >
                            <span className="font-bold text-[#0F2942]">{c.policy_id}</span>
                            <span className="font-medium text-slate-800">p.{c.page_number}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
