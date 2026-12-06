"""
LLM Model Selector, Per-IP Rate Limiter & Hard Spend Budget Guardrail Service.

Supports the 3 Vertex AI Gemini tiers (matching project pricing specs), maps retired 2.5 aliases
to active Vertex AI global publisher models on cathy-dev-coding so zero 404s occur, tracks real
input/output/thinking token usage in SQLite, and enforces a thread-safe hard USD budget cap plus
public-demo locks (cap lock, no spend reset, no Pro tier, per-IP rate limits) prior to live calls.
"""

from __future__ import annotations

import sqlite3
import threading
import time
from collections import defaultdict, deque
from datetime import datetime, timezone

from backend.config import (
    ARTIFACTS_DIR,
    GEMINI_MODEL,
    HARD_BUDGET_CAP_USD,
    LIVE_LLM_ENABLED,
    PUBLIC_DEMO_MODE,
    RATE_LIMIT_ECM_PER_HOUR,
    RATE_LIMIT_LIVE_PER_HOUR,
    RATE_LIMIT_SEARCH_PER_HOUR,
)

DB_PATH = ARTIFACTS_DIR / "reviews.db"
_BUDGET_LOCK = threading.Lock()
_RATE_LOCK = threading.Lock()

# Sliding-window per-IP request timestamps keyed by (bucket, ip)
_RATE_BUCKETS: dict[tuple[str, str], deque[float]] = defaultdict(deque)
_BUCKET_LIMITS: dict[str, tuple[int, int, str]] = {
    "live_call": (RATE_LIMIT_LIVE_PER_HOUR, 3600, "live AI checks/briefs"),
    "ecm_extract": (RATE_LIMIT_ECM_PER_HOUR, 3600, "live ECM chapter scans"),
    "search": (RATE_LIMIT_SEARCH_PER_HOUR, 3600, "policy searches"),
}


class BudgetExceededError(RuntimeError):
    """Raised before calling Vertex AI when cumulative spend reaches or exceeds budget_limit_usd."""


class RateLimitExceededError(RuntimeError):
    """Raised before calling Vertex AI when a single client IP exceeds the demo hourly rate limit."""


MODEL_CATALOG: list[dict] = [
    {
        "id": "gemini-2.5-flash",
        "vertex_model": "gemini-3.1-flash-lite",
        "label": "Gemini 2.5 Flash (Lite)",
        "input_per_1m": 0.30,
        "output_per_1m": 2.50,
        "context_window": "1M",
        "best_for": "Cheapest fast verifier / query expansion",
        "pro_tier": False,
    },
    {
        "id": "gemini-3-flash-preview",
        "vertex_model": "gemini-3-flash-preview",
        "label": "Gemini 3 Flash (Default)",
        "input_per_1m": 0.50,
        "output_per_1m": 3.00,
        "context_window": "1M",
        "best_for": "Strong balance of speed, reasoning, and cost",
        "pro_tier": False,
    },
    {
        "id": "gemini-2.5-pro",
        "vertex_model": "gemini-3.1-pro-preview",
        "label": "Gemini 2.5 / 3.1 Pro",
        "input_per_1m": 1.25,
        "output_per_1m": 10.00,
        "context_window": "1M",
        "best_for": "Complex multi-policy contradiction / legal review",
        "pro_tier": True,
    },
]

MODEL_MAP: dict[str, dict] = {m["id"]: m for m in MODEL_CATALOG}
for _m in list(MODEL_CATALOG):
    MODEL_MAP.setdefault(_m["vertex_model"], _m)

DEFAULT_BUDGET_USD = HARD_BUDGET_CAP_USD


def _conn() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, timeout=10.0)
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS llm_settings (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            active_model TEXT NOT NULL,
            budget_limit_usd REAL NOT NULL,
            spent_usd REAL NOT NULL DEFAULT 0.0,
            total_input_tokens INTEGER NOT NULL DEFAULT 0,
            total_output_tokens INTEGER NOT NULL DEFAULT 0,
            call_count INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL
        )
        """
    )
    cur = conn.execute("SELECT id FROM llm_settings WHERE id = 1")
    if cur.fetchone() is None:
        default_id = GEMINI_MODEL if GEMINI_MODEL in MODEL_MAP else "gemini-3-flash-preview"
        conn.execute(
            """
            INSERT INTO llm_settings
            (id, active_model, budget_limit_usd, spent_usd, total_input_tokens, total_output_tokens, call_count, updated_at)
            VALUES (1, ?, ?, 0.0, 0, 0, 0, ?)
            """,
            (default_id, DEFAULT_BUDGET_USD, datetime.now(timezone.utc).isoformat()),
        )
        conn.commit()
    return conn


def _catalog_for_client() -> list[dict]:
    out = []
    for m in MODEL_CATALOG:
        out.append(
            {
                "id": m["id"],
                "vertex_model": m["vertex_model"],
                "label": m["label"],
                "input_per_1m": m["input_per_1m"],
                "output_per_1m": m["output_per_1m"],
                "context_window": m["context_window"],
                "best_for": m["best_for"],
                "disabled_in_demo": bool(PUBLIC_DEMO_MODE and m.get("pro_tier")),
            }
        )
    return out


def get_llm_state() -> dict:
    with _BUDGET_LOCK:
        conn = _conn()
        try:
            row = conn.execute(
                "SELECT active_model, budget_limit_usd, spent_usd, total_input_tokens, total_output_tokens, call_count, updated_at FROM llm_settings WHERE id = 1"
            ).fetchone()
        finally:
            conn.close()

    active_model = row[0] if row and row[0] in MODEL_MAP else "gemini-3-flash-preview"
    if PUBLIC_DEMO_MODE and MODEL_MAP[active_model].get("pro_tier"):
        active_model = "gemini-3-flash-preview"

    stored_limit = float(row[1]) if row else DEFAULT_BUDGET_USD
    limit_usd = HARD_BUDGET_CAP_USD if PUBLIC_DEMO_MODE else stored_limit
    spent_usd = float(row[2]) if row else 0.0
    in_tok = int(row[3]) if row else 0
    out_tok = int(row[4]) if row else 0
    calls = int(row[5]) if row else 0
    updated_at = row[6] if row else ""

    return {
        "active_model": active_model,
        "resolved_vertex_model": MODEL_MAP[active_model]["vertex_model"],
        "budget_limit_usd": round(limit_usd, 4),
        "spent_usd": round(spent_usd, 6),
        "remaining_usd": round(max(0.0, limit_usd - spent_usd), 6),
        "budget_exhausted": (not LIVE_LLM_ENABLED) or (spent_usd >= limit_usd),
        "public_demo_mode": PUBLIC_DEMO_MODE,
        "live_llm_enabled": LIVE_LLM_ENABLED,
        "total_input_tokens": in_tok,
        "total_output_tokens": out_tok,
        "call_count": calls,
        "updated_at": updated_at,
        "models": _catalog_for_client(),
    }


def update_llm_state(
    active_model: str | None = None,
    budget_limit_usd: float | None = None,
    reset_spend: bool = False,
) -> dict:
    if PUBLIC_DEMO_MODE:
        if reset_spend:
            raise PermissionError("Spend reset is locked in public demo mode.")
        if budget_limit_usd is not None:
            raise PermissionError(
                f"Budget cap is locked at ${HARD_BUDGET_CAP_USD:.2f} in public demo mode."
            )
        if active_model is not None and active_model in MODEL_MAP and MODEL_MAP[active_model].get("pro_tier"):
            raise PermissionError(
                "Gemini Pro tier is locked in public demo mode to preserve the shared demo budget. Please use Flash or Flash-Lite."
            )

    state = get_llm_state()
    new_model = state["active_model"]
    if active_model is not None:
        if active_model not in MODEL_MAP:
            raise ValueError(f"Unsupported model '{active_model}'. Allowed: {[m['id'] for m in MODEL_CATALOG]}")
        new_model = MODEL_MAP[active_model]["id"]

    new_limit = min(HARD_BUDGET_CAP_USD, state["budget_limit_usd"])
    if budget_limit_usd is not None:
        new_limit = max(0.01, min(HARD_BUDGET_CAP_USD, float(budget_limit_usd)))

    now = datetime.now(timezone.utc).isoformat()
    with _BUDGET_LOCK:
        conn = _conn()
        try:
            if reset_spend:
                conn.execute(
                    """
                    UPDATE llm_settings
                    SET active_model = ?, budget_limit_usd = ?, spent_usd = 0.0,
                        total_input_tokens = 0, total_output_tokens = 0, call_count = 0, updated_at = ?
                    WHERE id = 1
                    """,
                    (new_model, new_limit, now),
                )
            else:
                conn.execute(
                    """
                    UPDATE llm_settings
                    SET active_model = ?, budget_limit_usd = ?, updated_at = ?
                    WHERE id = 1
                    """,
                    (new_model, new_limit, now),
                )
            conn.commit()
        finally:
            conn.close()
    return get_llm_state()


def check_rate_limit(client_ip: str, bucket: str) -> None:
    """Enforce sliding-window per-IP rate limits in PUBLIC_DEMO_MODE."""
    if not PUBLIC_DEMO_MODE:
        return
    limit, window_sec, label = _BUCKET_LIMITS[bucket]
    now = time.monotonic()
    key = (bucket, client_ip or "unknown")
    with _RATE_LOCK:
        q = _RATE_BUCKETS[key]
        cutoff = now - window_sec
        while q and q[0] < cutoff:
            q.popleft()
        if len(q) >= limit:
            retry_min = max(1, int((q[0] + window_sec - now) / 60) + 1)
            raise RateLimitExceededError(
                f"Demo rate limit reached ({limit} {label} per hour per visitor). "
                f"Try again in ~{retry_min} min. All precomputed SRF/ECM audits and PDF views remain unlimited."
            )
        q.append(now)


def resolve_model_and_check_budget(requested_model: str | None = None) -> tuple[str, dict]:
    """
    Atomically validate LIVE_LLM_ENABLED & budget cap BEFORE making a live Vertex AI call
    and return (vertex_model_id, catalog_entry).
    """
    if not LIVE_LLM_ENABLED:
        raise BudgetExceededError(
            "Live Gemini runs are currently paused. All 64 precomputed Hospice questions, "
            "3 precomputed ECM chapters, PDF viewer, and Policy Search remain available."
        )

    with _BUDGET_LOCK:
        conn = _conn()
        try:
            row = conn.execute(
                "SELECT active_model, budget_limit_usd, spent_usd FROM llm_settings WHERE id = 1"
            ).fetchone()
        finally:
            conn.close()

        active_model = row[0] if row and row[0] in MODEL_MAP else "gemini-3-flash-preview"
        stored_limit = float(row[1]) if row else DEFAULT_BUDGET_USD
        limit_usd = HARD_BUDGET_CAP_USD if PUBLIC_DEMO_MODE else stored_limit
        spent_usd = float(row[2]) if row else 0.0

        if spent_usd >= limit_usd:
            if PUBLIC_DEMO_MODE:
                raise BudgetExceededError(
                    f"Public demo budget cap reached (${spent_usd:.3f} of ${limit_usd:.2f}). "
                    f"All precomputed SRF/ECM results, PDF inspection, and BM25 Policy Search remain available."
                )
            raise BudgetExceededError(
                f"Budget cap reached (${spent_usd:.4f} spent of ${limit_usd:.2f} limit). "
                f"Increase the cap or reset spend in the Model & Budget menu."
            )

        chosen_id = requested_model if (requested_model and requested_model in MODEL_MAP) else active_model
        if PUBLIC_DEMO_MODE and MODEL_MAP[chosen_id].get("pro_tier"):
            chosen_id = "gemini-3-flash-preview"
        entry = MODEL_MAP[chosen_id]
        return entry["vertex_model"], entry


def record_llm_usage(entry: dict, usage_metadata: object | None) -> float:
    """Compute USD cost from Vertex AI usage_metadata and atomically update SQLite spend counters."""
    in_tok = int(getattr(usage_metadata, "prompt_token_count", 0) or 0)
    out_tok = int(getattr(usage_metadata, "candidates_token_count", 0) or 0)
    think_tok = int(getattr(usage_metadata, "thoughts_token_count", 0) or 0)
    billable_out = out_tok + think_tok

    cost = (in_tok / 1_000_000.0) * entry["input_per_1m"] + (billable_out / 1_000_000.0) * entry["output_per_1m"]
    now = datetime.now(timezone.utc).isoformat()

    with _BUDGET_LOCK:
        conn = _conn()
        try:
            conn.execute(
                """
                UPDATE llm_settings
                SET spent_usd = spent_usd + ?,
                    total_input_tokens = total_input_tokens + ?,
                    total_output_tokens = total_output_tokens + ?,
                    call_count = call_count + 1,
                    updated_at = ?
                WHERE id = 1
                """,
                (cost, in_tok, billable_out, now),
            )
            conn.commit()
        finally:
            conn.close()
    return cost
