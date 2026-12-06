import { useState } from 'react';
import { ArrowRight, Calendar, Loader2, Search } from 'lucide-react';
import { api } from '../lib/api';
import type { SearchHit } from '../types';
import { SourceInspector, type InspectorTarget } from '../components/SourceInspector';

const DEMO_QUERIES = [
  'retrospective request 14 days',
  'post-service review',
  'Revenue Code 0657 hospice physician',
  'streamlined authorization ECM 30 days',
  'Transitional Rent weekly in-person outreach',
  'terminally ill six months life expectancy',
];

export function CorpusSearchTab() {
  const [query, setQuery] = useState('');
  const [mediCalOnly, setMediCalOnly] = useState(true);
  const [loading, setLoading] = useState(false);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searchedQuery, setSearchedQuery] = useState('');
  const [inspector, setInspector] = useState<InspectorTarget | null>(null);

  const runSearch = async (q: string, scoped = mediCalOnly) => {
    const clean = q.trim();
    if (!clean) return;
    setQuery(clean);
    setLoading(true);
    try {
      const res = await api.searchCorpus(clean, 15, scoped);
      setHits(res.hits);
      setSearchedQuery(res.query);
      if (res.hits[0]) {
        setInspector({
          kind: 'policy',
          policyId: res.hits[0].policy_id,
          pageNumber: res.hits[0].page_number,
        });
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-slate-200 bg-white px-5 py-3.5">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            runSearch(query);
          }}
          className="flex gap-2"
        >
          <div className="relative flex-1 max-w-2xl">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-800" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Semantic + keyword search across all 373 CalOptima P&Ps (3,632 pages)..."
              className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-xs text-slate-900 focus:border-[#0F2942] focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F2942] px-4 py-2 text-xs font-semibold text-white hover:bg-[#173b5e] disabled:opacity-50"
          >
            {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
            Search P&amp;Ps
          </button>
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-900">
            <input
              type="checkbox"
              checked={mediCalOnly}
              onChange={(e) => {
                const next = e.target.checked;
                setMediCalOnly(next);
                if (query.trim()) runSearch(query, next);
              }}
              className="rounded border-slate-300"
            />
            Medi-Cal only
          </label>
        </form>

        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-semibold text-slate-900">Try:</span>
          {DEMO_QUERIES.map((dq) => (
            <button
              key={dq}
              onClick={() => runSearch(dq)}
              className="rounded-full border border-slate-300 bg-slate-50 px-2.5 py-0.5 text-[11px] font-medium text-slate-900 hover:border-[#0F2942] hover:bg-white hover:text-[#0F2942]"
            >
              {dq}
            </button>
          ))}
        </div>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-12">
        <div className="min-h-0 overflow-y-auto border-r border-slate-200 bg-slate-50/40 p-4 lg:col-span-6">
          {loading ? (
            <div className="flex h-40 items-center justify-center gap-2 text-xs font-medium text-slate-900">
              <Loader2 className="h-4 w-4 animate-spin text-[#0F2942]" />
              Running hybrid semantic + BM25 search across 3,632 pages...
            </div>
          ) : hits.length === 0 ? (
            <div className="flex h-48 flex-col items-center justify-center text-center text-slate-900">
              <Search className="mb-2 h-8 w-8 text-[#0F2942]" />
              <p className="text-sm font-semibold text-slate-900">
                Hybrid Search Beyond Ctrl-F
              </p>
              <p className="mt-1 max-w-sm text-xs text-slate-800">
                Combines Gemini embeddings (for terminology mismatches like &ldquo;retrospective request&rdquo; ↔ &ldquo;post-service review&rdquo;) with SQLite FTS5 BM25 (for exact codes like Revenue Code 0657).
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-xs font-semibold text-slate-900">
                Top {hits.length} page matches for &ldquo;{searchedQuery}&rdquo;
              </p>
              {hits.map((h, i) => (
                <div
                  key={`${h.policy_id}-${h.page_number}-${i}`}
                  onClick={() =>
                    setInspector({
                      kind: 'policy',
                      policyId: h.policy_id,
                      pageNumber: h.page_number,
                    })
                  }
                  className="cursor-pointer rounded-xl border border-slate-200 bg-white p-3.5 shadow-xs transition hover:border-[#0F2942]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded bg-[#0F2942] px-1.5 py-0.5 text-[11px] font-bold text-white">
                        {h.policy_id} · p.{h.page_number}/{h.page_count}
                      </span>
                      <span className="text-xs font-semibold text-slate-900">
                        {h.policy_title}
                      </span>
                    </div>
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0F2942]">
                      Inspect <ArrowRight className="h-3 w-3" />
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] font-medium text-slate-800">
                    {h.applicable_to && (
                      <span className="rounded bg-sky-50 border border-sky-200 px-1.5 py-0.5 text-[10px] font-semibold text-sky-800">
                        {h.applicable_to}
                      </span>
                    )}
                    <span>{h.department || h.folder}</span>
                    {h.revised_date && (
                      <span className="inline-flex items-center gap-1">
                        <Calendar className="h-3 w-3" /> Rev. {h.revised_date}
                      </span>
                    )}
                  </div>
                  <p className="mt-2 line-clamp-3 font-mono text-[11.5px] leading-relaxed text-slate-900">
                    {h.snippet}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="min-h-0 overflow-hidden lg:col-span-6">
          <SourceInspector
            target={inspector}
            onChangePage={(p) => setInspector((prev) => (prev ? { ...prev, pageNumber: p } : prev))}
          />
        </div>
      </div>
    </div>
  );
}
