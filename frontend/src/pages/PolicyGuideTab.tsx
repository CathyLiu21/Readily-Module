import { useEffect, useMemo, useState } from 'react';
import {
  AlertOctagon,
  BookOpen,
  Check,
  Download,
  FileText,
  Loader2,
  Repeat,
  Sparkles,
} from 'lucide-react';
import { api, downloadCsv } from '../lib/api';
import type {
  AnalystReview,
  EcmGuidePayload,
  EcmSectionResult,
  ObligationGapResult,
} from '../types';
import { AssessmentDetail } from '../components/AssessmentDetail';
import { SourceInspector, type InspectorTarget } from '../components/SourceInspector';
import { Jan2026Badge, StatusDot, StrengthBadge } from '../components/StatusBadge';

interface Props {
  guide: EcmGuidePayload;
  sectionResults: Record<string, EcmSectionResult>;
  onSaveSectionResult: (secId: string, result: EcmSectionResult) => void;
  reviews: Record<string, AnalystReview>;
  onSaveReview: (key: string, review: AnalystReview) => void;
  focusSectionId?: string | null;
}

type OblFilter = 'ALL' | 'GAP' | 'PARTIAL' | 'COMPLIANT';

const SAMPLE_PASTE_TEXT = `MCPs must have clear instructions for making referrals to ECM on their public-facing webpage(s). The MCP Evidence of Coverage Member Handbook and public-facing webpage(s) must include up to date Member and provider-facing information about ECM, how to make a referral to ECM using the ECM Referral Standards, and how to request an assessment for ECM. MCPs must also ensure that call center staff receive training on ECM and are prepared to either complete an ECM referral or efficiently route callers to MCP staff who can support a caller in completing a referral to ECM.`;

export function PolicyGuideTab({
  guide,
  sectionResults,
  onSaveSectionResult,
  reviews,
  onSaveReview,
  focusSectionId,
}: Props) {
  const defaultSec =
    focusSectionId ??
    guide.sections.find((s) => s.precomputed)?.id ??
    guide.sections[0]?.id ??
    'sec-4-overview';

  const [mode, setMode] = useState<'guide' | 'paste'>('guide');
  const [selectedSectionId, setSelectedSectionId] = useState<string>(defaultSec);
  const [statusFilter, setStatusFilter] = useState<OblFilter>('ALL');
  const [selectedOblIdx, setSelectedOblIdx] = useState<number>(0);
  const [extracting, setExtracting] = useState(false);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [customText, setCustomText] = useState(SAMPLE_PASTE_TEXT);
  const [inspector, setInspector] = useState<InspectorTarget | null>(null);
  const [showUncovered, setShowUncovered] = useState(false);

  useEffect(() => {
    if (focusSectionId) {
      setMode('guide');
      setSelectedSectionId(focusSectionId);
      setStatusFilter('ALL');
      setSelectedOblIdx(0);
    }
  }, [focusSectionId]);

  const activeResult: EcmSectionResult | undefined =
    mode === 'paste' ? sectionResults['custom'] : sectionResults[selectedSectionId];

  const activeSectionMeta = useMemo(
    () => guide.sections.find((s) => s.id === selectedSectionId),
    [guide.sections, selectedSectionId]
  );

  const filteredObligations = useMemo(() => {
    if (!activeResult) return [];
    return activeResult.results
      .map((item, idx) => ({ item, idx }))
      .filter(({ item }) => {
        if (statusFilter === 'ALL') return true;
        if (statusFilter === 'GAP') {
          return item.assessment.status === 'GAP' || item.assessment.status === 'CONTRADICTION_RISK';
        }
        return item.assessment.status === statusFilter;
      });
  }, [activeResult, statusFilter]);

  const selectedObl: ObligationGapResult | undefined = activeResult?.results?.[selectedOblIdx];

  useEffect(() => {
    setStatusFilter('ALL');
    setSelectedOblIdx(0);
  }, [selectedSectionId, mode]);

  useEffect(() => {
    if (!selectedObl) return;
    const a = selectedObl.assessment;
    const cf0 = a.contradiction_flags?.[0];
    if (
      cf0 &&
      cf0.conflict_type !== 'REGULATORY_MISMATCH' &&
      cf0.policy_a === cf0.policy_b &&
      cf0.page_a === cf0.page_b
    ) {
      const samePageEvs = (a.evidence ?? []).filter(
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

    const firstEv = a.evidence?.[0];
    if (firstEv) {
      setInspector({
        kind: 'policy',
        policyId: firstEv.policy_id,
        pageNumber: firstEv.page_number,
        highlightQuote: firstEv.quote,
      });
    } else if (mode === 'guide') {
      setInspector({
        kind: 'ecm',
        pageNumber: selectedObl.obligation.source_page,
        highlightQuote: selectedObl.obligation.source_excerpt,
      });
    }
  }, [selectedOblIdx, selectedSectionId, mode, activeResult?.results?.length]);

  const handleExtractSection = async (secId: string) => {
    setExtracting(true);
    setExtractError(null);
    setShowUncovered(false);
    try {
      const res = await api.extractAndCheckEcm({ section_id: secId, max_obligations: 24 });
      onSaveSectionResult(secId, res);
      setSelectedOblIdx(0);
    } catch (e: unknown) {
      setExtractError(e instanceof Error ? e.message : 'Extraction failed');
    } finally {
      setExtracting(false);
    }
  };

  const handleExtractCustom = async () => {
    if (!customText.trim()) return;
    setExtracting(true);
    setExtractError(null);
    setShowUncovered(false);
    try {
      const res = await api.extractAndCheckEcm({ custom_text: customText, max_obligations: 16 });
      onSaveSectionResult('custom', res);
      setSelectedOblIdx(0);
    } catch (e: unknown) {
      setExtractError(e instanceof Error ? e.message : 'Extraction failed');
    } finally {
      setExtracting(false);
    }
  };

  const handleExportGaps = () => {
    if (!activeResult) return;
    const headers = [
      'Obligation ID',
      'Strength',
      'Jan 2026 Update?',
      'Category',
      'Guide Page',
      'Obligation Title',
      'Obligation Statement',
      'P&P Compliance Status',
      'Existing P&P Citation',
      'Recommended Policy Update',
      'Alex Sign-Off',
    ];
    const rows = activeResult.results.map((r) => {
      const rev = reviews[`ecm-${activeResult.section_id}-${r.obligation.id}`];
      return [
        r.obligation.id,
        r.obligation.strength,
        r.obligation.is_jan_2026_update ? 'Yes' : 'No',
        r.obligation.category,
        String(r.obligation.source_page),
        r.obligation.title,
        r.obligation.obligation_text,
        r.assessment.status,
        rev?.citation ?? r.assessment.suggested_citation,
        r.assessment.recommended_action,
        rev?.decision ?? 'PENDING_REVIEW',
      ];
    });
    downloadCsv(`ECM_Jan2026_Gap_Analysis_${activeResult.section_id}.csv`, headers, rows);
  };

  const summary = useMemo(() => {
    const items = activeResult?.results ?? [];
    return {
      total: items.length,
      compliant: items.filter((r) => r.assessment.status === 'COMPLIANT').length,
      partial: items.filter((r) => r.assessment.status === 'PARTIAL').length,
      gap: items.filter((r) => r.assessment.status === 'GAP').length,
      contradiction: items.filter((r) => r.assessment.status === 'CONTRADICTION_RISK').length,
      jan2026: items.filter((r) => r.obligation.is_jan_2026_update).length,
    };
  }, [activeResult]);

  return (
    <div className="flex h-full flex-col">
      {/* Top Bar */}
      <div className="border-b border-slate-200 bg-white px-5 py-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-sm font-bold text-slate-900">
              CalAIM ECM Policy Guide (145 Pages) — Narrative Obligation &amp; Gap Scanner
            </h2>
            <Jan2026Badge />
            <span className="text-xs font-medium text-slate-800">
              Checks against CalOptima&apos;s Aug 2024 ECM P&amp;Ps &amp; full 373-policy library
            </span>
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-xs">
              <button
                onClick={() => setMode('guide')}
                className={`rounded-md px-2.5 py-1 font-semibold transition ${
                  mode === 'guide' ? 'bg-white text-[#0F2942] shadow-xs' : 'text-slate-900'
                }`}
              >
                145-Page Guide Chapters
              </button>
              <button
                onClick={() => setMode('paste')}
                className={`rounded-md px-2.5 py-1 font-semibold transition ${
                  mode === 'paste' ? 'bg-white text-[#0F2942] shadow-xs' : 'text-slate-900'
                }`}
              >
                Paste Any Narrative Text
              </button>
            </div>

            {activeResult && (
              <button
                onClick={handleExportGaps}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F2942] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#173b5e]"
              >
                <Download className="h-3.5 w-3.5" />
                Export Gap Action Plan
              </button>
            )}
          </div>
        </div>

        {/* Chapter Picker OR Paste Box */}
        {mode === 'guide' ? (
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <select
              value={selectedSectionId}
              onChange={(e) => setSelectedSectionId(e.target.value)}
              className="min-w-[340px] flex-1 max-w-2xl rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-900 focus:border-[#0F2942] focus:outline-none"
            >
              {guide.sections.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title} (pp. {s.start_page}–{s.end_page})
                  {s.has_jan_2026_update ? ' ★ Updated Jan 2026' : ''}
                  {sectionResults[s.id] ? ` — [${sectionResults[s.id].results.length} obligations ready]` : ''}
                </option>
              ))}
            </select>

            <button
              onClick={() => handleExtractSection(selectedSectionId)}
              disabled={extracting}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
            >
              {extracting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              {activeResult ? 'Re-Extract Live (Gemini)' : 'Extract Obligations & Check 373 P&Ps'}
            </button>

            {activeSectionMeta && (
              <button
                onClick={() =>
                  setInspector({ kind: 'ecm', pageNumber: activeSectionMeta.start_page })
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-900 hover:bg-slate-100"
              >
                <BookOpen className="h-3.5 w-3.5" />
                Read Guide pp. {activeSectionMeta.start_page}–{activeSectionMeta.end_page}
              </button>
            )}
          </div>
        ) : (
          <div className="mt-2.5 flex flex-col gap-2 md:flex-row">
            <textarea
              rows={3}
              value={customText}
              onChange={(e) => setCustomText(e.target.value)}
              placeholder="Paste any dense DHCS APL or Policy Guide paragraph — Gemini will decompose every hidden obligation and check all 373 P&Ps..."
              className="flex-1 rounded-lg border border-slate-300 bg-slate-50 p-2.5 text-xs text-slate-900 focus:border-[#0F2942] focus:bg-white focus:outline-none"
            />
            <button
              onClick={handleExtractCustom}
              disabled={extracting}
              className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
            >
              {extracting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              Decompose &amp; Check P&amp;Ps
            </button>
          </div>
        )}

        {/* Slim Filter Pills + Coverage Audit */}
        {activeResult && (
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px]">
            {(
              [
                ['ALL', `All (${summary.total})`],
                ['GAP', `Gaps (${summary.gap + summary.contradiction})`],
                ['PARTIAL', `Partial (${summary.partial})`],
                ['COMPLIANT', `Covered (${summary.compliant})`],
              ] as [OblFilter, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                onClick={() => {
                  setStatusFilter(key);
                  const firstMatch = activeResult.results.findIndex((r) =>
                    key === 'ALL'
                      ? true
                      : key === 'GAP'
                        ? r.assessment.status === 'GAP' || r.assessment.status === 'CONTRADICTION_RISK'
                        : r.assessment.status === key
                  );
                  if (firstMatch !== -1) setSelectedOblIdx(firstMatch);
                }}
                className={`rounded-full px-3 py-1 font-semibold transition ${
                  statusFilter === key
                    ? 'bg-[#0F2942] text-white'
                    : 'border border-slate-300 bg-slate-50 text-slate-900 hover:bg-slate-100'
                }`}
              >
                {label}
              </button>
            ))}

            {activeResult.coverage_audit && (
              <button
                onClick={() => setShowUncovered((s) => !s)}
                title="Deterministic audit of every 'must/shall/may not/required' sentence in this section"
                className="ml-auto rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-1 font-semibold text-indigo-800 hover:bg-indigo-100"
              >
                Coverage Audit: {activeResult.coverage_audit.coverage_pct}% (
                {activeResult.coverage_audit.covered_binding_sentences}/
                {activeResult.coverage_audit.total_binding_sentences})
                {activeResult.coverage_audit.uncovered_samples.length > 0
                  ? showUncovered
                    ? ' ▲'
                    : ' ▼'
                  : ''}
              </button>
            )}
          </div>
        )}

        {showUncovered && activeResult?.coverage_audit && activeResult.coverage_audit.uncovered_samples.length > 0 && (
          <div className="mt-2 rounded-lg border border-indigo-200 bg-indigo-50/60 p-3 text-xs">
            <div className="font-bold text-indigo-900">
              Unmapped Binding Sentences ({activeResult.coverage_audit.uncovered_samples.length} sample clauses to double-check):
            </div>
            <div className="mt-1.5 space-y-1.5">
              {activeResult.coverage_audit.uncovered_samples.map((u, idx) => (
                <div key={idx} className="flex items-start justify-between gap-2 rounded bg-white/90 px-2.5 py-1.5 border border-indigo-100">
                  <p className="text-[11px] text-slate-900">
                    <strong className="text-indigo-900">p.{u.page_number}:</strong> {u.sentence}
                  </p>
                  {mode === 'guide' && (
                    <button
                      onClick={() =>
                        setInspector({
                          kind: 'ecm',
                          pageNumber: u.page_number,
                          highlightQuote: u.sentence.slice(0, 90),
                        })
                      }
                      className="shrink-0 rounded bg-indigo-100 px-2 py-0.5 text-[10px] font-semibold text-indigo-900 hover:bg-indigo-200"
                    >
                      Check p.{u.page_number}
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {extractError && (
          <div className="mt-2 rounded border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs text-rose-700">
            {extractError}
          </div>
        )}
      </div>

      {/* Main 3-Pane Body */}
      {extracting ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-12 text-center">
          <Loader2 className="h-8 w-8 animate-spin text-[#0F2942]" />
          <p className="text-sm font-semibold text-slate-950">
            Step 1: Extracting hidden obligations from narrative prose...
          </p>
          <p className="text-xs font-medium text-slate-800">
            Step 2: Checking every extracted obligation against all 373 CalOptima P&amp;Ps (usually 15–25s)
          </p>
        </div>
      ) : !activeResult ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-12 text-center">
          <FileText className="h-10 w-10 text-[#0F2942]" />
          <p className="text-sm font-semibold text-slate-950">
            {mode === 'guide'
              ? `Ready to scan "${activeSectionMeta?.title}"`
              : 'Paste any DHCS regulatory paragraph above'}
          </p>
          <p className="max-w-md text-xs text-slate-800">
            Click the button above to decompose dense narrative text into an atomic compliance checklist and cross-check every obligation against CalOptima&apos;s 373 P&amp;Ps.
          </p>
          {mode === 'guide' && (
            <button
              onClick={() => handleExtractSection(selectedSectionId)}
              className="mt-1 inline-flex items-center gap-1.5 rounded-lg bg-[#0F2942] px-4 py-2 text-xs font-semibold text-white hover:bg-[#173b5e]"
            >
              <Sparkles className="h-3.5 w-3.5" />
              Extract Obligations &amp; Run Gap Check
            </button>
          )}
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-12">
          {/* Left Pane: Extracted Obligations List */}
          <div className="flex min-h-0 flex-col overflow-hidden border-r border-slate-200 bg-white lg:col-span-3">
            <div className="border-b border-slate-200 bg-slate-50/70 px-3 py-2 text-[11px] font-bold uppercase tracking-wide text-[#0F2942]">
              Checklist ({filteredObligations.length})
            </div>
            <div className="flex-1 divide-y divide-slate-100 overflow-y-auto">
              {filteredObligations.map(({ item, idx }) => {
                const active = idx === selectedOblIdx;
                const rev = reviews[`ecm-${activeResult.section_id}-${item.obligation.id}`];
                return (
                  <button
                    key={item.obligation.id + idx}
                    onClick={() => setSelectedOblIdx(idx)}
                    className={`w-full px-3 py-2.5 text-left transition ${
                      active ? 'bg-sky-50/90 border-l-3 border-l-[#0F2942]' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex items-center gap-1.5">
                        <StatusDot status={item.assessment.status} />
                        <StrengthBadge strength={item.obligation.strength} />
                        <span className="text-[10px] font-semibold text-slate-800">
                          p.{item.obligation.source_page}
                        </span>
                      </div>
                      <div className="flex items-center gap-1">
                        {item.assessment.contradiction_flags.length > 0 && (
                          <AlertOctagon className="h-3.5 w-3.5 text-orange-500" />
                        )}
                        {item.assessment.terminology_flags.length > 0 && (
                          <Repeat className="h-3.5 w-3.5 text-purple-500" />
                        )}
                        {rev && (
                          <span className="rounded-full bg-emerald-100 p-0.5 text-emerald-700">
                            <Check className="h-2.5 w-2.5" />
                          </span>
                        )}
                      </div>
                    </div>
                    <p className="mt-1 text-xs font-semibold text-slate-950">
                      {item.obligation.title}
                    </p>
                    <p className="mt-0.5 line-clamp-2 text-[11px] text-slate-800">
                      {item.obligation.obligation_text}
                    </p>
                    {item.obligation.is_jan_2026_update && (
                      <div className="mt-1">
                        <Jan2026Badge />
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Center Pane: Obligation Gap Assessment */}
          <div className="min-h-0 overflow-hidden border-r border-slate-200 lg:col-span-5">
            {selectedObl && (
              <AssessmentDetail
                itemKey={`ecm-${activeResult.section_id}-${selectedObl.obligation.id}`}
                headerBadge={`${selectedObl.obligation.id} · ${selectedObl.obligation.strength} · ${selectedObl.obligation.category}`}
                sourceRef={`ECM Policy Guide (Jan 2026), p. ${selectedObl.obligation.source_page}`}
                requirementTitle={selectedObl.obligation.title}
                requirementText={selectedObl.obligation.obligation_text}
                assessment={selectedObl.assessment}
                review={reviews[`ecm-${activeResult.section_id}-${selectedObl.obligation.id}`]}
                onSaveReview={onSaveReview}
                onInspect={setInspector}
                dhcsInspectTarget={
                  mode === 'guide'
                    ? {
                        kind: 'ecm',
                        pageNumber: selectedObl.obligation.source_page,
                        highlightQuote: selectedObl.obligation.source_excerpt,
                      }
                    : null
                }
                extraHeaderAction={
                  mode === 'guide' ? (
                    <button
                      onClick={() =>
                        setInspector({
                          kind: 'ecm',
                          pageNumber: selectedObl.obligation.source_page,
                          highlightQuote: selectedObl.obligation.source_excerpt,
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-md border border-sky-200 bg-sky-50 px-2.5 py-1 text-xs font-semibold text-sky-800 hover:bg-sky-100"
                    >
                      <BookOpen className="h-3.5 w-3.5" />
                      Verify Guide p.{selectedObl.obligation.source_page}
                    </button>
                  ) : null
                }
              />
            )}
          </div>

          {/* Right Pane: Source Inspector */}
          <div className="min-h-0 overflow-hidden lg:col-span-4">
            <SourceInspector
              target={inspector}
              onChangePage={(p) => setInspector((prev) => (prev ? { ...prev, pageNumber: p } : prev))}
            />
          </div>
        </div>
      )}
    </div>
  );
}
