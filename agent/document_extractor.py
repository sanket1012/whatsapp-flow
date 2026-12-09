import asyncio
import json
import random
from pathlib import Path
import yaml

import fitz  # PyMuPDF
from google import genai
from google.genai import types
from json_repair import repair_json
from config import GEMINI_API_KEY

_client: genai.Client | None = None

# Free tier: ~10 RPM → minimum 6s between calls. Use a single-slot semaphore
# with an enforced inter-call delay so we never exceed the quota.
_gemini_sem = asyncio.Semaphore(1)
_gemini_last_call: float = 0.0
_GEMINI_MIN_INTERVAL = 7.0  # seconds between calls (10 RPM = 6s; 7s gives margin)

_gemini_blocked_until: float = 0.0
_gemini_block_lock = asyncio.Lock()
_gemini_daily_quota_exhausted: bool = False  # set True when daily limit hit; resets at next startup


def get_client() -> genai.Client:
    """Shared Gemini client: Vertex AI when VERTEX_CREDENTIALS is configured, else API key."""
    global _client
    if _client is None:
        import config as _cfg
        if _cfg.VERTEX_CREDENTIALS:
            from google.oauth2 import service_account
            creds = service_account.Credentials.from_service_account_file(
                _cfg.VERTEX_CREDENTIALS, scopes=["https://www.googleapis.com/auth/cloud-platform"])
            _client = genai.Client(vertexai=True, project=_cfg.VERTEX_PROJECT or creds.project_id,
                                   location=_cfg.VERTEX_LOCATION, credentials=creds)
        else:
            _client = genai.Client(api_key=GEMINI_API_KEY)
    return _client


def _load_prompts() -> dict:
    path = Path(__file__).parent / "prompts.yml"
    with open(path) as f:
        return yaml.safe_load(f)


_PROMPTS = _load_prompts()
EXTRACTION_PROMPT: str = _PROMPTS["extractor"]["system_prompt"]
EXCEL_EXTRACTION_PROMPT: str = _PROMPTS["extractor"]["excel_prompt"]

SUPPORTED_IMAGE_MIMETYPES = {
    "image/jpeg", "image/png", "image/webp", "image/gif"
}

EXCEL_MIMETYPES = {
    "application/vnd.ms-excel",                                                    # .xls
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",           # .xlsx
    "application/vnd.ms-excel.sheet.macroEnabled.12",                              # .xlsm
}


def _excel_to_text(path: str) -> str:
    """Convert Excel/CSV file to a plain-text table string for LLM extraction."""
    suffix = Path(path).suffix.lower()
    lines = []
    try:
        if suffix == ".csv":
            import csv
            with open(path, newline="", encoding="utf-8", errors="replace") as f:
                for row in csv.reader(f):
                    if any(row):
                        lines.append(" | ".join(str(c).strip() for c in row))
        elif suffix == ".xls":
            import xlrd
            wb = xlrd.open_workbook(path)
            for sheet in wb.sheets():
                lines.append(f"Sheet: {sheet.name}")
                for row_idx in range(sheet.nrows):
                    row = [str(sheet.cell_value(row_idx, c)).strip() for c in range(sheet.ncols)]
                    if any(row):
                        lines.append(" | ".join(row))
        else:
            import openpyxl
            wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
            for sheet in wb.worksheets:
                lines.append(f"Sheet: {sheet.title}")
                for row in sheet.iter_rows(values_only=True):
                    cells = [str(c).strip() if c is not None else "" for c in row]
                    if any(cells):
                        lines.append(" | ".join(cells))
    except Exception as e:
        return f"Could not read Excel file: {e}"
    return "\n".join(lines)[:8000]


def _pdf_to_image_bytes(pdf_path: str) -> bytes | None:
    """Render first page of PDF to PNG bytes.
    Returns None if the page renders blank (encrypted / empty PDF).
    """
    doc = fitz.open(pdf_path)
    if doc.is_encrypted:
        return None
    page = doc.load_page(0)
    mat = fitz.Matrix(2, 2)  # 2x zoom for better OCR
    pix = page.get_pixmap(matrix=mat)
    data = pix.tobytes("png")
    # A valid rendered page is always several KB; < 2 KB means blank
    if len(data) < 2048:
        return None
    return data


def _image_to_bytes(image_path: str) -> bytes:
    with open(image_path, "rb") as f:
        return f.read()


def _sniff_mimetype(path: Path, declared: str) -> str:
    """Return the true mimetype based on file magic bytes, ignoring the declared one."""
    try:
        header = path.read_bytes()[:8]
        if header[:4] == b"%PDF":
            return "application/pdf"
        if header[:6] in (b"GIF87a", b"GIF89a"):
            return "image/gif"
        if header[:8] == b"\x89PNG\r\n\x1a\n":
            return "image/png"
        if header[:2] in (b"\xff\xd8", b"\xff\xe0", b"\xff\xe1"):
            return "image/jpeg"
        if header[:4] == b"RIFF" or header[8:12] == b"WEBP":
            return "image/webp"
        # ZIP-based formats (.xlsx, .xlsm) — keep declared if it's already Excel, else infer from extension
        if header[:2] == b"PK":
            suffix = path.suffix.lower()
            if suffix in (".xlsx", ".xlsm"):
                return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            if suffix == ".xls":
                return "application/vnd.ms-excel"
            return declared
        # Legacy .xls magic (BIFF format: D0 CF 11 E0)
        if header[:4] == b"\xd0\xcf\x11\xe0":
            return "application/vnd.ms-excel"
    except Exception:
        pass
    return declared


async def extract_document(
    local_path: str,
    mimetype: str,
    *,
    owner_user_id: str | None = None,
    seller_id: int | str | None = None,
    entity_type_id: int | None = None,
) -> dict:
    """Run Gemini Vision on an attachment and return structured extraction.

    If owner_user_id is set (non-admin), resolves a per-user extractor prompt via
    prompt_resolver — otherwise uses the built-in EXTRACTION_PROMPT (admin default).
    """
    path = Path(local_path)
    if not path.exists():
        return {"doc_type": "other", "raw_text": "File not found"}

    # Resolve per-user override, if any
    _effective_prompt: str = EXTRACTION_PROMPT
    if owner_user_id and owner_user_id != "00000000-0000-0000-0000-000000000001":
        try:
            from prompt_resolver import resolve_prompt   # type: ignore
            _p = await resolve_prompt(
                "document_ocr",
                user_id=owner_user_id,
                seller_id=seller_id,
                entity_type_id=entity_type_id,
            )
            if _p:
                _effective_prompt = _p
        except Exception as _e:
            print(f"[extractor] resolver error, falling back: {_e}")

    # Always sniff actual format — stored mimetype is often wrong (e.g. PDF stored as image/gif)
    actual_mimetype = _sniff_mimetype(path, mimetype)

    global _gemini_last_call, _gemini_blocked_until, _gemini_daily_quota_exhausted

    try:
        # Excel: convert to text and send as text-only Gemini prompt
        if actual_mimetype in EXCEL_MIMETYPES or path.suffix.lower() in (".xls", ".xlsx", ".xlsm", ".csv"):
            excel_text = _excel_to_text(str(path))
            if not excel_text or excel_text.startswith("Could not read"):
                return {"doc_type": "other", "raw_text": excel_text or "Empty Excel file"}

            client = get_client()
            if _gemini_daily_quota_exhausted:
                return {"document_type": "Unreadable", "fields": {}, "summary": "Gemini daily quota exhausted"}

            async with _gemini_sem:
                now = asyncio.get_event_loop().time()
                wait_for = max(_gemini_blocked_until - now, (_gemini_last_call + _GEMINI_MIN_INTERVAL) - now, 0)
                if wait_for > 0:
                    await asyncio.sleep(wait_for)
                try:
                    response = await client.aio.models.generate_content(
                        model="gemini-2.5-flash",
                        contents=[f"{EXCEL_EXTRACTION_PROMPT}\n\nSPREADSHEET CONTENT:\n{excel_text}"],
                        config=types.GenerateContentConfig(temperature=0),
                    )
                    _gemini_last_call = asyncio.get_event_loop().time()
                except Exception as e:
                    return {"document_type": "Unreadable", "fields": {}, "summary": f"Extraction error: {str(e)[:200]}"}

            raw = response.text.strip()
            if raw.startswith("```"):
                raw = raw.split("```")[1]
                if raw.startswith("json"):
                    raw = raw[4:]
            try:
                result = json.loads(repair_json(raw))
                return result if isinstance(result, dict) else {"doc_type": "other", "raw_text": raw[:500]}
            except Exception:
                return {"doc_type": "other", "raw_text": raw[:500]}

        if actual_mimetype == "application/pdf":
            # Try rendering page 0 to PNG first (better OCR quality)
            image_bytes = _pdf_to_image_bytes(str(path))
            if image_bytes:
                image_mimetype = "image/png"
            else:
                # Blank render (encrypted / empty) — send raw PDF bytes
                image_bytes = _image_to_bytes(str(path))
                image_mimetype = "application/pdf"
        elif actual_mimetype in SUPPORTED_IMAGE_MIMETYPES:
            image_bytes = _image_to_bytes(str(path))
            image_mimetype = actual_mimetype
        else:
            return {"doc_type": "other", "raw_text": f"Unsupported type: {actual_mimetype}"}

        client = get_client()

        if _gemini_daily_quota_exhausted:
            return {"document_type": "Unreadable", "fields": {}, "summary": "Gemini daily quota exhausted — restart agent after midnight PT to reset"}

        last_err: Exception | None = None
        for attempt in range(6):
            # Single-slot semaphore: only one Gemini call runs at a time.
            async with _gemini_sem:
                # Enforce minimum inter-call interval to stay under 10 RPM.
                now = asyncio.get_event_loop().time()
                wait_cooldown = _gemini_blocked_until - now
                wait_interval = (_gemini_last_call + _GEMINI_MIN_INTERVAL) - now
                wait_for = max(wait_cooldown, wait_interval, 0)
                if wait_for > 0:
                    await asyncio.sleep(wait_for)

                try:
                    response = await client.aio.models.generate_content(
                        model="gemini-2.5-flash",
                        contents=[
                            types.Part.from_bytes(data=image_bytes, mime_type=image_mimetype),
                            _effective_prompt,
                        ],
                        config=types.GenerateContentConfig(temperature=0),
                    )
                    _gemini_last_call = asyncio.get_event_loop().time()
                    last_err = None
                except Exception as e:
                    last_err = e
                    if "429" in str(e) or "RESOURCE_EXHAUSTED" in str(e):
                        is_daily = "quota" in str(e).lower() or "daily" in str(e).lower() or "per day" in str(e).lower()
                        if is_daily:
                            _gemini_daily_quota_exhausted = True
                            print(f"[extractor] Gemini daily quota exhausted — skipping all OCR until restart", flush=True)
                            break
                        penalty = min(30 * (2 ** attempt), 120) + random.uniform(0, 5)
                        print(f"[extractor] 429 rate limit, backing off {penalty:.1f}s (attempt {attempt+1}/6)", flush=True)
                        async with _gemini_block_lock:
                            _gemini_blocked_until = max(
                                _gemini_blocked_until,
                                asyncio.get_event_loop().time() + penalty,
                            )
                        # Don't sleep here — semaphore is held, release it first
                    else:
                        raise

            if last_err is None:
                break
            if "429" in str(last_err) or "RESOURCE_EXHAUSTED" in str(last_err):
                # Sleep outside the semaphore so other code isn't blocked
                await asyncio.sleep(min(30 * (2 ** attempt), 120))

        if last_err:
            if _gemini_daily_quota_exhausted:
                return {"document_type": "Unreadable", "fields": {}, "summary": "Gemini daily quota exhausted"}
            return {"document_type": "Unreadable", "fields": {}, "summary": f"Rate limited: {str(last_err)[:100]}"}

        raw = response.text.strip()
        if raw.startswith("```"):
            raw = raw.split("```")[1]
            if raw.startswith("json"):
                raw = raw[4:]

        result = json.loads(repair_json(raw))
        if not isinstance(result, dict):
            return {"document_type": "Unreadable", "fields": {}, "summary": f"Could not parse response: {str(result)[:100]}"}
        return result

    except Exception as e:
        return {"document_type": "Unreadable", "fields": {}, "summary": f"Extraction error: {str(e)[:200]}"}


async def extract_documents_batch(
    items: list[dict], concurrency: int = 10,
    on_progress: object = None,
) -> dict[str, dict]:
    """Run OCR on multiple attachments in parallel.

    items: list of {"filename": str, "local_path": str, "mimetype": str}
    on_progress: optional callable(done: int) called after each item completes
    Returns: {filename -> extraction_dict}
    """
    sem = asyncio.Semaphore(concurrency)
    results: dict[str, dict] = {}
    done_count = 0

    async def _run(item: dict) -> None:
        nonlocal done_count
        async with sem:
            result = await extract_document(item["local_path"], item["mimetype"])
            results[item["filename"]] = result
            done_count += 1
            if on_progress:
                on_progress(done_count)

    tasks = [asyncio.create_task(_run(item)) for item in items]
    await asyncio.gather(*tasks, return_exceptions=True)
    return results
