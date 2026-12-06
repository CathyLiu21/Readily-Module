# Readily Module

A trust-first Medi-Cal compliance verification and policy-gap workbench built for **Alex**, a compliance analyst at a California Medi-Cal Managed Care Plan (demonstrated on **CalOptima Health's 373 P&Ps**, **DHCS APL 25-008 Hospice Submission Review Form**, and the **145-page January 2026 CalAIM ECM Policy Guide**).

## Why This Design?
Alex's core constraint: *"When I get it wrong, we get a finding... I'd rather take the three days than be fast and wrong."*

Instead of a black-box chatbot, this module acts as an **Evidence & Verification Workbench**:
1. **Questionnaire Audit (`Regulatory Questionnaire.pdf`, 64 Hospice APL 25-008 questions)**:
   - Hybrid semantic + lexical retrieval across all **373 CalOptima P&Ps (3,632 pages)** with adjacent-page expansion to catch caveats/contradictions two pages later.
   - Clause-by-clause sub-checks (`MET` / `PARTIAL` / `MISSING`), verbatim quotes post-verified against extracted PDF text, **Terminology Equivalence Flags** (e.g., *retrospective request* ↔ *post-service review*), and **Contradiction / Caveat Watch**.
   - Click any citation to open the **Source Inspector** (highlighted page text + embedded original signed PDF at `#page=N`).
   - Human-in-the-loop sign-off (`Approve Yes` / `Confirm Gap` / `Flag for Policy Owner`), editable final citation, and **Submission-Ready CSV Export**.
2. **Policy Guide Gap Scanner (`ECM Policy Guidelines.pdf`, 145 pages — Updated January 2026)**:
   - Chapter navigator with **`Updated Jan 2026`** badges + **Paste Any Narrative Text** mode.
   - Automatically decomposes dense narrative prose into atomic obligations (`MANDATORY` / `EXPECTED` / `RECOMMENDED`) anchored to exact Policy Guide pages & verbatim excerpts.
   - Runs every obligation through the same 373-policy P&P verifier to surface missing/outdated 2024 P&P rules before DHCS ever sends a questionnaire.
   - One-click **Policy Update Brief** generator producing copy-ready redline tickets for policy owners + **Gap Action Plan CSV Export**.
3. **P&P Library Explorer**:
   - Instant hybrid semantic + BM25 search across all 373 P&Ps with live Source Inspector.

## Architecture
- **Backend**: Python FastAPI + PyMuPDF (`fitz`) + SQLite FTS5 + NumPy cosine similarity (Reciprocal Rank Fusion) + `google-genai` SDK on **Vertex AI** (`gemini-3-flash-preview` + `text-embedding-005`).
- **Frontend**: React 19 + TypeScript + Vite + Tailwind CSS v4 (served as static assets from FastAPI in a single container).
- **Deployment**: Single multi-stage Docker container for **Google Cloud Run**.

## Local Development

```bash
# 1. Configure .env (Vertex AI — no API key needed)
cat << 'EOF' > .env
GOOGLE_GENAI_USE_VERTEXAI=True
GOOGLE_CLOUD_PROJECT=cathy-dev-coding
GOOGLE_CLOUD_LOCATION=global
GOOGLE_CLOUD_EMBEDDING_LOCATION=us-central1
GEMINI_MODEL=gemini-3-flash-preview
GEMINI_EMBEDDING_MODEL=text-embedding-005
EOF

# 2. Install Python & Frontend dependencies
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
npm --prefix frontend install

# 3. Build PDF search index & precomputed baselines (already generated in artifacts/)
.venv/bin/python scripts/build_index.py
.venv/bin/python scripts/precompute_baseline.py

# 4. Run the 20-item hand-audited evaluation benchmark
.venv/bin/python scripts/run_eval.py

# 5. Build frontend & run server
npm --prefix frontend run build
.venv/bin/uvicorn backend.main:app --host 0.0.0.0 --port 8080
```
Open `http://localhost:8080`.

## Evaluation & Verification Summary (`scripts/run_eval.py`)
- **20-Item Hand-Audited Golden Benchmark** (`artifacts/golden_eval.json` — 16 SRF + 4 ECM items verified directly against PDF pages):
  - **Target Policy Retrieval Recall:** `20/20` (**100.0%**)
  - **False-Compliant Rate:** `0/12` (**0.0%** — never marked a true gap, partial, or conflict as compliant)
  - **Binary Triage Accuracy (`Compliant` vs. `Needs Action`):** `20/20` (**100.0%**)
  - **Strict 4-Class Exact Status Match:** `19/20` (**95.0%**)
- **Full Precomputed Baseline Hygiene (138 total items: 64 SRF + 74 ECM obligations):**
  - **Verbatim Quote Verification:** `180/181` (**99.4%**) on SRF; `185/186` (**99.5%**) on ECM
  - **Deterministic Corpus-Wide Gap Scan:** Every `GAP` item scans all `262` Medi-Cal P&Ps (`2,642` pages) for rare regulatory terms/phrases and surfaces any uninspected keyword hits
  - **Scope & Link Integrity:** `0` OneCare/PACE-only leaks; `0` broken policy/page links

## Deploy to Google Cloud Run

```bash
gcloud run deploy readily-workbench \
  --source . \
  --project cathy-dev-coding \
  --region us-central1 \
  --allow-unauthenticated \
  --memory 2Gi \
  --cpu 2 \
  --timeout 180 \
  --set-env-vars "GOOGLE_GENAI_USE_VERTEXAI=True,GOOGLE_CLOUD_PROJECT=cathy-dev-coding,GOOGLE_CLOUD_LOCATION=global,GOOGLE_CLOUD_EMBEDDING_LOCATION=us-central1,GEMINI_MODEL=gemini-3-flash-preview,GEMINI_EMBEDDING_MODEL=text-embedding-005"
```

*(Ensure the Cloud Run service account has `roles/aiplatform.user` on `cathy-dev-coding`.)*

## Deliberate Scoping Decisions
- **Deliberately Not Built**: Auto-submission to DHCS (Alex requires human sign-off), Word/PDF redline editor (compliance hands off update briefs to policy owners), enterprise auth/RBAC, automated DHCS web scraping.
- **What's Next**: Persistent team database (Cloud SQL/Firestore) for multi-analyst sign-off & audit trail, version-diffing when DHCS publishes a new Policy Guide revision, automated APL/Guide ingestion watcher, and direct `.docx` submission form export.
