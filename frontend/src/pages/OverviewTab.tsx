import {
  ArrowRight,
  BookOpenCheck,
  ClipboardCheck,
  Database,
  ShieldAlert,
} from 'lucide-react';
import type { AppStats } from '../types';

export interface QuickJumpAction {
  tab: 'srf' | 'ecm' | 'search';
  srfQuestionId?: number;
  ecmSectionId?: string;
}

interface Props {
  stats: AppStats | null;
  onNavigate: (action: QuickJumpAction) => void;
}

export function OverviewTab({ stats, onNavigate }: Props) {
  const totalPolicies = stats?.policies_count ?? 373;
  const mediCalPolicies = stats?.medi_cal_policies_count ?? 262;
  const totalPages = stats?.pages_count ?? 3632;

  return (
    <div className="h-full overflow-y-auto bg-slate-50">
      <div className="mx-auto max-w-5xl space-y-5 px-6 py-6">
        {/* 1. Plain-English Intro */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <h2 className="text-lg font-bold tracking-tight text-slate-950">
            Readily Module
          </h2>
          <p className="mt-1.5 max-w-3xl text-sm leading-relaxed text-slate-900">
            Searches your internal P&amp;Ps, pulls verbatim quotes with page numbers, and flags gaps or contradictions—so you spend time on judgment calls instead of running Ctrl-F across hundreds of PDFs.
          </p>
          <p className="mt-1 max-w-3xl text-sm font-medium text-slate-950">
            Think of it as a suit, not an autopilot: verify the original PDF page on the right, then make every call yourself.
          </p>

          {/* Compact Workspace Scope Strip */}
          <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-slate-200 pt-3 text-xs text-slate-900">
            <span>
              <strong className="text-[#0F2942]">Evidence base:</strong> {mediCalPolicies} Medi-Cal P&amp;Ps (filtered from {totalPolicies} PDFs / {totalPages.toLocaleString()} pages)
            </span>
            <span>
              <strong className="text-[#0F2942]">Tab 1:</strong> DHCS APL 25-008 Hospice Form (64 questions)
            </span>
            <span>
              <strong className="text-[#0F2942]">Tab 2:</strong> Jan 2026 CalAIM ECM Guide (145 pages)
            </span>
          </div>
        </section>

        {/* 2. Three Workflows */}
        <section className="grid gap-4 md:grid-cols-3">
          {/* Workflow 1 */}
          <div className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
            <div>
              <div className="flex items-center gap-2 text-[#0F2942]">
                <ClipboardCheck className="h-5 w-5 shrink-0" />
                <h3 className="text-sm font-bold">1. Questionnaire Audit</h3>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-slate-900">
                Triage all 64 DHCS Hospice APL 25-008 questions against your Medi-Cal P&amp;Ps. Start with <strong>Contradictions</strong> and <strong>Gaps</strong> instead of Q1, verify each quote against the original PDF, then approve, flag an owner, or export CSV.
              </p>
            </div>

            <div className="mt-4 space-y-2 border-t border-slate-200 pt-3">
              <div className="flex flex-wrap gap-1.5">
                <button
                  onClick={() => onNavigate({ tab: 'srf', srfQuestionId: 15 })}
                  className="rounded border border-orange-300 bg-orange-50 px-2 py-1 text-[11px] font-semibold text-orange-950 hover:bg-orange-100"
                >
                  Q15: Internal Conflict
                </button>
                <button
                  onClick={() => onNavigate({ tab: 'srf', srfQuestionId: 11 })}
                  className="rounded border border-rose-300 bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-950 hover:bg-rose-100"
                >
                  Q11: 30d vs 5d Rule
                </button>
              </div>
              <button
                onClick={() => onNavigate({ tab: 'srf' })}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#0F2942] px-3 py-2 text-xs font-semibold text-white hover:bg-[#173b5e]"
              >
                Open Questionnaire Audit <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* Workflow 2 */}
          <div className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
            <div>
              <div className="flex items-center gap-2 text-[#0F2942]">
                <BookOpenCheck className="h-5 w-5 shrink-0" />
                <h3 className="text-sm font-bold">2. Policy Guide Scanner</h3>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-slate-900">
                Turn dense chapters of the Jan 2026 ECM Policy Guide—or any pasted DHCS paragraph—into an obligation checklist. Compare the guide page against your P&amp;Ps, inspect gaps, and draft an update brief for the policy owner.
              </p>
            </div>

            <div className="mt-4 space-y-2 border-t border-slate-200 pt-3">
              <div className="flex flex-wrap gap-1.5">
                <button
                  onClick={() => onNavigate({ tab: 'ecm', ecmSectionId: 'sec-8-auth' })}
                  className="rounded border border-sky-300 bg-sky-50 px-2 py-1 text-[11px] font-semibold text-sky-950 hover:bg-sky-100"
                >
                  Streamlined Auth (Jan 2026)
                </button>
              </div>
              <button
                onClick={() => onNavigate({ tab: 'ecm' })}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#0F2942] px-3 py-2 text-xs font-semibold text-white hover:bg-[#173b5e]"
              >
                Open Policy Guide Scanner <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* Workflow 3 */}
          <div className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
            <div>
              <div className="flex items-center gap-2 text-[#0F2942]">
                <Database className="h-5 w-5 shrink-0" />
                <h3 className="text-sm font-bold">3. Policy Search</h3>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-slate-900">
                Search all {totalPolicies} P&amp;Ps directly for ad-hoc questions. Finds both meaning matches (<em>retrospective request</em> ↔ <em>post-service review</em>) and exact codes (<em>Rev Code 0657</em>). Uncheck <strong>Medi-Cal only</strong> to include OneCare/PACE.
              </p>
            </div>

            <div className="mt-4 border-t border-slate-200 pt-3">
              <button
                onClick={() => onNavigate({ tab: 'search' })}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-slate-100"
              >
                Open Policy Search <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </section>

        {/* 3. Honest Guardrails (Where to Double-Check) */}
        <section className="rounded-2xl border border-amber-300 bg-white p-5 shadow-xs">
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-amber-950">
            <ShieldAlert className="h-4 w-4 text-amber-700" />
            Before You Sign Off — Where to Double-Check
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2 text-xs leading-relaxed text-slate-900">
            <div>
              <strong className="text-slate-950">A verified quote is not legal approval.</strong> It proves those words sit on that page—always read the surrounding context and tables in <strong>Original PDF</strong>.
            </div>
            <div>
              <strong className="text-slate-950">Long policies aren&apos;t read cover-to-cover.</strong> Policies up to 24 pages load in full; longer manuals (like glossary <code>AA.1000</code>) only check top-matched pages.
            </div>
            <div>
              <strong className="text-slate-950">Check unmapped guide sentences.</strong> On ECM chapters, open the <strong>Coverage Audit</strong> chip to review any binding <em>must/shall</em> clauses the extractor skipped.
            </div>
            <div>
              <strong className="text-slate-950">Nothing is auto-submitted.</strong> You own the final status, citation, and exported CSV. Precomputed views reflect the loaded 2023–2024 sample P&amp;Ps until re-indexed.
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
