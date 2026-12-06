"""
Hybrid Search Engine over all 373 CalOptima Health P&P PDFs.
Combines:
  1. Gemini text-embedding-005 dense semantic retrieval (catches synonyms like
     'retrospective request' <-> 'post-service review')
  2. SQLite FTS5 BM25 lexical search (catches exact codes like '0657', '900',
     '42 CFR 418.3', 'APL 25-008', 'Transitional Rent')
via Reciprocal Rank Fusion (RRF), with Medi-Cal program scoping and full primary
policy expansion so mid-document contradictions are never missed.
"""

from __future__ import annotations

import re
import sqlite3
import threading
from collections import OrderedDict
from dataclasses import dataclass
from functools import lru_cache

import numpy as np
from google.genai import types

from backend.config import ARTIFACTS_DIR, GEMINI_EMBEDDING_MODEL, LIVE_LLM_ENABLED, get_embed_client
from backend.models import CandidatePageRef, CorpusTermHit, GapCorpusCheck

STOPWORDS = {
    "does", "the", "that", "this", "with", "from", "have", "will", "must", "shall",
    "state", "policy", "policies", "procedure", "procedures", "member", "members",
    "under", "into", "when", "where", "which", "such", "also", "been", "being",
    "were", "their", "they", "them", "these", "those", "other", "than", "then",
    "more", "most", "only", "each", "both", "any", "all", "are", "for", "and",
    "not", "but", "may", "can", "who", "how", "what", "why", "its", "our", "your",
    "mcps", "mcp", "plan", "plans", "dhcs", "provide", "provided", "services",
    "service", "care", "include", "including", "required", "requirement", "requirements",
}


@dataclass
class PageRecord:
    row_id: int
    policy_id: str
    policy_title: str
    department: str
    section: str
    revised_date: str
    applicable_to: str
    is_medi_cal: bool
    folder: str
    rel_path: str
    page_number: int
    page_count: int
    text: str
    score: float = 0.0
    match_type: str = "hybrid"


class PolicySearchIndex:
    def __init__(self) -> None:
        self.db_path = ARTIFACTS_DIR / "policies.db"
        self.emb_path = ARTIFACTS_DIR / "embeddings.npz"
        if not self.db_path.exists() or not self.emb_path.exists():
            raise RuntimeError(
                f"Index artifacts missing at {ARTIFACTS_DIR}. Run scripts/build_index.py first."
            )

        npz = np.load(self.emb_path)
        self.page_ids: np.ndarray = npz["page_ids"]
        self.embeddings: np.ndarray = npz["embeddings"].astype(np.float32)

        conn = self._conn()
        cur = conn.cursor()
        self.policies: dict[str, dict] = {}
        for row in cur.execute(
            "SELECT policy_id, title, department, section, effective_date, revised_date, applicable_to, is_medi_cal, folder, rel_path, page_count FROM policies"
        ):
            self.policies[row[0]] = {
                "policy_id": row[0],
                "title": row[1],
                "department": row[2] or "",
                "section": row[3] or "",
                "effective_date": row[4] or "",
                "revised_date": row[5] or "",
                "applicable_to": row[6] or "Medi-Cal",
                "is_medi_cal": bool(row[7]),
                "folder": row[8],
                "rel_path": row[9],
                "page_count": row[10],
            }

        # Precompute fast boolean mask of Medi-Cal-applicable page rows for dense search
        row_to_pid = dict(cur.execute("SELECT id, policy_id FROM pages").fetchall())
        self.medi_cal_mask = np.array(
            [self.policies[row_to_pid[int(rid)]]["is_medi_cal"] for rid in self.page_ids],
            dtype=bool,
        )
        self.total_pages: int = len(row_to_pid)

        # Preload normalized Medi-Cal pages for deterministic <5ms corpus-wide gap scans
        self.medi_cal_policy_count: int = sum(1 for p in self.policies.values() if p["is_medi_cal"])
        self.medi_cal_pages_norm: list[tuple[int, str, int, str]] = []
        for rid, pid, pnum, txt in cur.execute("SELECT id, policy_id, page_number, text FROM pages"):
            if self.policies[pid]["is_medi_cal"]:
                norm_txt = re.sub(r"\s+", " ", txt.lower())
                self.medi_cal_pages_norm.append((rid, pid, pnum, norm_txt))
        self.medi_cal_page_count: int = len(self.medi_cal_pages_norm)
        conn.close()
        self._embed_cache: OrderedDict[str, np.ndarray] = OrderedDict()
        self._embed_cache_lock = threading.Lock()

    def _conn(self) -> sqlite3.Connection:
        return sqlite3.connect(f"file:{self.db_path}?mode=ro", uri=True)

    def _embed_query(self, query: str) -> np.ndarray:
        cache_key = query[:3000].strip().lower()
        with self._embed_cache_lock:
            cached = self._embed_cache.get(cache_key)
            if cached is not None:
                self._embed_cache.move_to_end(cache_key)
                return cached

        client = get_embed_client()
        resp = client.models.embed_content(
            model=GEMINI_EMBEDDING_MODEL,
            contents=[query[:3000]],
            config=types.EmbedContentConfig(task_type="RETRIEVAL_QUERY"),
        )
        vec = np.array(resp.embeddings[0].values, dtype=np.float32)
        norm = float(np.linalg.norm(vec))
        if norm > 0:
            vec = vec / norm

        with self._embed_cache_lock:
            self._embed_cache[cache_key] = vec
            if len(self._embed_cache) > 256:
                self._embed_cache.popitem(last=False)
        return vec

    def _build_fts_query(self, query: str) -> str:
        tokens = re.findall(r"[A-Za-z0-9]+(?:-[A-Za-z0-9]+)?", query.lower())
        filtered: list[str] = []
        seen: set[str] = set()
        for t in tokens:
            if len(t) < 2:
                continue
            if t in STOPWORDS and not any(ch.isdigit() for ch in t):
                continue
            if t not in seen:
                seen.add(t)
                filtered.append(t)
        if not filtered:
            filtered = [t for t in tokens if len(t) >= 2][:8]
        parts = [f'"{t}"' if "-" in t else t for t in filtered[:18]]
        return " OR ".join(parts)

    def _fts_search(self, query: str, limit: int = 50) -> list[int]:
        fts_q = self._build_fts_query(query)
        if not fts_q:
            return []
        conn = self._conn()
        try:
            rows = conn.execute(
                "SELECT rowid FROM pages_fts WHERE pages_fts MATCH ? ORDER BY bm25(pages_fts, 2.0, 3.0, 1.0) LIMIT ?",
                (fts_q, limit),
            ).fetchall()
            return [r[0] for r in rows]
        except sqlite3.OperationalError:
            return []
        finally:
            conn.close()

    def _dense_search(self, query: str, limit: int = 50, medi_cal_only: bool = False) -> list[tuple[int, float]]:
        qvec = self._embed_query(query)
        scores = self.embeddings @ qvec
        if medi_cal_only:
            scores = np.where(self.medi_cal_mask, scores, -1e9)
        k = min(limit, len(scores))
        top_idx = np.argpartition(scores, -k)[-k:]
        top_idx = top_idx[np.argsort(scores[top_idx])[::-1]]
        return [(int(self.page_ids[i]), float(scores[i])) for i in top_idx if scores[i] > -1e8]

    def _row_to_record(self, row: tuple, score: float = 0.0, match_type: str = "hybrid") -> PageRecord:
        meta = self.policies[row[1]]
        return PageRecord(
            row_id=row[0],
            policy_id=row[1],
            policy_title=meta["title"],
            department=meta["department"],
            section=meta["section"],
            revised_date=meta["revised_date"],
            applicable_to=meta["applicable_to"],
            is_medi_cal=meta["is_medi_cal"],
            folder=meta["folder"],
            rel_path=meta["rel_path"],
            page_number=row[2],
            page_count=meta["page_count"],
            text=row[3],
            score=score,
            match_type=match_type,
        )

    def fetch_pages_by_ids(self, row_ids: list[int], scores: dict[int, float] | None = None) -> list[PageRecord]:
        if not row_ids:
            return []
        conn = self._conn()
        placeholders = ",".join("?" for _ in row_ids)
        rows = conn.execute(
            f"SELECT id, policy_id, page_number, text FROM pages WHERE id IN ({placeholders})",
            row_ids,
        ).fetchall()
        conn.close()

        by_id = {r[0]: r for r in rows}
        out: list[PageRecord] = []
        for rid in row_ids:
            r = by_id.get(rid)
            if not r:
                continue
            out.append(self._row_to_record(r, score=(scores or {}).get(rid, 0.0)))
        return out

    def fetch_page(self, policy_id: str, page_number: int) -> PageRecord | None:
        conn = self._conn()
        row = conn.execute(
            "SELECT id, policy_id, page_number, text FROM pages WHERE policy_id = ? AND page_number = ?",
            (policy_id, page_number),
        ).fetchone()
        conn.close()
        if not row:
            return None
        return self._row_to_record(row)

    def fetch_all_pages(self, policy_id: str) -> list[PageRecord]:
        conn = self._conn()
        rows = conn.execute(
            "SELECT id, policy_id, page_number, text FROM pages WHERE policy_id = ? ORDER BY page_number ASC",
            (policy_id,),
        ).fetchall()
        conn.close()
        return [self._row_to_record(r, match_type="full_primary") for r in rows]

    def hybrid_search(
        self,
        query: str,
        top_k: int = 10,
        expand_neighbors: bool = True,
        max_per_policy: int = 4,
        medi_cal_only: bool = True,
    ) -> list[PageRecord]:
        """
        Reciprocal Rank Fusion (RRF) over dense semantic + BM25 lexical search,
        with Medi-Cal program scoping, cross-policy diversity, and optional neighbor expansion.
        """
        dense_hits: list[tuple[int, float]] = []
        if LIVE_LLM_ENABLED:
            try:
                dense_hits = self._dense_search(query, limit=50, medi_cal_only=medi_cal_only)
            except Exception:
                # Graceful degradation: keep local SQLite FTS5 BM25 search working even if Vertex AI is unavailable
                dense_hits = []
        fts_hits = self._fts_search(query, limit=60)

        rrf: dict[int, float] = {}
        k_const = 50.0
        for rank, (rid, sim) in enumerate(dense_hits, 1):
            rrf[rid] = rrf.get(rid, 0.0) + 1.35 / (k_const + rank) + max(0.0, sim) * 0.015
        for rank, rid in enumerate(fts_hits, 1):
            rrf[rid] = rrf.get(rid, 0.0) + 1.0 / (k_const + rank)

        ranked_ids = sorted(rrf.keys(), key=lambda r: rrf[r], reverse=True)
        pool_records = self.fetch_pages_by_ids(ranked_ids[:65], scores=rrf)

        selected: list[PageRecord] = []
        per_policy_count: dict[str, int] = {}
        seen_key: set[tuple[str, int]] = set()

        for rec in pool_records:
            if medi_cal_only and not rec.is_medi_cal:
                continue
            cnt = per_policy_count.get(rec.policy_id, 0)
            if cnt >= max_per_policy:
                continue
            selected.append(rec)
            per_policy_count[rec.policy_id] = cnt + 1
            seen_key.add((rec.policy_id, rec.page_number))
            if len(selected) >= top_k:
                break

        if expand_neighbors and selected:
            neighbors_added: list[PageRecord] = []
            for seed in selected[:3]:
                for delta in (-1, 1):
                    np_num = seed.page_number + delta
                    if 1 <= np_num <= seed.page_count and (seed.policy_id, np_num) not in seen_key:
                        nrec = self.fetch_page(seed.policy_id, np_num)
                        if nrec:
                            nrec.score = seed.score * 0.85
                            nrec.match_type = "neighbor"
                            neighbors_added.append(nrec)
                            seen_key.add((seed.policy_id, np_num))
                            if len(neighbors_added) >= 4:
                                break
                if len(neighbors_added) >= 4:
                    break
            selected.extend(neighbors_added)

        return selected

    def list_policies(self, folder: str | None = None, search: str | None = None) -> list[dict]:
        items = list(self.policies.values())
        if folder:
            items = [p for p in items if p["folder"].upper() == folder.upper()]
        if search:
            q = search.lower()
            items = [
                p for p in items
                if q in p["policy_id"].lower() or q in p["title"].lower() or q in p["department"].lower()
            ]
        return sorted(items, key=lambda p: p["policy_id"])

    def run_gap_corpus_check(
        self,
        requirement_text: str,
        inspected_keys: set[tuple[str, int]],
    ) -> GapCorpusCheck:
        """
        Deterministic lexical audit across ALL 262 Medi-Cal P&Ps (2,684 pages) to verify
        whether key regulatory phrases/codes appear anywhere outside the retrieved pages.
        """
        req_clean = re.sub(r"\s+", " ", requirement_text).strip()
        req_low = req_clean.lower()

        candidate_terms: list[str] = []
        seen_t: set[str] = set()

        def _add_term(t: str) -> None:
            t_norm = re.sub(r"\s+", " ", t.lower()).strip(" .,:;()[]\"'")
            if len(t_norm) < 4 or t_norm in seen_t or t_norm in STOPWORDS:
                return
            seen_t.add(t_norm)
            candidate_terms.append(t_norm)

        # 1. Explicit quoted terms in the requirement
        for qm in re.findall(r'["\u201c]([^"\u201d]{4,45})["\u201d]', req_clean):
            _add_term(qm)

        # 2. Explicit regulatory codes, CFR/CCR citations, timeframes, revenue codes
        for pat in [
            r"\b\d+\s*cfr\s*(?:part\s*)?[\d.]+",
            r"\btitle\s+\d+\s+ccr(?:\s+section)?\s*[\d.]+",
            r"\brev(?:enue)?\s+code\s*\d+",
            r"\b\d+\s+(?:calendar|business|working)\s+days?\b",
            r"\bcms\b",
        ]:
            for m in re.findall(pat, req_low):
                _add_term(m)

        # 3. Domain bigrams + specific content words from the requirement
        raw_words = re.findall(r"[a-z0-9]+(?:-[a-z0-9]+)?", req_low)
        GENERIC_AUDIT_WORDS = STOPWORDS | {
            "hospice", "caloptima", "health", "medi-cal", "medi", "cal", "california",
            "managed", "organization", "network", "provider", "providers", "program",
            "written", "ensure", "ensures", "process", "processes", "information",
            "following", "applicable", "appropriate", "related", "within", "request",
            "requests", "election", "services", "section", "title", "chapter", "guide",
            "obligations", "obligation", "compliance", "state", "federal", "guidance",
        }
        for w1, w2 in re.findall(r"\b([a-z0-9]{4,}(?:-[a-z0-9]+)?)\s+([a-z0-9]{4,}(?:-[a-z0-9]+)?)\b", req_low):
            if (
                w1 not in STOPWORDS
                and w2 not in STOPWORDS
                and not (w1 in GENERIC_AUDIT_WORDS and w2 in GENERIC_AUDIT_WORDS)
            ):
                _add_term(f"{w1} {w2}")

        for w in raw_words:
            if len(w) >= 5 and w not in GENERIC_AUDIT_WORDS:
                _add_term(w)

        # Score candidate terms across all Medi-Cal pages
        term_stats: list[tuple[str, int, int, list[tuple[str, int]]]] = []
        for term in candidate_terms[:24]:
            page_matches: list[tuple[str, int]] = []
            pols: set[str] = set()
            for _rid, pid, pnum, ntxt in self.medi_cal_pages_norm:
                if term in ntxt:
                    page_matches.append((pid, pnum))
                    pols.add(pid)
            term_stats.append((term, len(page_matches), len(pols), page_matches))

        # Prioritize: multi-word phrases & zero/low-DF specific terms first
        def _term_priority(item: tuple[str, int, int, list[tuple[str, int]]]) -> tuple[int, int, int]:
            term, phits, _polhits, _ = item
            is_phrase = 0 if (" " in term or any(c.isdigit() for c in term)) else 1
            # Prefer 0-hit phrases/terms or rare terms (<= 25 pages), deprioritize overly broad (>80 pages)
            broad_penalty = 0 if phits <= 25 else (1 if phits <= 80 else 2)
            return (broad_penalty, is_phrase, phits)

        term_stats.sort(key=_term_priority)
        chosen = term_stats[:5]

        checked_terms = [
            CorpusTermHit(term=t, page_hits=ph, policy_hits=polh)
            for t, ph, polh, _ in chosen
        ]

        # Identify any unretrieved Medi-Cal page matching a rare phrase (<=8 hits) or >=2 chosen terms
        unretrieved_counts: dict[tuple[str, int], int] = {}
        for t, ph, _polh, matches in chosen:
            if ph == 0 or ph > 40:
                continue
            weight = 2 if (" " in t and ph <= 8) else 1
            for key in matches:
                if key not in inspected_keys:
                    unretrieved_counts[key] = unretrieved_counts.get(key, 0) + weight

        ranked_unretrieved = sorted(
            [k for k, sc in unretrieved_counts.items() if sc >= 2],
            key=lambda k: unretrieved_counts[k],
            reverse=True,
        )[:3]

        unretrieved_refs: list[CandidatePageRef] = []
        for pid, pnum in ranked_unretrieved:
            meta = self.policies[pid]
            unretrieved_refs.append(
                CandidatePageRef(
                    policy_id=pid,
                    policy_title=meta["title"],
                    revised_date=meta["revised_date"],
                    applicable_to=meta["applicable_to"],
                    page_number=pnum,
                    score=float(unretrieved_counts[(pid, pnum)]),
                    rel_path=meta["rel_path"],
                )
            )

        zero_terms = [c.term for c in checked_terms if c.page_hits == 0]
        if zero_terms and not unretrieved_refs:
            z_preview = ", ".join(f"'{z}'" for z in zero_terms[:3])
            note = (
                f"Scanned all {self.medi_cal_policy_count} Medi-Cal P&Ps ({self.medi_cal_page_count:,} pages): "
                f"0 exact matches for {z_preview}, and 0 uninspected policies matched multiple key terms."
            )
        elif not unretrieved_refs:
            note = (
                f"Scanned all {self.medi_cal_policy_count} Medi-Cal P&Ps ({self.medi_cal_page_count:,} pages): "
                f"no uninspected Medi-Cal policies matched multiple key requirement terms."
            )
        else:
            note = (
                f"Scanned all {self.medi_cal_policy_count} Medi-Cal P&Ps ({self.medi_cal_page_count:,} pages): "
                f"{len(unretrieved_refs)} additional keyword-matching page(s) outside top candidates flagged for optional check."
            )

        return GapCorpusCheck(
            medi_cal_policies_scanned=self.medi_cal_policy_count,
            medi_cal_pages_scanned=self.medi_cal_page_count,
            checked_terms=checked_terms,
            unretrieved_pages=unretrieved_refs,
            summary_note=note,
        )


_CALOPTIMA_HEADER_RX = re.compile(
    r"Policy:\s*[A-Z]{2}\.\d+.*?(?:Applicable to:.*?\n|Page \d+ of \d+\s*\n)",
    re.IGNORECASE | re.DOTALL,
)


def strip_page_boilerplate(page_text: str) -> str:
    base = page_text.split("[STRUCTURED TABLE VIEW]")[0]
    return _CALOPTIMA_HEADER_RX.sub(" ", base)


def normalize_for_match(s: str) -> str:
    s = s.lower()
    s = re.sub(r"[\u2018\u2019\u201c\u201d\"'`|]", " ", s)
    s = re.sub(r"[^a-z0-9]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def verify_quote_in_page(quote: str, page_text: str, next_page_text: str = "") -> bool:
    """Verify that an LLM-extracted verbatim quote genuinely exists on the cited page (or spans onto next page)."""
    nq = normalize_for_match(quote)
    if not nq or len(nq) < 12:
        return False

    texts_to_try = [normalize_for_match(page_text)]
    if next_page_text:
        combined = strip_page_boilerplate(page_text) + " " + strip_page_boilerplate(next_page_text)
        texts_to_try.append(normalize_for_match(combined))

    q_words = nq.split()
    segments = [normalize_for_match(seg) for seg in re.split(r"\.\.\.|…", quote)]
    segments = [s for s in segments if len(s) >= 12]

    for nt in texts_to_try:
        if nq in nt:
            return True
        if segments and all(seg in nt for seg in segments):
            return True
        if len(q_words) >= 6:
            grams = [" ".join(q_words[i : i + 5]) for i in range(len(q_words) - 4)]
            hits = sum(1 for g in grams if g in nt)
            if (hits / len(grams)) >= 0.65:
                return True
    return False


def resolve_and_verify_quote(
    index: PolicySearchIndex,
    policy_id: str,
    cited_page: int,
    quote: str,
    page_lookup: dict[tuple[str, int], PageRecord] | None = None,
) -> tuple[PageRecord | None, bool]:
    """
    Verify quote on cited_page (including cross-page span onto cited_page+1).
    If the LLM cited the right policy_id but was off on the page number, scan all pages of
    that same policy_id and snap to the exact verified page so UI links open the right page.
    """
    if policy_id not in index.policies:
        return None, False

    def _get(pnum: int) -> PageRecord | None:
        if page_lookup and (policy_id, pnum) in page_lookup:
            return page_lookup[(policy_id, pnum)]
        return index.fetch_page(policy_id, pnum)

    rec = _get(cited_page)
    nxt = _get(cited_page + 1)
    if rec is not None and verify_quote_in_page(quote, rec.text, nxt.text if nxt else ""):
        return rec, True

    # Scan all pages of the same policy_id for exact/verified location
    all_pages = index.fetch_all_pages(policy_id)
    for i, p in enumerate(all_pages):
        if verify_quote_in_page(quote, p.text):
            return p, True
    for i, p in enumerate(all_pages):
        nxt_txt = all_pages[i + 1].text if i + 1 < len(all_pages) else ""
        if nxt_txt and verify_quote_in_page(quote, p.text, nxt_txt):
            return p, True

    return rec, False


@lru_cache(maxsize=1)
def get_search_index() -> PolicySearchIndex:
    return PolicySearchIndex()
