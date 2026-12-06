"""
Persistent Analyst Sign-Off & Golden Eval Flywheel Store (SQLite).
Captures every human verification / override made by Alex so her work persists across
sessions and exports directly into a golden JSONL evaluation dataset.
"""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone

from backend.config import ARTIFACTS_DIR
from backend.models import AnalystReviewRecord

REVIEWS_DB = ARTIFACTS_DIR / "reviews.db"


def _conn() -> sqlite3.Connection:
    conn = sqlite3.connect(REVIEWS_DB)
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS reviews (
            item_key TEXT PRIMARY KEY,
            decision TEXT NOT NULL,
            citation TEXT DEFAULT '',
            notes TEXT DEFAULT '',
            requirement_text TEXT DEFAULT '',
            ai_status TEXT DEFAULT '',
            ai_citation TEXT DEFAULT '',
            updated_at TEXT NOT NULL
        )
        """
    )
    return conn


def list_reviews() -> dict[str, dict]:
    conn = _conn()
    rows = conn.execute(
        "SELECT item_key, decision, citation, notes, requirement_text, ai_status, ai_citation, updated_at FROM reviews"
    ).fetchall()
    conn.close()
    out: dict[str, dict] = {}
    for r in rows:
        out[r[0]] = {
            "item_key": r[0],
            "decision": r[1],
            "citation": r[2],
            "notes": r[3],
            "requirement_text": r[4],
            "ai_status": r[5],
            "ai_citation": r[6],
            "updatedAt": r[7],
        }
    return out


def upsert_review(rec: AnalystReviewRecord) -> dict:
    ts = rec.updated_at or datetime.now(timezone.utc).isoformat()
    conn = _conn()
    conn.execute(
        """
        INSERT INTO reviews (item_key, decision, citation, notes, requirement_text, ai_status, ai_citation, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(item_key) DO UPDATE SET
            decision=excluded.decision,
            citation=excluded.citation,
            notes=excluded.notes,
            requirement_text=CASE WHEN excluded.requirement_text != '' THEN excluded.requirement_text ELSE reviews.requirement_text END,
            ai_status=CASE WHEN excluded.ai_status != '' THEN excluded.ai_status ELSE reviews.ai_status END,
            ai_citation=CASE WHEN excluded.ai_citation != '' THEN excluded.ai_citation ELSE reviews.ai_citation END,
            updated_at=excluded.updated_at
        """,
        (
            rec.item_key,
            rec.decision,
            rec.citation,
            rec.notes,
            rec.requirement_text,
            rec.ai_status,
            rec.ai_citation,
            ts,
        ),
    )
    conn.commit()
    conn.close()
    return {
        "item_key": rec.item_key,
        "decision": rec.decision,
        "citation": rec.citation,
        "notes": rec.notes,
        "requirement_text": rec.requirement_text,
        "ai_status": rec.ai_status,
        "ai_citation": rec.ai_citation,
        "updatedAt": ts,
    }


def export_eval_jsonl() -> str:
    reviews = list_reviews()
    lines: list[str] = []
    for k in sorted(reviews.keys()):
        r = reviews[k]
        ai_said_yes = r["ai_status"] == "COMPLIANT"
        human_said_yes = r["decision"] == "APPROVED_YES"
        lines.append(
            json.dumps(
                {
                    "item_key": r["item_key"],
                    "requirement_text": r["requirement_text"],
                    "ai_status": r["ai_status"],
                    "ai_citation": r["ai_citation"],
                    "analyst_decision": r["decision"],
                    "analyst_citation": r["citation"],
                    "analyst_notes": r["notes"],
                    "ai_human_agreement": ai_said_yes == human_said_yes,
                    "updated_at": r["updatedAt"],
                }
            )
        )
    return "\n".join(lines) + ("\n" if lines else "")
