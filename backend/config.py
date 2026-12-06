from __future__ import annotations

import os
from functools import lru_cache
from pathlib import Path

from dotenv import load_dotenv
from google import genai

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
PP_DIR = DATA_DIR / "Public Policies"
ARTIFACTS_DIR = ROOT / "artifacts"
FRONTEND_DIST = ROOT / "frontend" / "dist"

load_dotenv(ROOT / ".env")

GOOGLE_CLOUD_PROJECT = os.environ.get("GOOGLE_CLOUD_PROJECT", "cathy-dev-coding")
GOOGLE_CLOUD_LOCATION = os.environ.get("GOOGLE_CLOUD_LOCATION", "global")
GOOGLE_CLOUD_EMBEDDING_LOCATION = os.environ.get("GOOGLE_CLOUD_EMBEDDING_LOCATION", "us-central1")
GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-3-flash-preview")
GEMINI_EMBEDDING_MODEL = os.environ.get("GEMINI_EMBEDDING_MODEL", "text-embedding-005")
if os.environ.get("GOOGLE_APPLICATION_CREDENTIALS") and not Path(os.environ["GOOGLE_APPLICATION_CREDENTIALS"]).exists():
    os.environ.pop("GOOGLE_APPLICATION_CREDENTIALS", None)

# Public demo cost-protection guardrails (enabled on Cloud Run via env vars)
PUBLIC_DEMO_MODE = os.environ.get("PUBLIC_DEMO_MODE", "false").lower() in ("1", "true", "yes")
HARD_BUDGET_CAP_USD = float(os.environ.get("HARD_BUDGET_CAP_USD", "1.00"))
LIVE_LLM_ENABLED = os.environ.get("LIVE_LLM_ENABLED", "true").lower() in ("1", "true", "yes")
DEMO_MAX_OBLIGATIONS = int(os.environ.get("DEMO_MAX_OBLIGATIONS", "12"))
RATE_LIMIT_LIVE_PER_HOUR = int(os.environ.get("RATE_LIMIT_LIVE_PER_HOUR", "15"))
RATE_LIMIT_ECM_PER_HOUR = int(os.environ.get("RATE_LIMIT_ECM_PER_HOUR", "2"))
RATE_LIMIT_SEARCH_PER_HOUR = int(os.environ.get("RATE_LIMIT_SEARCH_PER_HOUR", "40"))

@lru_cache(maxsize=1)
def get_gen_client() -> genai.Client:
    return genai.Client(
        vertexai=True,
        project=GOOGLE_CLOUD_PROJECT,
        location=GOOGLE_CLOUD_LOCATION,
    )


@lru_cache(maxsize=1)
def get_embed_client() -> genai.Client:
    return genai.Client(
        vertexai=True,
        project=GOOGLE_CLOUD_PROJECT,
        location=GOOGLE_CLOUD_EMBEDDING_LOCATION,
    )
