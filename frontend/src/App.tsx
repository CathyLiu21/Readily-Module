import { useEffect, useState } from 'react';
import {
  BookOpenCheck,
  ClipboardCheck,
  Compass,
  Database,
  Download,
  Loader2,
  ShieldCheck,
} from 'lucide-react';
import { api, loadReviews, saveReviews } from './lib/api';
import type {
  AnalystReview,
  AppStats,
  ComplianceAssessment,
  EcmGuidePayload,
  EcmSectionResult,
  SrfPayload,
} from './types';
import { OverviewTab, type QuickJumpAction } from './pages/OverviewTab';
import { SrfAuditTab } from './pages/SrfAuditTab';
import { PolicyGuideTab } from './pages/PolicyGuideTab';
import { CorpusSearchTab } from './pages/CorpusSearchTab';
import { ModelBudgetMenu } from './components/ModelBudgetMenu';

type TabKey = 'overview' | 'srf' | 'ecm' | 'search';

export default function App() {
  const [activeTab, setActiveTab] = useState<TabKey>('overview');
  const [focusSrfId, setFocusSrfId] = useState<number | null>(null);
  const [focusEcmSectionId, setFocusEcmSectionId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [stats, setStats] = useState<AppStats | null>(null);
  const [srf, setSrf] = useState<SrfPayload | null>(null);
  const [ecmGuide, setEcmGuide] = useState<EcmGuidePayload | null>(null);
  const [ecmResults, setEcmResults] = useState<Record<string, EcmSectionResult>>({});
  const [reviews, setReviews] = useState<Record<string, AnalystReview>>(() => loadReviews());

  useEffect(() => {
    Promise.all([api.getStats(), api.getSrf(), api.getEcmGuide(), api.getReviews()])
      .then(([st, srfData, ecmData, revData]) => {
        setStats(st);
        setSrf(srfData);
        setEcmGuide(ecmData);
        setEcmResults(ecmData.baseline_results || {});
        setReviews((local) => {
          const merged = { ...local, ...(revData.reviews || {}) };
          saveReviews(merged);
          return merged;
        });
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, []);

  const handleSaveReview = (key: string, review: AnalystReview) => {
    setReviews((prev) => {
      const next = { ...prev, [key]: review };
      saveReviews(next);
      return next;
    });
    api.saveReview(key, review).catch(() => {
      // keep optimistic local state if offline
    });
  };

  const handleUpdateSrfAssessment = (qId: number, assessment: ComplianceAssessment) => {
    setSrf((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        items: prev.items.map((item) =>
          item.id === qId ? { ...item, assessment } : item
        ),
      };
    });
  };

  const handleSaveEcmSectionResult = (secId: string, res: EcmSectionResult) => {
    setEcmResults((prev) => ({ ...prev, [secId]: res }));
  };

  const handleQuickJump = (action: QuickJumpAction) => {
    if (action.srfQuestionId) setFocusSrfId(action.srfQuestionId);
    if (action.ecmSectionId) setFocusEcmSectionId(action.ecmSectionId);
    setActiveTab(action.tab);
  };

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-slate-50">
      {/* Top Navigation Bar */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-[#0F2942] px-5 py-2.5 text-white">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-400/20 ring-1 ring-sky-300/40">
            <ShieldCheck className="h-5 w-5 text-sky-300" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-bold tracking-tight">Readily Module</h1>
              <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold text-sky-200">
                CalOptima Health · Medi-Cal
              </span>
            </div>
            <p className="text-[11px] text-sky-100">
              Evidence-backed audit verification &amp; policy guide gap analysis for Alex
            </p>
          </div>
        </div>

        {/* Navigation Tabs */}
        <nav className="flex flex-wrap items-center gap-1 rounded-lg bg-white/10 p-1 text-xs">
          <button
            onClick={() => setActiveTab('overview')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-semibold transition ${
              activeTab === 'overview'
                ? 'bg-white text-[#0F2942] shadow-xs'
                : 'text-white hover:bg-white/15'
            }`}
          >
            <Compass className="h-3.5 w-3.5" />
            Overview &amp; Guide
          </button>
          <button
            onClick={() => setActiveTab('srf')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-semibold transition ${
              activeTab === 'srf'
                ? 'bg-white text-[#0F2942] shadow-xs'
                : 'text-white hover:bg-white/15'
            }`}
          >
            <ClipboardCheck className="h-3.5 w-3.5" />
            1. Questionnaire Audit
          </button>
          <button
            onClick={() => setActiveTab('ecm')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-semibold transition ${
              activeTab === 'ecm'
                ? 'bg-white text-[#0F2942] shadow-xs'
                : 'text-white hover:bg-white/15'
            }`}
          >
            <BookOpenCheck className="h-3.5 w-3.5" />
            2. Policy Guide Scanner
          </button>
          <button
            onClick={() => setActiveTab('search')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-semibold transition ${
              activeTab === 'search'
                ? 'bg-white text-[#0F2942] shadow-xs'
                : 'text-white hover:bg-white/15'
            }`}
          >
            <Database className="h-3.5 w-3.5" />
            3. Policy Search
          </button>
        </nav>

        <div className="flex items-center gap-2.5">
          <ModelBudgetMenu />
          {Object.keys(reviews).length > 0 && (
            <a
              href="/api/reviews/export-eval"
              download
              title="Download Alex's persisted sign-offs as a golden JSONL evaluation dataset"
              className="inline-flex items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1.5 text-[11px] font-semibold text-sky-200 hover:bg-white/20"
            >
              <Download className="h-3 w-3" />
              Eval JSONL ({Object.keys(reviews).length})
            </a>
          )}
        </div>
      </header>

      {/* Main Workspace */}
      <main className="min-h-0 flex-1">
        {loading ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-slate-900">
            <Loader2 className="h-7 w-7 animate-spin text-[#0F2942]" />
            <p className="text-sm font-medium">Loading 373 CalOptima P&amp;Ps &amp; compliance index...</p>
          </div>
        ) : error ? (
          <div className="m-8 rounded-xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-700">
            <strong>Failed to load workbench:</strong> {error}
          </div>
        ) : (
          <>
            {activeTab === 'overview' && (
              <OverviewTab stats={stats} onNavigate={handleQuickJump} />
            )}
            {activeTab === 'srf' && srf && (
              <SrfAuditTab
                srf={srf}
                onUpdateQuestionAssessment={handleUpdateSrfAssessment}
                reviews={reviews}
                onSaveReview={handleSaveReview}
                focusQuestionId={focusSrfId}
              />
            )}
            {activeTab === 'ecm' && ecmGuide && (
              <PolicyGuideTab
                guide={ecmGuide}
                sectionResults={ecmResults}
                onSaveSectionResult={handleSaveEcmSectionResult}
                reviews={reviews}
                onSaveReview={handleSaveReview}
                focusSectionId={focusEcmSectionId}
              />
            )}
            {activeTab === 'search' && <CorpusSearchTab />}
          </>
        )}
      </main>
    </div>
  );
}
