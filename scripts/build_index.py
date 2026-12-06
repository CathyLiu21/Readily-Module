"""
Offline ingestion & indexing pipeline for all 375 PDFs in data/:
1. Indexes all 373 CalOptima P&Ps into SQLite (metadata + page text + FTS5)
   and computes normalized float16 Gemini embeddings (artifacts/embeddings.npz).
2. Parses Regulatory Questionnaire.pdf into 64 structured Hospice APL 25-008 questions.
3. Parses ECM Policy Guidelines.pdf (145 pages) into structured TOC sections with
   automatic detection of (Updated January 2026) markers.
"""

from __future__ import annotations

import glob
import json
import os
import re
import sqlite3
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import fitz  # PyMuPDF
import numpy as np
from dotenv import load_dotenv
from google import genai
from google.genai import types

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
PP_DIR = DATA_DIR / "Public Policies"
ARTIFACTS_DIR = ROOT / "artifacts"
ARTIFACTS_DIR.mkdir(exist_ok=True)

load_dotenv(ROOT / ".env")

PROJECT = os.environ["GOOGLE_CLOUD_PROJECT"]
EMB_LOCATION = os.environ.get("GOOGLE_CLOUD_EMBEDDING_LOCATION", "us-central1")
EMB_MODEL = os.environ.get("GEMINI_EMBEDDING_MODEL", "text-embedding-005")


def clean_text(text: str) -> str:
    text = text.replace("\x00", "").replace("\ufb01", "fi").replace("\ufb02", "fl")
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def extract_page_with_tables(page: fitz.Page) -> str:
    """Extract clean page text and append Markdown tables when structured tables exist."""
    base_text = clean_text(page.get_text("text"))
    try:
        tf = page.find_tables()
        md_tables: list[str] = []
        for t in tf.tables:
            rows = t.extract()
            if not rows or len(rows) < 2 or len(rows[0]) < 2:
                continue
            cleaned_rows = [
                [re.sub(r"\s+", " ", (c or "")).strip().replace("|", "/") for c in r]
                for r in rows
            ]
            # Skip tiny layout boxes / header metadata blocks with empty cells
            non_empty = sum(1 for r in cleaned_rows for c in r if c)
            if non_empty < 6:
                continue
            header = "| " + " | ".join(cleaned_rows[0]) + " |"
            sep = "| " + " | ".join("---" for _ in cleaned_rows[0]) + " |"
            body = "\n".join("| " + " | ".join(r) + " |" for r in cleaned_rows[1:])
            md_tables.append(f"{header}\n{sep}\n{body}")
        if md_tables:
            return base_text + "\n\n[STRUCTURED TABLE VIEW]\n" + "\n\n".join(md_tables[:3])
    except Exception:
        pass
    return base_text


def parse_applicable_programs(first_page_text: str, folder: str) -> tuple[str, int]:
    """Parse 'Applicable to:' checked boxes (☒/☑) from page 1 of a CalOptima P&P."""
    checked = re.findall(r"[☒☑]\s*([A-Za-z][A-Za-z\- ]{1,24})", first_page_text)
    programs: list[str] = []
    for raw in checked:
        low = raw.lower().strip()
        if "medi-cal" in low or "medical" in low:
            prog = "Medi-Cal"
        elif "onecare" in low:
            prog = "OneCare"
        elif "pace" in low:
            prog = "PACE"
        elif "admin" in low:
            prog = "Administrative"
        else:
            prog = raw.strip()
        if prog not in programs:
            programs.append(prog)

    if not programs:
        f = folder.upper()
        if f == "MA":
            programs = ["OneCare"]
        elif f == "PA":
            programs = ["PACE"]
        else:
            programs = ["Medi-Cal"]

    is_medi_cal = 1 if ("Medi-Cal" in programs or "Administrative" in programs) else 0
    return ", ".join(programs), is_medi_cal


def parse_policy_header(first_page_text: str, filename: str, folder: str) -> dict:
    """Extract structured header fields from page 1 of a CalOptima P&P PDF."""
    # Fallback policy_id from filename (e.g. GG.1503_CEO20240924_v20240901.pdf -> GG.1503)
    fn_id = filename.split("_")[0]

    def grab(label: str) -> str:
        m = re.search(
            rf"{label}:\s*(.+?)(?=\n(?:Policy|Title|Department|Section|CEO Approval|Effective Date|Revised Date|Applicable to|I\.\s*PURPOSE):|\n\n|$)",
            first_page_text,
            re.IGNORECASE | re.DOTALL,
        )
        if not m:
            return ""
        val = re.sub(r"\s+", " ", m.group(1)).strip()
        return val[:200]

    policy_id = grab("Policy") or fn_id
    # Keep policy_id compact if regex caught extra text
    m_pid = re.match(r"([A-Z]{2,4}\.\d+[a-z]?)", policy_id)
    if m_pid:
        policy_id = m_pid.group(1)
    else:
        policy_id = fn_id

    title = grab("Title")
    if not title:
        title = filename.replace(".pdf", "")

    department = grab("Department")
    section = grab("Section")
    effective_date = grab("Effective Date")
    revised_date = grab("Revised Date")

    # Clean dates to MM/DD/YYYY if possible
    for name, val in [("effective_date", effective_date), ("revised_date", revised_date)]:
        dm = re.search(r"\d{2}/\d{2}/\d{4}", val)
        if dm:
            if name == "effective_date":
                effective_date = dm.group(0)
            else:
                revised_date = dm.group(0)

    # Extract version date from filename if revised_date missing
    if not revised_date:
        vm = re.search(r"(?:v\.?|CEO)(\d{4})(\d{2})(\d{2})", filename)
        if vm:
            revised_date = f"{vm.group(2)}/{vm.group(3)}/{vm.group(1)}"

    applicable_to, is_medi_cal = parse_applicable_programs(first_page_text, folder)

    return {
        "policy_id": policy_id,
        "title": title,
        "department": department,
        "section": section,
        "effective_date": effective_date,
        "revised_date": revised_date,
        "applicable_to": applicable_to,
        "is_medi_cal": is_medi_cal,
        "folder": folder,
    }


def index_public_policies() -> tuple[list[dict], list[tuple[int, str]]]:
    """Parse all 373 PDFs into artifacts/policies.db and return embedding inputs."""
    db_path = ARTIFACTS_DIR / "policies.db"
    if db_path.exists():
        db_path.unlink()

    conn = sqlite3.connect(db_path)
    cur = conn.cursor()
    cur.executescript(
        """
        CREATE TABLE policies (
            policy_id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            department TEXT,
            section TEXT,
            effective_date TEXT,
            revised_date TEXT,
            applicable_to TEXT NOT NULL,
            is_medi_cal INTEGER NOT NULL,
            folder TEXT NOT NULL,
            rel_path TEXT NOT NULL,
            page_count INTEGER NOT NULL
        );

        CREATE TABLE pages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            policy_id TEXT NOT NULL,
            page_number INTEGER NOT NULL,
            text TEXT NOT NULL,
            FOREIGN KEY (policy_id) REFERENCES policies(policy_id)
        );

        CREATE INDEX idx_pages_policy ON pages(policy_id, page_number);

        CREATE VIRTUAL TABLE pages_fts USING fts5(
            policy_id,
            title,
            text,
            tokenize='porter unicode61'
        );
        """
    )

    pdfs = sorted(glob.glob(str(PP_DIR / "*" / "*.pdf")))
    print(f"Found {len(pdfs)} P&P PDFs in Public Policies/")

    seen_ids: dict[str, int] = {}
    policies_meta: list[dict] = []
    embed_items: list[tuple[int, str]] = []  # (page_row_id, text_for_embedding)

    for idx, pdf_path in enumerate(pdfs, 1):
        p = Path(pdf_path)
        folder = p.parent.name
        rel_path = str(p.relative_to(PP_DIR))

        doc = fitz.open(p)
        page_count = len(doc)
        first_text = clean_text(doc[0].get_text("text")) if page_count > 0 else ""
        meta = parse_policy_header(first_text, p.name, folder)

        # Deduplicate policy_id if two files share one
        pid = meta["policy_id"]
        if pid in seen_ids:
            seen_ids[pid] += 1
            pid = f"{pid}_{seen_ids[pid]}"
            meta["policy_id"] = pid
        else:
            seen_ids[pid] = 1

        meta["rel_path"] = rel_path
        meta["page_count"] = page_count

        cur.execute(
            """
            INSERT INTO policies (policy_id, title, department, section, effective_date, revised_date, applicable_to, is_medi_cal, folder, rel_path, page_count)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                meta["policy_id"],
                meta["title"],
                meta["department"],
                meta["section"],
                meta["effective_date"],
                meta["revised_date"],
                meta["applicable_to"],
                meta["is_medi_cal"],
                meta["folder"],
                meta["rel_path"],
                meta["page_count"],
            ),
        )
        policies_meta.append(meta)

        for page_idx in range(page_count):
            page_num = page_idx + 1
            raw = extract_page_with_tables(doc[page_idx])
            cur.execute(
                "INSERT INTO pages (policy_id, page_number, text) VALUES (?, ?, ?)",
                (pid, page_num, raw),
            )
            row_id = cur.lastrowid
            cur.execute(
                "INSERT INTO pages_fts (rowid, policy_id, title, text) VALUES (?, ?, ?, ?)",
                (row_id, pid, meta["title"], raw),
            )
            emb_text = (
                f"Policy {pid} [{meta['applicable_to']}]: {meta['title']} "
                f"(Dept: {meta['department']}, Revised: {meta['revised_date']}, Page {page_num})\n{raw[:2600]}"
            )
            embed_items.append((row_id, emb_text))

        doc.close()
        if idx % 50 == 0 or idx == len(pdfs):
            print(f"  Parsed {idx}/{len(pdfs)} policies ({len(embed_items)} pages total)")

    conn.commit()
    conn.close()
    print(f"Saved SQLite FTS5 DB to {db_path} ({len(policies_meta)} policies, {len(embed_items)} pages)")
    return policies_meta, embed_items


def build_embeddings(embed_items: list[tuple[int, str]]) -> None:
    """Compute normalized Gemini embeddings for every P&P page in parallel batches."""
    out_path = ARTIFACTS_DIR / "embeddings.npz"
    client = genai.Client(vertexai=True, project=PROJECT, location=EMB_LOCATION)

    batch_size = 20
    batches: list[tuple[int, list[tuple[int, str]]]] = []
    for i in range(0, len(embed_items), batch_size):
        batches.append((i, embed_items[i : i + batch_size]))

    print(f"Computing {EMB_MODEL} embeddings for {len(embed_items)} pages in {len(batches)} batches...")
    t0 = time.time()

    results: dict[int, tuple[list[int], list[list[float]]]] = {}

    def embed_batch(start_idx: int, items: list[tuple[int, str]]):
        row_ids = [r[0] for r in items]
        texts = [(r[1][:2400] if r[1].strip() else "empty page") for r in items]
        for attempt in range(4):
            try:
                resp = client.models.embed_content(
                    model=EMB_MODEL,
                    contents=texts,
                    config=types.EmbedContentConfig(task_type="RETRIEVAL_DOCUMENT"),
                )
                vecs = [e.values for e in resp.embeddings]
                return start_idx, row_ids, vecs
            except Exception as exc:
                if attempt == 3:
                    raise
                time.sleep(1.5 * (attempt + 1))

    completed = 0
    with ThreadPoolExecutor(max_workers=8) as pool:
        futs = [pool.submit(embed_batch, s, b) for s, b in batches]
        for fut in as_completed(futs):
            start_idx, row_ids, vecs = fut.result()
            results[start_idx] = (row_ids, vecs)
            completed += 1
            if completed % 15 == 0 or completed == len(batches):
                print(f"  Embedded {completed}/{len(batches)} batches ({time.time() - t0:.1f}s)")

    all_ids: list[int] = []
    all_vecs: list[list[float]] = []
    for s in sorted(results.keys()):
        rids, vecs = results[s]
        all_ids.extend(rids)
        all_vecs.extend(vecs)

    mat = np.array(all_vecs, dtype=np.float32)
    norms = np.linalg.norm(mat, axis=1, keepdims=True)
    norms[norms == 0] = 1.0
    mat = (mat / norms).astype(np.float16)

    np.savez_compressed(out_path, page_ids=np.array(all_ids, dtype=np.int32), embeddings=mat)
    size_mb = out_path.stat().st_size / (1024 * 1024)
    print(f"Saved embeddings to {out_path} shape={mat.shape} ({size_mb:.2f} MB) in {time.time() - t0:.1f}s")


def categorize_srf_question(qnum: int) -> str:
    if qnum <= 5:
        return "Coverage & Benefit Periods"
    if qnum <= 9:
        return "Network, Access & Out-of-Network"
    if qnum <= 17:
        return "Certification, Election & Terminal Status"
    if qnum <= 22:
        return "Prior Authorization & Levels of Care"
    if qnum <= 33:
        return "Election Elements, Covered Services & Revocation"
    if qnum <= 37:
        return "Pediatric, EPSDT, CCS & Interdisciplinary Care"
    if qnum <= 46:
        return "Rates, Billing & Long-Term Care (SNF/NF)"
    if qnum <= 54:
        return "Dual Eligibles, OHC & Physician Billing"
    return "Utilization Review, Program Integrity & Audits"


def parse_srf_questionnaire() -> list[dict]:
    """Parse Regulatory Questionnaire.pdf into 64 clean question objects."""
    pdf_path = DATA_DIR / "Regulatory Questionnaire.pdf"
    doc = fitz.open(pdf_path)

    full_lines: list[str] = []
    for pno, page in enumerate(doc, 1):
        txt = page.get_text("text")
        # Strip footer/boilerplate
        txt = re.sub(r"Rev\.\s*08/2023", "", txt)
        full_lines.append(txt)
    doc.close()

    combined = "\n".join(full_lines)
    # Start right after "Review Findings:"
    start = combined.find("Review Findings:")
    body = combined[start + len("Review Findings:") :] if start != -1 else combined

    # Split on numbered items 1. .. 64. at start of line
    matches = list(re.finditer(r"(?m)^\s*(\d{1,2})\.\s+(?=Does the P&P)", body))
    questions: list[dict] = []

    for i, m in enumerate(matches):
        qnum = int(m.group(1))
        seg_start = m.end()
        seg_end = matches[i + 1].start() if i + 1 < len(matches) else len(body)
        chunk = body[seg_start:seg_end]

        # Extract APL reference
        ref_m = re.search(r"\(Reference:\s*([^)]+)\)", chunk)
        apl_ref = ref_m.group(1).strip() if ref_m else "APL 25-008"
        if ref_m:
            q_raw = chunk[: ref_m.start()]
        else:
            q_raw = chunk

        # Clean whitespace and stray Yes/No/Citation markers
        q_clean = re.sub(r"\bYes\s+No\b.*$", "", q_raw, flags=re.S)
        q_clean = re.sub(r"\bCitation:.*$", "", q_clean, flags=re.S)
        q_clean = re.sub(r"\s+", " ", q_clean).strip()

        questions.append(
            {
                "id": qnum,
                "question_text": q_clean,
                "apl_reference": apl_ref,
                "category": categorize_srf_question(qnum),
            }
        )

    out_path = ARTIFACTS_DIR / "srf_questions.json"
    out_path.write_text(
        json.dumps(
            {
                "form_title": "DHCS Submission Review Form — APL 25-008: Hospice Services and Medi-Cal Managed Care",
                "apl_id": "APL 25-008",
                "source_file": "Regulatory Questionnaire.pdf",
                "question_count": len(questions),
                "questions": questions,
            },
            indent=2,
        )
    )
    print(f"Parsed {len(questions)} SRF questions -> {out_path}")
    return questions


ECM_SECTIONS = [
    ("sec-1", "I. Introduction", 3, 4),
    ("sec-2", "II. What is Enhanced Care Management (ECM)?", 5, 7),
    ("sec-3", "III. ECM Implementation Timeline", 8, 9),
    ("sec-4-overview", "IV. Populations of Focus — Overview & Homelessness (Transitional Rent)", 10, 18),
    ("sec-4-util", "IV.2 Individuals At Risk for Avoidable Hospital/ED Utilization", 19, 23),
    ("sec-4-smhs", "IV.3 Serious Mental Health and/or SUD Needs", 23, 30),
    ("sec-4-ji", "IV.4 Individuals Transitioning from Incarceration", 31, 33),
    ("sec-4-ltc", "IV.5–6 At Risk for LTC & Nursing Facility Transitions", 33, 41),
    ("sec-4-youth", "IV.7–8 Children/Youth in CCS/WCM & Child Welfare", 41, 49),
    ("sec-4-birth", "IV.9 Birth Equity Population of Focus", 49, 54),
    ("sec-5", "V. Core Service Components of ECM (7 Core Services)", 55, 62),
    ("sec-6", "VI. Program Overlaps and Exclusions (incl. Hospice, Duals, TCM)", 62, 88),
    ("sec-7", "VII. ECM Provider Network, Vetting & Documentation Systems", 89, 98),
    ("sec-8-ref", "VIII. Engaging Members — Universal ECM Referral Standards", 98, 102),
    ("sec-8-auth", "VIII. Authorizing ECM & Streamlined Authorization (2026)", 102, 111),
    ("sec-8-assign", "VIII. Provider Assignment, Consent & Discontinuation", 112, 116),
    ("sec-9", "IX. Data System Requirements & Data Sharing", 116, 118),
    ("sec-10", "X. Oversight of ECM Providers, NCQA & Subcontracting", 118, 121),
    ("sec-11", "XI. DHCS Oversight, MOC, Coding & JSON Monitoring", 121, 124),
]


def parse_ecm_guide() -> dict:
    """Parse ECM Policy Guidelines.pdf (145 pages) into structured chapters & pages."""
    pdf_path = DATA_DIR / "ECM Policy Guidelines.pdf"
    doc = fitz.open(pdf_path)

    pages: list[dict] = []
    for i in range(len(doc)):
        txt = extract_page_with_tables(doc[i])
        pages.append({"page_number": i + 1, "text": txt})
    doc.close()

    sections: list[dict] = []
    for sec_id, title, start_p, end_p in ECM_SECTIONS:
        sec_pages = [p for p in pages if start_p <= p["page_number"] <= end_p]
        combined = "\n\n".join(p["text"] for p in sec_pages)
        jan2026_hits = re.findall(r"\(Updated January 2026\)[^\n]*", combined, re.IGNORECASE)
        sections.append(
            {
                "id": sec_id,
                "title": title,
                "start_page": start_p,
                "end_page": end_p,
                "page_count": end_p - start_p + 1,
                "has_jan_2026_update": len(jan2026_hits) > 0,
                "jan_2026_highlights": [h.strip() for h in jan2026_hits[:6]],
            }
        )

    payload = {
        "guide_title": "CalAIM Enhanced Care Management (ECM) Policy Guide",
        "updated": "January 2026",
        "source_file": "ECM Policy Guidelines.pdf",
        "total_pages": len(pages),
        "sections": sections,
        "pages": pages,
    }
    out_path = ARTIFACTS_DIR / "ecm_guide.json"
    out_path.write_text(json.dumps(payload, indent=2))
    print(f"Parsed ECM Policy Guide ({len(pages)} pages, {len(sections)} sections) -> {out_path}")
    return payload


if __name__ == "__main__":
    _, embed_items = index_public_policies()
    build_embeddings(embed_items)
    parse_srf_questionnaire()
    parse_ecm_guide()
    print("ALL INDEXING COMPLETE!")
