# Readily Module

A trust-first Medi-Cal compliance verification and policy-gap workbench built for **Alex**, a compliance analyst at a California Medi-Cal Managed Care Plan (demonstrated on **CalOptima Health's 373 P&Ps**, **DHCS APL 25-008 Hospice Submission Review Form**, and the **145-page January 2026 CalAIM ECM Policy Guide**).

## Why This Design?
Alex's core constraint: *"When I get it wrong, we get a finding... I'd rather take the three days than be fast and wrong."*

Instead of a black-box chatbot, this module acts as an **Evidence & Verification Workbench** with four tabs:
0. **Overview & Guide**:
   - Explains the goal, how the 3 datasets connect (`Public Policies/` shared evidence base vs. two independent DHCS regulatory inputs), step-by-step usage with one-click demo jumps, and clear proper-usage boundaries.
1. **Questionnaire Audit (`Regulatory Questionnaire.pdf`, 64 Hospice APL 25-008 questions)**:
   - Hybrid semantic (`text-embedding-005`) + lexical (`SQLite FTS5 BM25`) retrieval fused via Reciprocal Rank Fusion (RRF), automatically scoped to the **262 Medi-Cal P&Ps** (excluding 111 OneCare/PACE-only PDFs).
   - Two-stage context assembly: loads the **full primary policy** (when ≤ 24 pages, e.g., all 18 pages of `GG.1503`) plus up to 8 cross-policy pages so mid-document caveats and contradictions are never missed.
   - Verbatim quotes server-verified against extracted PDF text (with cross-page span matching & page-number snapping), **Terminology Equivalence Check**, **Contradiction / Caveat Watch** (separating Internal P&P Conflicts from P&P-vs.-DHCS mismatches, with inline **Compare Side-by-Side**), and a **Deterministic Corpus Gap Scan** across all 262 Medi-Cal P&Ps (2,642 pages) on every `GAP`.
   - Click any citation (or **Verify SRF p.X**) to open the **Source Inspector** (highlighted page text, clean HTML table rendering, and embedded original signed PDF at `#page=N`).
   - Human-in-the-loop sign-off (`Approve Yes` / `Confirm Gap` / `Flag Owner`) persisted to SQLite with **Submission-Ready CSV** and **Eval JSONL** exports.
2. **Policy Guide Gap Scanner (`ECM Policy Guidelines.pdf`, 145 pages — Updated January 2026)**:
   - Chapter navigator with **`Updated Jan 2026`** badges + **Paste Any Narrative Text** mode.
   - Concurrent 3-page chunked extraction decomposes dense narrative prose into atomic obligations (`MANDATORY` / `EXPECTED` / `RECOMMENDED`) anchored to exact Policy Guide pages & excerpts, paired with a deterministic **Binding-Sentence Coverage Audit** (`80.0%`, `84.6%`, `95.8%` across the 3 precomputed chapters).
   - Runs every obligation through the Medi-Cal P&P verifier + one-click **Draft Update Brief** generator producing copy-ready redline tickets for policy owners.
3. **Policy Search (`373` P&Ps)**:
   - Instant exact-cosine + BM25 hybrid search with a **Medi-Cal only** filter and live Source Inspector.

### Model Selector & Hard Budget Guardrail
- Built-in top-bar **Vertex AI Gemini Model Selector** supporting 3 tiers (`gemini-2.5-flash` / `gemini-3-flash-preview` / `gemini-2.5-pro`) with live token & USD spend tracking in SQLite and a **server-enforced hard budget cap** (returns `HTTP 429` if reached while precomputed baselines and PDF views keep working at `$0.00`).

## Architecture
- **Backend**: Python FastAPI + PyMuPDF (`fitz`) + SQLite FTS5 + NumPy exact cosine similarity (RRF) + `google-genai` SDK on **Vertex AI** (`gemini-3-flash-preview` default + `text-embedding-005`).
- **Frontend**: React 19 + TypeScript + Vite + Tailwind CSS v4 (served as static assets from FastAPI in a single container).
- **Deployment**: Single multi-stage Docker container for **Google Cloud Run**.

## Local Development

> **Data setup:** Raw PDFs (`data/`) and the generated search index (`artifacts/policies.db`, `artifacts/embeddings.npz`) are gitignored. Place the sample PDFs in `data/` (`Public Policies/`, `Regulatory Questionnaire.pdf`, `ECM Policy Guidelines.pdf`) before running `scripts/build_index.py`. Precomputed JSON baselines and the 20-item golden benchmark are already included in `artifacts/`.

```bash
# 1. Configure .env (Vertex AI via Application Default Credentials — no API key needed)
cat << 'EOF' > .env
GOOGLE_GENAI_USE_VERTEXAI=True
GOOGLE_CLOUD_PROJECT=<your-gcp-project>
GOOGLE_CLOUD_LOCATION=global
GOOGLE_CLOUD_EMBEDDING_LOCATION=us-central1
GEMINI_MODEL=gemini-3-flash-preview
GEMINI_EMBEDDING_MODEL=text-embedding-005
EOF

# 2. Install Python & Frontend dependencies
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
npm --prefix frontend install

# 3. Build PDF search index (and optionally refresh precomputed baselines)
.venv/bin/python scripts/build_index.py
# .venv/bin/python scripts/precompute_baseline.py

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
  --project <your-gcp-project> \
  --region us-central1 \
  --allow-unauthenticated \
  --memory 2Gi \
  --cpu 2 \
  --timeout 180 \
  --set-env-vars "GOOGLE_GENAI_USE_VERTEXAI=True,GOOGLE_CLOUD_PROJECT=<your-gcp-project>,GOOGLE_CLOUD_LOCATION=global,GOOGLE_CLOUD_EMBEDDING_LOCATION=us-central1,GEMINI_MODEL=gemini-3-flash-preview,GEMINI_EMBEDDING_MODEL=text-embedding-005"
```

*(Ensure the Cloud Run service account has `roles/aiplatform.user` on your GCP project, and place `data/` + `artifacts/policies.db` + `artifacts/embeddings.npz` in the build context before deploying.)*

## Boundaries & Deliberate Scoping
- **Proper Usage & Limits**: Built as a triage and evidence-gathering workbench — never auto-submit exported CSVs without human review. Verbatim quote verification proves text presence on the cited page, not legal sufficiency. Policies > 24 pages (e.g., 72-page glossary `AA.1000`) use top-k page retrieval instead of full-document loading.
- **Deliberately Not Built**: Auto-submission to DHCS, Word/PDF redline editor (compliance hands off Policy Update Briefs to policy owners), enterprise auth/RBAC, automated DHCS web scraping.
- **What's Next**: Persistent team database (Cloud SQL/Firestore) for multi-analyst sign-off & audit trail, scaling the 20-item golden eval via exported analyst JSONL, version-diffing when DHCS publishes new Policy Guide revisions, and direct `.docx` submission form export.
