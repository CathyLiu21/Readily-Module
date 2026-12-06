import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FileText,
  Loader2,
  Calendar,
} from 'lucide-react';
import { api } from '../lib/api';
import type { PolicyPageDetail } from '../types';

export interface InspectorTarget {
  kind: 'policy' | 'ecm' | 'srf';
  policyId?: string;
  pageNumber: number;
  highlightQuote?: string;
  secondaryQuote?: string;
  label?: string;
}

interface Props {
  target: InspectorTarget | null;
  onChangePage: (nextPage: number) => void;
}

function escapeQuoteFlex(word: string): string {
  return word
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/['’‘]/g, "['’‘]")
    .replace(/["“”]/g, '["“”]')
    .replace(/[-–—]/g, '[-\\u2010-\\u2015]?\\s*');
}

function findHighlightRange(text: string, quote: string): [number, number] | null {
  if (!quote || quote.trim().length < 10) return null;
  const cleanQ = quote.trim().replace(/^["'“”]+|["'“”]+$/g, '');
  const lowerText = text.toLowerCase();
  const lowerQ = cleanQ.toLowerCase();

  // 1. Direct case-insensitive substring match
  const direct = lowerText.indexOf(lowerQ);
  if (direct !== -1) return [direct, direct + cleanQ.length];

  // 2. Full-quote whitespace, hyphen & curly-quote flexible match (including optional SRF Reference line)
  const words = cleanQ.split(/\s+/).filter((w) => w.length > 0);
  if (words.length >= 4) {
    const escapedAll = words.map(escapeQuoteFlex);
    try {
      const fullRx = new RegExp(
        escapedAll.join('\\s+') + '(?:\\s*\\(Reference:\\s*[^)]+\\))?',
        'i'
      );
      const m = fullRx.exec(text);
      if (m) return [m.index, m.index + m[0].length];
    } catch {
      // ignore regex issues
    }

    // 3. Cross-page wrap fallback: binary-search the longest matching prefix on this page
    let lo = Math.min(6, escapedAll.length);
    let hi = escapedAll.length - 1;
    let bestMatch: [number, number] | null = null;
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      try {
        const rx = new RegExp(escapedAll.slice(0, mid).join('\\s+'), 'i');
        const m = rx.exec(text);
        if (m) {
          bestMatch = [m.index, m.index + m[0].length];
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      } catch {
        hi = mid - 1;
      }
    }
    if (bestMatch) return bestMatch;
  }
  return null;
}

function parseMarkdownTables(mdSection: string): string[][][] {
  const blocks = mdSection.trim().split(/\n\n+/);
  const tables: string[][][] = [];
  for (const blk of blocks) {
    const lines = blk
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.startsWith('|') && l.endsWith('|'));
    if (lines.length < 2) continue;
    const rows: string[][] = [];
    for (const line of lines) {
      const cells = line
        .slice(1, -1)
        .split('|')
        .map((c) => c.trim());
      if (cells.every((c) => /^-+$/.test(c))) continue;
      if (cells.every((c) => c === '')) continue;
      rows.push(cells);
    }
    if (rows.length >= 2) tables.push(rows);
  }
  return tables;
}

interface TidyTable {
  caption: string;
  header: string[];
  body: string[][];
  notes: string[];
}

const nonEmptyCount = (row: string[]) => row.filter((c) => c !== '').length;

/** PDF tables often carry a spanning title row on top and footnote rows at the bottom. Pull them out of the grid. */
function tidyTable(rows: string[][]): TidyTable {
  const cols = Math.max(...rows.map((r) => r.length));
  let top = 0;
  let bottom = rows.length;
  const captionParts: string[] = [];
  const notes: string[] = [];

  while (bottom - top > 2 && cols >= 3 && nonEmptyCount(rows[top]) <= Math.ceil(cols / 3)) {
    captionParts.push(rows[top].filter((c) => c !== '').join(' \u00b7 '));
    top++;
  }
  while (bottom - top > 2 && cols >= 3 && nonEmptyCount(rows[bottom - 1]) === 1) {
    notes.unshift(rows[bottom - 1].find((c) => c !== '') ?? '');
    bottom--;
  }

  const grid = rows.slice(top, bottom);
  return { caption: captionParts.join(' \u00b7 '), header: grid[0], body: grid.slice(1), notes };
}

const tokenize = (s: string): string[] =>
  s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/**
 * PyMuPDF writes each table cell on its own line. Once the table is shown as a real table,
 * collapse that stacked run of cell lines in the page text so the same data is not shown twice.
 */
function collapseStackedTableText(raw: string, tables: string[][][]): string {
  if (tables.length === 0) return raw;
  const vocab = new Set<string>();
  const cellNorms: string[] = [];
  let cellWordCount = 0;
  for (const t of tables) {
    for (const row of t) {
      for (const cell of row) {
        const w = tokenize(cell);
        cellWordCount += w.length;
        w.forEach((x) => vocab.add(x));
        if (w.length > 0) cellNorms.push(` ${w.join(' ')} `);
      }
    }
  }

  const lines = raw.split('\n');
  const isTableLine = lines.map((l) => {
    const trimmed = l.trim();
    // Stacked cell lines are short and never end a sentence-like label with a colon.
    if (trimmed.length > 60 || trimmed.endsWith(':')) return false;
    const w = tokenize(l);
    if (w.length === 0 || !w.every((x) => vocab.has(x))) return false;
    // A wrapped cell line is a fragment of exactly one cell, so it must sit inside some cell's text.
    const needle = ` ${w.join(' ')} `;
    return cellNorms.some((c) => c.includes(needle));
  });

  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    if (!isTableLine[i]) {
      out.push(lines[i]);
      i++;
      continue;
    }
    let j = i;
    let last = i;
    let words = 0;
    let tableLines = 0;
    while (j < lines.length && (isTableLine[j] || lines[j].trim() === '')) {
      if (isTableLine[j]) {
        last = j;
        tableLines++;
        words += tokenize(lines[j]).length;
      }
      j++;
    }
    if (tableLines >= 8 && words >= cellWordCount * 0.5) {
      out.push('[Table on this page. See the extracted table below.]');
      i = last + 1;
    } else {
      for (let k = i; k <= last; k++) out.push(lines[k]);
      i = last + 1;
    }
  }
  return out.join('\n');
}

export function SourceInspector({ target, onChangePage }: Props) {
  const [viewMode, setViewMode] = useState<'text' | 'pdf'>('text');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [policyPage, setPolicyPage] = useState<PolicyPageDetail | null>(null);
  const [ecmText, setEcmText] = useState<string>('');
  const [srfTotalPages, setSrfTotalPages] = useState<number>(14);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const markRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!target) return;
    let cancelled = false;
    setLoading(true);
    setError(null);

    if (target.kind === 'policy' && target.policyId) {
      api
        .getPolicyPage(target.policyId, target.pageNumber)
        .then((res) => {
          if (!cancelled) {
            setPolicyPage(res);
            setEcmText('');
          }
        })
        .catch((err) => {
          if (!cancelled) setError(err.message);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    } else if (target.kind === 'ecm') {
      api
        .getEcmPage(target.pageNumber)
        .then((res) => {
          if (!cancelled) {
            setEcmText(res.text);
            setPolicyPage(null);
          }
        })
        .catch((err) => {
          if (!cancelled) setError(err.message);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    } else if (target.kind === 'srf') {
      api
        .getSrfPage(target.pageNumber)
        .then((res) => {
          if (!cancelled) {
            setEcmText(res.text);
            setSrfTotalPages(res.total_pages || 14);
            setPolicyPage(null);
          }
        })
        .catch((err) => {
          if (!cancelled) setError(err.message);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [target?.kind, target?.policyId, target?.pageNumber]);

  const fullText = target?.kind === 'policy' ? policyPage?.text ?? '' : ecmText;
  const [rawText, tableSection] = useMemo(() => {
    const marker = '[STRUCTURED TABLE VIEW]';
    const idx = fullText.indexOf(marker);
    if (idx === -1) return [fullText, ''];
    return [fullText.slice(0, idx).trimEnd(), fullText.slice(idx + marker.length).trim()];
  }, [fullText]);

  const parsedTables = useMemo(
    () => (tableSection ? parseMarkdownTables(tableSection) : []),
    [tableSection]
  );

  const tidyTables = useMemo(() => parsedTables.map(tidyTable), [parsedTables]);
  const displayText = useMemo(
    () => collapseStackedTableText(rawText, parsedTables),
    [rawText, parsedTables]
  );

  const maxPages =
    target?.kind === 'policy'
      ? policyPage?.page_count ?? 1
      : target?.kind === 'srf'
        ? srfTotalPages
        : 145;

  const highlightRange = useMemo(
    () => (displayText && target?.highlightQuote ? findHighlightRange(displayText, target.highlightQuote) : null),
    [displayText, target?.highlightQuote]
  );

  const secondaryRange = useMemo(
    () => (displayText && target?.secondaryQuote ? findHighlightRange(displayText, target.secondaryQuote) : null),
    [displayText, target?.secondaryQuote]
  );

  const rowMatchesQuote = (row: string[], quote?: string): boolean => {
    if (!quote) return false;
    const q = tokenize(quote).filter((w) => w.length > 1);
    if (q.length < 3) return false;
    const rowWords = new Set(row.flatMap(tokenize));
    return q.filter((w) => rowWords.has(w)).length / q.length >= 0.7;
  };

  const quoteInTable = useMemo(() => {
    if (!target?.highlightQuote || parsedTables.length === 0) return false;
    const q = tokenize(target.highlightQuote).filter((w) => w.length > 1);
    if (q.length < 4) return false;
    const tableWords = new Set(parsedTables.flatMap((t) => t.flatMap((r) => r.flatMap(tokenize))));
    return !highlightRange && q.filter((w) => tableWords.has(w)).length / q.length >= 0.8;
  }, [highlightRange, target?.highlightQuote, parsedTables]);

  const secondaryInTable = useMemo(() => {
    if (!target?.secondaryQuote || parsedTables.length === 0) return false;
    const q = tokenize(target.secondaryQuote).filter((w) => w.length > 1);
    if (q.length < 4) return false;
    const tableWords = new Set(parsedTables.flatMap((t) => t.flatMap((r) => r.flatMap(tokenize))));
    return !secondaryRange && q.filter((w) => tableWords.has(w)).length / q.length >= 0.8;
  }, [secondaryRange, target?.secondaryQuote, parsedTables]);

  useEffect(() => {
    const container = bodyRef.current;
    const mark = markRef.current;
    if (viewMode === 'text' && container && mark) {
      const containerRect = container.getBoundingClientRect();
      const markRect = mark.getBoundingClientRect();
      const targetScroll =
        container.scrollTop + (markRect.top - containerRect.top) - Math.max(40, container.clientHeight * 0.22);
      container.scrollTo({ top: Math.max(0, targetScroll), behavior: 'smooth' });
    } else if (viewMode === 'text' && container) {
      container.scrollTop = 0;
    }
  }, [highlightRange, secondaryRange, quoteInTable, secondaryInTable, viewMode, displayText]);

  if (!target) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-6 text-center text-slate-900">
        <BookOpen className="mb-3 h-10 w-10 text-[#0F2942]" />
        <p className="text-sm font-semibold text-slate-900">Source Inspector</p>
        <p className="mt-1 max-w-xs text-xs leading-relaxed text-slate-800">
          Click any policy citation, contradiction page link, or DHCS guide reference to verify exact context and view the original PDF page.
        </p>
      </div>
    );
  }

  const pdfUrl =
    target.kind === 'policy' && policyPage
      ? `/api/pdf/policy/${policyPage.rel_path.split('/').map(encodeURIComponent).join('/')}#page=${target.pageNumber}`
      : target.kind === 'srf'
        ? `/api/pdf/regulatory/${encodeURIComponent('Regulatory Questionnaire.pdf')}#page=${target.pageNumber}`
        : `/api/pdf/regulatory/${encodeURIComponent('ECM Policy Guidelines.pdf')}#page=${target.pageNumber}`;

  const isOlderRevision =
    target.kind === 'policy' &&
    policyPage?.revised_date &&
    /202[0-4]/.test(policyPage.revised_date);

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-white">
      {/* Header */}
      <div className="shrink-0 border-b border-slate-200 bg-slate-50/80 px-4 py-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="rounded bg-[#0F2942] px-1.5 py-0.5 text-[11px] font-bold text-white">
                {target.kind === 'policy'
                  ? target.policyId
                  : target.kind === 'srf'
                    ? 'DHCS SRF · APL 25-008'
                    : 'DHCS ECM Guide'}
              </span>
              <span className="text-xs font-semibold text-slate-900">
                Page {target.pageNumber} of {maxPages}
              </span>
            </div>
            <h3 className="mt-1 truncate text-xs font-semibold text-slate-950" title={policyPage?.policy_title || target.label}>
              {target.kind === 'policy'
                ? policyPage?.policy_title || 'Loading policy...'
                : target.kind === 'srf'
                  ? 'DHCS Submission Review Form — APL 25-008: Hospice Services'
                  : 'CalAIM Enhanced Care Management Policy Guide (Jan 2026)'}
            </h3>
            {target.kind === 'srf' && target.label && (
              <div className="mt-1 text-[11px] font-medium text-slate-800">
                {target.label} · Source: Regulatory Questionnaire.pdf
              </div>
            )}
            {target.kind === 'policy' && policyPage && (
              <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] font-medium text-slate-800">
                {policyPage.department && <span>{policyPage.department}</span>}
                {policyPage.revised_date && (
                  <span
                    className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium ${
                      isOlderRevision
                        ? 'bg-amber-50 text-amber-800 border border-amber-200'
                        : 'bg-slate-100 text-slate-900'
                    }`}
                  >
                    <Calendar className="h-3 w-3" />
                    Revised {policyPage.revised_date}
                  </span>
                )}
              </div>
            )}
          </div>
          <a
            href={pdfUrl}
            target="_blank"
            rel="noreferrer"
            title="Open original PDF in new tab"
            className="shrink-0 rounded-md border border-slate-300 bg-white p-1.5 text-slate-900 hover:bg-slate-100 hover:text-slate-950"
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>

        {/* View Toggle & Page Navigation */}
        <div className="mt-2.5 flex items-center justify-between gap-2">
          <div className="inline-flex rounded-md border border-slate-200 bg-white p-0.5 text-xs">
            <button
              onClick={() => setViewMode('text')}
              className={`inline-flex items-center gap-1 rounded px-2 py-1 font-medium transition ${
                viewMode === 'text' ? 'bg-[#0F2942] text-white' : 'text-slate-900 hover:bg-slate-100'
              }`}
            >
              <FileText className="h-3 w-3" />
              Highlighted Text
            </button>
            <button
              onClick={() => setViewMode('pdf')}
              className={`inline-flex items-center gap-1 rounded px-2 py-1 font-medium transition ${
                viewMode === 'pdf' ? 'bg-[#0F2942] text-white' : 'text-slate-900 hover:bg-slate-100'
              }`}
            >
              <BookOpen className="h-3 w-3" />
              Original PDF
            </button>
          </div>

          <div className="inline-flex items-center gap-1">
            <button
              disabled={target.pageNumber <= 1}
              onClick={() => onChangePage(Math.max(1, target.pageNumber - 1))}
              className="rounded border border-slate-300 bg-white p-1 text-slate-900 hover:bg-slate-100 disabled:opacity-40"
              title="Previous page (check surrounding context)"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <button
              disabled={target.pageNumber >= maxPages}
              onClick={() => onChangePage(Math.min(maxPages, target.pageNumber + 1))}
              className="rounded border border-slate-300 bg-white p-1 text-slate-900 hover:bg-slate-100 disabled:opacity-40"
              title="Next page (check for caveats/contradictions)"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Body */}
      <div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto">
        {loading ? (
          <div className="flex h-48 items-center justify-center gap-2 text-xs font-medium text-slate-900">
            <Loader2 className="h-4 w-4 animate-spin text-[#0F2942]" />
            Loading page {target.pageNumber}...
          </div>
        ) : error ? (
          <div className="p-4 text-xs text-rose-600">{error}</div>
        ) : viewMode === 'pdf' ? (
          <iframe
            key={pdfUrl}
            src={pdfUrl}
            title="Original Policy PDF"
            className="h-full w-full border-0"
          />
        ) : (
          <div className="p-4">
            {target.highlightQuote && !highlightRange && !quoteInTable && (
              <div className="mb-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800">
                Quote spans line breaks or PDF formatting. Verify in the full text below or switch to <strong>Original PDF</strong>.
              </div>
            )}
            {(quoteInTable || secondaryInTable) && (
              <div className="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] font-medium text-amber-950">
                <span>
                  {quoteInTable && secondaryInTable
                    ? 'Both conflicting clauses are highlighted row-by-row in the extracted table below:'
                    : 'Matched row highlighted in the extracted table below.'}
                </span>
                {quoteInTable && secondaryInTable && (
                  <span className="inline-flex items-center gap-1.5">
                    <span className="rounded bg-amber-200 px-1.5 py-0.5 text-[10px] font-bold text-amber-950">
                      Clause A
                    </span>
                    <span className="rounded bg-rose-200 px-1.5 py-0.5 text-[10px] font-bold text-rose-950">
                      Clause B (Conflicting)
                    </span>
                  </span>
                )}
              </div>
            )}
            <div className="whitespace-pre-wrap font-mono text-[12px] leading-relaxed text-slate-950">
              {(() => {
                const ranges: { start: number; end: number; kind: 'primary' | 'secondary' }[] = [];
                if (highlightRange) {
                  ranges.push({ start: highlightRange[0], end: highlightRange[1], kind: 'primary' });
                }
                if (
                  secondaryRange &&
                  (!highlightRange ||
                    secondaryRange[1] <= highlightRange[0] ||
                    secondaryRange[0] >= highlightRange[1])
                ) {
                  ranges.push({ start: secondaryRange[0], end: secondaryRange[1], kind: 'secondary' });
                }
                ranges.sort((a, b) => a.start - b.start);
                if (ranges.length === 0) {
                  return displayText || 'No extractable text on this page.';
                }
                const parts: React.ReactNode[] = [];
                let cursor = 0;
                ranges.forEach((r, idx) => {
                  if (r.start > cursor) {
                    parts.push(displayText.slice(cursor, r.start));
                  }
                  parts.push(
                    <mark
                      key={idx}
                      ref={idx === 0 ? (el) => { markRef.current = el; } : undefined}
                      className={
                        r.kind === 'primary'
                          ? 'rounded bg-amber-200/90 px-0.5 py-0.5 text-slate-950 ring-2 ring-amber-300'
                          : 'rounded bg-rose-200/90 px-0.5 py-0.5 text-slate-950 ring-2 ring-rose-300'
                      }
                    >
                      {displayText.slice(r.start, r.end)}
                    </mark>
                  );
                  cursor = r.end;
                });
                if (cursor < displayText.length) {
                  parts.push(displayText.slice(cursor));
                }
                return parts;
              })()}
            </div>

            {tidyTables.length > 0 && (
              <div className="mt-5 space-y-4 border-t border-slate-200 pt-4">
                <div className="text-[11px] font-bold uppercase tracking-wide text-[#0F2942]">
                  Extracted table{tidyTables.length > 1 ? 's' : ''} on page {target.pageNumber}
                </div>
                {tidyTables.map((t, tIdx) => {
                  const rowStates = t.body.map((row) => ({
                    isPrimary: rowMatchesQuote(row, target.highlightQuote),
                    isSecondary: rowMatchesQuote(row, target.secondaryQuote),
                  }));
                  const anyRowMatched = rowStates.some((s) => s.isPrimary || s.isSecondary);
                  let assignedTableRef = false;

                  return (
                    <div
                      key={tIdx}
                      ref={
                        !highlightRange && !anyRowMatched && quoteInTable && tIdx === 0
                          ? (el) => {
                              markRef.current = el;
                            }
                          : undefined
                      }
                      className={`overflow-hidden rounded-lg border ${
                        !anyRowMatched && quoteInTable
                          ? 'border-amber-300 ring-2 ring-amber-300'
                          : 'border-slate-200'
                      }`}
                    >
                      {t.caption && (
                        <div className="border-b border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] font-semibold text-slate-900">
                          {t.caption}
                        </div>
                      )}
                      <div className="overflow-x-auto">
                        <table className="min-w-full divide-y divide-slate-200 text-left text-[11px]">
                          <thead className="bg-slate-100 text-slate-950">
                            <tr>
                              {t.header.map((cell, cIdx) => (
                                <th key={cIdx} className="px-2.5 py-1.5 font-semibold align-bottom">
                                  {cell}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 bg-white">
                            {t.body.map((row, rIdx) => {
                              const st = rowStates[rIdx];
                              const needsRef =
                                !highlightRange && !assignedTableRef && (st.isPrimary || st.isSecondary);
                              if (needsRef) assignedTableRef = true;

                              const rowCls = st.isPrimary
                                ? 'bg-amber-100/90 ring-2 ring-inset ring-amber-400'
                                : st.isSecondary
                                  ? 'bg-rose-100/90 ring-2 ring-inset ring-rose-400'
                                  : rIdx % 2 === 1
                                    ? 'bg-slate-50/60'
                                    : '';

                              return (
                                <tr
                                  key={rIdx}
                                  ref={
                                    needsRef
                                      ? (el) => {
                                          markRef.current = el;
                                        }
                                      : undefined
                                  }
                                  className={rowCls}
                                >
                                  {row.map((cell, cIdx) => (
                                    <td
                                      key={cIdx}
                                      className={`px-2.5 py-1.5 align-top ${
                                        cIdx === 0 ? 'font-semibold text-slate-950' : 'text-slate-900'
                                      }`}
                                    >
                                      {cIdx === 0 && st.isPrimary && (
                                        <span className="mr-1.5 inline-block rounded bg-amber-300 px-1.5 py-0.5 text-[9.5px] font-extrabold uppercase text-amber-950">
                                          Clause A
                                        </span>
                                      )}
                                      {cIdx === 0 && !st.isPrimary && st.isSecondary && (
                                        <span className="mr-1.5 inline-block rounded bg-rose-300 px-1.5 py-0.5 text-[9.5px] font-extrabold uppercase text-rose-950">
                                          Clause B · Conflict
                                        </span>
                                      )}
                                      {cell}
                                    </td>
                                  ))}
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                      {t.notes.length > 0 && (
                        <div className="border-t border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-900">
                          {t.notes.map((n, nIdx) => (
                            <p key={nIdx}>{n}</p>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
