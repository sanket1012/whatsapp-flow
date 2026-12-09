"""
main.py — Multi-seller WhatsApp Agent FastAPI server.

All data is stored in a single MySQL database.
Seller config is read from the MySQL sellers table.

Endpoints:
  POST /ingest?                         Live Baileys message OR replay.py message
  GET  /api/replay/days?seller=X        All chat dates + processed flags
  POST /api/replay/day                  Process one day (parse→classify→OCR→summary)
  GET  /api/replay/status?seller=X      {running, progress, total, date, error}
  GET  /api/messages?seller=X&date=Y
  GET  /api/summary?seller=X&date=Y
  GET  /api/documents?seller=X&date=Y
  GET  /api/actions?seller=X&date=Y
  POST /api/actions
  PATCH /api/actions/{id}/resolve?seller=X
  GET  /health
"""

import asyncio
import json
import mimetypes
import functools
import os
import re
import shutil
import time
import traceback
import uuid
import aiomysql
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path

import httpx
from dotenv import load_dotenv
from fastapi import BackgroundTasks, FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse

# Load .env_<APP_ENV> from project root, or backend/.env
_HERE = Path(__file__).parent
load_dotenv(_HERE.parent / f".env_{os.environ.get('APP_ENV', 'stage')}")
load_dotenv(_HERE.parent.parent / "backend" / ".env")

import sys as _sys_main
_wa_agent_dir = str(_HERE / "whatsapp_agent")
if _wa_agent_dir not in _sys_main.path:
    _sys_main.path.insert(0, _wa_agent_dir)

import config as cfg
from classifier import classify_message, classify_messages_batch
from email_agent.classifier import classify_message as email_classify_message
from document_extractor import extract_document, extract_documents_batch
from models import (
    AttachmentIn,
    DocumentExtraction,
    IngestResponse,
    MessageIn,
    ProcessedAttachment,
    ProcessedMessage,
    Summary,
)
from mysql_storage import (
    get_pool,
    create_job,
    update_job,
    get_latest_job,
    get_auth_user,
    get_auth_user_by_id,
    create_auth_user,
    update_last_login,
    count_auth_users,
    update_message_category,
    get_all_messages_for_seller,
)
from mysql_storage import (
    init_mysql_pool,
    close_mysql_pool,
    seed_sellers_and_users,
    ensure_seller,
    save_message,
    save_summary,
    get_messages_for_date,
    get_recent_messages_all,
    get_latest_summary,
    get_summary_for_date,
    get_previous_summary,
    get_recent_summaries,
    get_stats_for_date,
    get_messages_with_documents,
    is_day_processed,
    mark_day_processed,
    unmark_day_processed,
    get_processed_days,
    get_distinct_dates_for_seller,
    get_open_actions,
    get_actions_for_seller,
    get_actions_as_of_date,
    create_action,
    resolve_action,
    delete_actions_for_shipment,
    delete_actions_for_date,
    update_action,
    get_action_by_id,
    get_action_history,
    save_transactions,
    get_transactions,
    delete_transactions,
    reassign_txn_document,
    clear_seller_data,
    clear_all_data,
    get_extracted_filenames,
    get_seller_by_id,
    get_id_by_seller,
    get_seller_by_chat_id,
    create_live_seller_for_owner,
    save_shipment_summary,
    delete_shipment_summary,
    get_shipment_summary_for_date,
    get_previous_shipment_summary,
)
from summarizer import generate_summary

# ── Project layout ─────────────────────────────────────────────────────────────

AGENT_DIR   = _HERE.parent                 # project root
SELLERS_DIR = AGENT_DIR / "sellers"
MEDIA_STORE_DIR = AGENT_DIR / "media_store"
SLACK_WEBHOOK = os.getenv("SLACK_WEBHOOK_URL", "")
AUDIT_API_URL = cfg.AUDIT_API_URL

# ── S3 configuration (from config_<APP_ENV>.yaml) ─────────────────────────────────────────

_S3_BUCKET     = cfg.S3_BUCKET
_S3_REGION     = cfg.S3_REGION
_S3_PREFIX     = cfg.S3_PREFIX
_S3_ACCESS_KEY = cfg.S3_ACCESS_KEY
_S3_SECRET_KEY = cfg.S3_SECRET_KEY

_s3_client = None

def _get_s3_client():
    global _s3_client
    if _s3_client is None:
        import boto3
        _s3_client = boto3.client(
            "s3",
            aws_access_key_id=_S3_ACCESS_KEY,
            aws_secret_access_key=_S3_SECRET_KEY,
            region_name=_S3_REGION,
        )
    return _s3_client


def _resolve_local_path(local_path: str) -> Path:
    """Resolve local_path to an absolute Path, falling back to AGENT_DIR-relative lookup."""
    p = Path(local_path)
    if p.is_absolute():
        if p.exists():
            return p
        # Absolute path doesn't exist — stale path from old install location, try by filename
        return MEDIA_STORE_DIR / p.name
    # Relative path — try resolving against project root first, then media_store directly
    candidate = AGENT_DIR / p
    if candidate.exists():
        return candidate
    return MEDIA_STORE_DIR / p.name


_mp_s3_client = None
_mp_s3_pool = ThreadPoolExecutor(max_workers=4, thread_name_prefix="mp-s3")

def _get_mp_s3_client():
    global _mp_s3_client
    if _mp_s3_client is None:
        import boto3
        _mp_s3_client = boto3.client(
            "s3",
            aws_access_key_id=cfg.MARKETPLACE_S3_ACCESS_KEY,
            aws_secret_access_key=cfg.MARKETPLACE_S3_SECRET_KEY,
            region_name=cfg.MARKETPLACE_S3_REGION,
        )
    return _mp_s3_client


def _upload_marketplace_copy(path: str, key: str, extra: dict) -> str | None:
    """Upload to the marketplace's bucket. Returns its URL, or None on failure."""
    try:
        _get_mp_s3_client().upload_file(path, cfg.MARKETPLACE_S3_BUCKET, key, ExtraArgs=extra)
        return f"https://{cfg.MARKETPLACE_S3_BUCKET}.s3.{cfg.MARKETPLACE_S3_REGION}.amazonaws.com/{key}"
    except Exception as e:
        print(f"[s3] marketplace copy failed for {key}: {e}")
        return None


def _upload_to_s3(local_path: str, event_id: str, filename: str, mimetype: str,
                  marketplace_copy: bool = False) -> tuple[str, str, str | None] | None:
    """Upload a local file to our S3 and, with marketplace_copy (documents that go to the
    marketplace table), in parallel to the marketplace's bucket.
    Returns (s3_key, s3_url, marketplace_file_url) or None if our upload fails;
    marketplace_file_url is None when there is no copy or it failed.
    Our upload is tried 3 times. A media_store file is deleted afterwards even when the
    upload failed, so nothing that missed S3 stays on local disk."""
    if not local_path:
        return None
    resolved = _resolve_local_path(local_path)
    if not resolved.exists():
        return None
    mp_copy = None
    uploaded = False
    try:
        extra = {"ContentType": mimetype} if mimetype else {}
        if marketplace_copy and cfg.MARKETPLACE_S3_BUCKET:
            mp_key = f"{cfg.MARKETPLACE_S3_PREFIX}/{event_id}/{filename}"
            mp_copy = _mp_s3_pool.submit(_upload_marketplace_copy, str(resolved), mp_key, extra)
        s3 = _get_s3_client()
        s3_key = f"{_S3_PREFIX}/attachments/{event_id}/{filename}"
        s3_url = f"https://{_S3_BUCKET}.s3.{_S3_REGION}.amazonaws.com/{s3_key}"
        for attempt in range(_S3_UPLOAD_ATTEMPTS):
            try:
                s3.upload_file(str(resolved), _S3_BUCKET, s3_key, ExtraArgs=extra)
                break
            except Exception as e:
                if attempt == _S3_UPLOAD_ATTEMPTS - 1:
                    raise
                print(f"[s3] upload attempt {attempt + 1} failed for {local_path}: {e} — retrying")
                time.sleep(2 * (attempt + 1))
        uploaded = True
        mp_url = mp_copy.result() if mp_copy else None
        return s3_key, s3_url, mp_url
    except Exception as e:
        print(f"[s3] upload failed after {_S3_UPLOAD_ATTEMPTS} attempts for {local_path}: {e} — no S3 copy")
        return None
    finally:
        if mp_copy:
            try:
                mp_copy.result()  # the marketplace copy reads the same file: let it finish first
            except Exception:
                pass
        if uploaded or _in_media_store(resolved):
            try:
                resolved.unlink()
            except Exception:
                pass


_S3_UPLOAD_ATTEMPTS = 3


def _in_media_store(p: Path) -> bool:
    """True for files in media_store (live WhatsApp downloads). Replay / chat-dump files in
    sellers/ are never deleted on failure."""
    try:
        return p.resolve().parent == MEDIA_STORE_DIR.resolve()
    except OSError:
        return False


def _delete_leftover_media(attachments) -> None:
    """Delete this message's media_store files that are still on disk after /ingest
    (no seller for the group, an error before the S3 upload, ...)."""
    for att in attachments or []:
        if not att.local_path:
            continue
        p = _resolve_local_path(att.local_path)
        if _in_media_store(p):
            try:
                p.unlink(missing_ok=True)
            except OSError:
                pass


def _presigned_url(s3_key: str | None, expiry: int = cfg.S3_PRESIGN_EXPIRY) -> str | None:
    """Generate a presigned GET URL for an S3 object. Returns None if key is missing."""
    if not s3_key:
        return None
    try:
        s3 = _get_s3_client()
        return s3.generate_presigned_url(
            "get_object",
            Params={"Bucket": _S3_BUCKET, "Key": s3_key},
            ExpiresIn=expiry,
        )
    except Exception as e:
        print(f"[s3] presign failed for {s3_key}: {e}")
        return None

# ── Per-seller state ───────────────────────────────────────────────────────────

_replay_states: dict[str, dict] = {}
_txn_build_states: dict[str, dict] = {}  # seller_id → {running, total, processed, status, error}
_full_run_states: dict[str, dict] = {}   # seller_id → full categorization progress
_full_run_tasks: dict[str, asyncio.Task] = {}  # seller_id → running asyncio Task


def _default_state() -> dict:
    return {"running": False, "date": None, "progress": 0, "total": 0, "error": None, "skipped": False, "rolling_summary": None}


def _get_state(seller_id: str) -> dict:
    if seller_id not in _replay_states:
        _replay_states[seller_id] = _default_state()
    return _replay_states[seller_id]


# ── Action deduplication helper ───────────────────────────────────────────────

_ID_PATTERN = re.compile(r'\b(SH[-\d]{6,}|DN[-\w]+|26/[A-Z]+/DN\d+)\b', re.IGNORECASE)

def _action_fingerprint(action_type: str, description: str, reference: str | None) -> tuple:
    """Return a key that identifies semantically duplicate actions.
    Two actions are duplicates if they share the same type and at least one
    SH/DN identifier extracted from their description+reference."""
    combined = f"{description} {reference or ''}"
    ids = frozenset(m.upper() for m in _ID_PATTERN.findall(combined))
    return (action_type, ids if ids else (reference or "").upper())


# ── Seller config helpers ──────────────────────────────────────────────────────

async def _group_id_for(seller_id: str) -> str:
    """Return the group_id to use for DB queries (chat_id for live, seller_id for dump)."""
    rec = await get_seller_by_id(seller_id)
    if rec and rec.get("chat_id"):
        return rec["chat_id"]
    return str(seller_id)


async def _resolve_chat_path(seller_id: str) -> str | None:
    """Find _chat.txt for a seller: check input_dir then seller workspace."""
    rec = await get_seller_by_id(seller_id)
    seller_name = rec["name"] if rec else str(seller_id)
    seller_dir = SELLERS_DIR / seller_name

    # input_dir (exported WhatsApp folder)
    if rec and rec.get("input_dir"):
        for name in ["_chat.txt", "chat.txt"]:
            p = Path(rec["input_dir"]) / name
            if p.exists():
                return str(p)

    # seller workspace
    for name in ["_chat.txt", "chat.txt"]:
        p = seller_dir / name
        if p.exists():
            return str(p)

    return None


async def _resolve_attachments_src(seller_id: str) -> str:
    """Return the directory that contains attachment files for the export."""
    rec = await get_seller_by_id(seller_id)
    seller_name = rec["name"] if rec else str(seller_id)
    seller_dir = SELLERS_DIR / seller_name

    if rec and rec.get("input_dir"):
        p = Path(rec["input_dir"])
        if p.exists():
            # Attachments may be in an 'attachments' subfolder of input_dir
            sub = p / "attachments"
            if sub.exists() and any(sub.iterdir()):
                return str(sub)
            # Or directly alongside _chat.txt
            return str(p)

    sub = seller_dir / "attachments"
    if sub.exists() and any(sub.iterdir()):
        return str(sub)

    return str(seller_dir)


# ── Chat parser ────────────────────────────────────────────────────────────────

# Format A: [DD/MM/YY, HH:MM:SS] Sender: body  (WhatsApp export with brackets)
_CHAT_LINE_RE = re.compile(
    r"^\[(\d{1,2}/\d{1,2}/\d{2,4}),\s*(\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AP]M)?)\]\s+(.+?):\s(.*)$",
    re.DOTALL | re.IGNORECASE,
)
# Format B: D/M/YY, H:MM am/pm - Sender: body  (WhatsApp export without brackets)
_CHAT_LINE_RE2 = re.compile(
    r"^(\d{1,2}/\d{1,2}/\d{2,4}),\s*(\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AP]M)?)\s+-\s+(.+?):\s(.*)$",
    re.DOTALL | re.IGNORECASE,
)
# Format A: <attached: filename>
_ATTACH_RE = re.compile(r"<attached:\s*(.+?)>")
# Format B: filename (file attached)
_ATTACH_RE2 = re.compile(r"^(.+?)\s+\(file attached\)$")
# Omitted media marker — strip from text, no file to resolve
_MEDIA_OMITTED_RE = re.compile(r"<Media omitted>", re.IGNORECASE)
# Bare filename on its own line (follows <Media omitted>): e.g. "IMG-20251014-WA0009.jpg"
_BARE_FILE_RE = re.compile(
    r"^[\w\s\-().]+\.(jpg|jpeg|png|pdf|webp|gif|mp4|docx|doc|xlsx|xls|csv|zip|vcf)$",
    re.IGNORECASE,
)
_SYSTEM_RE = re.compile(
    r"Messages and calls are end-to-end|created group|added |changed the|deleted this message",
    re.IGNORECASE,
)
_MIME_MAP = {
    ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
    ".pdf": "application/pdf", ".webp": "image/webp", ".gif": "image/gif",
}


_DMY_FORMATS = [
    "%d/%m/%y %I:%M:%S %p", "%d/%m/%Y %I:%M:%S %p",
    "%d/%m/%y %I:%M %p",    "%d/%m/%Y %I:%M %p",
    "%d/%m/%y %H:%M:%S",    "%d/%m/%Y %H:%M:%S",
    "%d/%m/%y %H:%M",       "%d/%m/%Y %H:%M",
]
_MDY_FORMATS = [f.replace("%d/%m", "%m/%d") for f in _DMY_FORMATS]


@functools.lru_cache(maxsize=64)
def _chat_is_month_first(chat_path: str, _mtime: float) -> bool:
    """A chat export uses one date order throughout. Decide it from any date
    whose first or second part is > 12; default day-first (Indian locale)."""
    with open(chat_path, encoding="utf-8", errors="replace") as f:
        for line in f:
            groups = _match_chat_line(re.sub(r"^[\u200e\u200f\u202a-\u202e\uFEFF]+", "", line))
            if not groups:
                continue
            parts = groups[0].split("/")
            if len(parts) < 2 or not (parts[0].isdigit() and parts[1].isdigit()):
                continue
            if int(parts[0]) > 12:
                return False
            if int(parts[1]) > 12:
                return True
    return False


def _month_first(chat_path: str) -> bool:
    return _chat_is_month_first(chat_path, os.path.getmtime(chat_path))


def _parse_ts(date_str: str, time_str: str, month_first: bool = False) -> datetime | None:
    time_str = time_str.strip()
    for fmt in (_MDY_FORMATS + _DMY_FORMATS) if month_first else (_DMY_FORMATS + _MDY_FORMATS):
        try:
            return datetime.strptime(f"{date_str} {time_str}", fmt)
        except ValueError:
            continue
    return None


def _match_chat_line(line: str):
    """Try both chat line formats. Returns (date_str, time_str, sender, body) or None."""
    m = _CHAT_LINE_RE.match(line)
    if m:
        return m.groups()
    m = _CHAT_LINE_RE2.match(line)
    if m:
        return m.groups()
    return None


def _extract_attachments_from_text(text: str) -> tuple[list[str], str]:
    """
    Find attachment references in all formats.
    Returns (list_of_filenames, cleaned_text).
    """
    filenames = []
    remaining_lines = []
    for line in text.split("\n"):
        stripped = line.strip()
        # Format A: <attached: filename>
        m = _ATTACH_RE.match(stripped)
        if m:
            filenames.append(m.group(1).strip())
            continue
        # Format B: filename (file attached)
        m = _ATTACH_RE2.match(stripped)
        if m:
            filenames.append(m.group(1).strip())
            continue
        # Format C: <Media omitted> — drop silently, no file to resolve
        if _MEDIA_OMITTED_RE.match(stripped):
            continue
        # Format D: bare filename continuation line after <Media omitted>
        if _BARE_FILE_RE.match(stripped):
            filenames.append(stripped)
            continue
        remaining_lines.append(line)
    return filenames, "\n".join(remaining_lines).strip()


def _parse_day_messages(chat_path: str, target_date: str) -> list[dict]:
    month_first = _month_first(chat_path)
    messages: list[dict] = []
    current: dict | None = None

    with open(chat_path, encoding="utf-8", errors="replace") as f:
        for raw_line in f:
            line = re.sub(r"^[\u200e\u200f\u202a-\u202e\uFEFF]+", "", raw_line.rstrip("\n"))
            groups = _match_chat_line(line)
            if groups:
                date_str, time_str, sender, body = groups
                body = re.sub(r"[\u200e\u200f\u202a-\u202e\uFEFF]+", "", body).strip()

                if _SYSTEM_RE.search(body) or _SYSTEM_RE.search(sender):
                    continue

                dt = _parse_ts(date_str, time_str, month_first)
                if dt is None or dt.strftime("%Y-%m-%d") != target_date:
                    if current:
                        messages.append(current)
                        current = None
                    continue

                ts = dt.replace(tzinfo=timezone.utc).isoformat()

                if (
                    current
                    and current["sender"] == sender.strip()
                    and current["timestamp"] == ts
                ):
                    if body:
                        current["text"] = (current["text"] + "\n" + body).strip()
                    continue

                if current:
                    messages.append(current)

                current = {
                    "timestamp": ts,
                    "updated_at": target_date,
                    "sender": sender.strip(),
                    "text": body,
                    "attachments": [],
                }

            elif current and line.strip():
                current["text"] += "\n" + line.strip()

    if current:
        messages.append(current)

    messages = [m for m in messages if m["text"].strip() or m["attachments"]]
    return messages


def _parse_all_messages(chat_path: str) -> list[dict]:
    """Parse ALL messages from a chat dump (no date filter)."""
    month_first = _month_first(chat_path)
    messages: list[dict] = []
    current: dict | None = None

    with open(chat_path, encoding="utf-8", errors="replace") as f:
        for raw_line in f:
            line = re.sub(r"^[\u200e\u200f\u202a-\u202e\uFEFF]+", "", raw_line.rstrip("\n"))
            groups = _match_chat_line(line)
            if groups:
                date_str, time_str, sender, body = groups
                body = re.sub(r"[\u200e\u200f\u202a-\u202e\uFEFF]+", "", body).strip()

                if _SYSTEM_RE.search(body) or _SYSTEM_RE.search(sender):
                    continue

                dt = _parse_ts(date_str, time_str, month_first)
                if dt is None:
                    if current:
                        messages.append(current)
                        current = None
                    continue

                ts = dt.replace(tzinfo=timezone.utc).isoformat()
                updated_at = dt.strftime("%Y-%m-%d")

                if (
                    current
                    and current["sender"] == sender.strip()
                    and current["timestamp"] == ts
                ):
                    if body:
                        current["text"] = (current["text"] + "\n" + body).strip()
                    continue

                if current:
                    messages.append(current)

                current = {
                    "timestamp": ts,
                    "updated_at": updated_at,
                    "sender": sender.strip(),
                    "text": body,
                    "attachments": [],
                }

            elif current and line.strip():
                current["text"] += "\n" + line.strip()

    if current:
        messages.append(current)

    messages = [m for m in messages if m["text"].strip() or m["attachments"]]
    return messages


def _get_all_chat_dates(chat_path: str) -> list[str]:
    """Scan chat_path and return all unique YYYY-MM-DD dates, sorted."""
    month_first = _month_first(chat_path)
    dates: set[str] = set()
    with open(chat_path, encoding="utf-8", errors="replace") as f:
        for line in f:
            groups = _match_chat_line(line)
            if groups:
                dt = _parse_ts(groups[0], groups[1], month_first)
                if dt:
                    dates.add(dt.strftime("%Y-%m-%d"))
    return sorted(dates)


def _resolve_attachment(filename: str, attachments_src: str, dest_dir: str) -> dict:
    """Copy attachment from source folder to dest_dir. Returns AttachmentIn-compatible dict.
    If the file is not found (e.g. <Media omitted>), returns a stub with local_path=None
    so the message is still recorded as having an attachment."""
    filename = filename.strip()
    mime, _ = mimetypes.guess_type(filename)
    mime = mime or _MIME_MAP.get(Path(filename).suffix.lower(), "application/octet-stream")

    src = Path(attachments_src) / filename
    if not src.exists():
        matches = [f for f in Path(attachments_src).iterdir() if f.name == filename]
        if not matches:
            # File not exported — record stub so message is marked as having an attachment
            return {"filename": filename, "local_path": None, "mimetype": mime, "caption": ""}
        src = matches[0]

    dest = Path(dest_dir) / f"{uuid.uuid4().hex[:8]}_{src.name}"
    shutil.copy2(str(src), str(dest))
    return {"filename": src.name, "local_path": str(dest), "mimetype": mime, "caption": ""}


# ── Core processing ────────────────────────────────────────────────────────────

def _to_float(v):
    if v is None:
        return None
    try:
        return float(str(v).replace(",", ""))
    except (ValueError, TypeError):
        return None


def _build_enriched_att_dicts(raw_atts: list[dict], att_cache: dict[str, dict]) -> list[dict]:
    """Build the enriched attachment dicts (with OCR summaries) used by the classifier."""
    ocr_types = {"image/jpeg", "image/png", "image/webp", "image/gif", "application/pdf"}
    result = []
    for att in raw_atts:
        entry: dict = {"filename": att["filename"], "mimetype": att["mimetype"]}
        cached = att_cache.get(att["filename"])
        if cached and att["mimetype"] in ocr_types:
            desc_parts = []
            if cached.get("doc_type"):       desc_parts.append(cached["doc_type"])
            if cached.get("invoice_number"): desc_parts.append(f"Invoice #{cached['invoice_number']}")
            if cached.get("sh_id"):          desc_parts.append(f"SH {cached['sh_id']}")
            if cached.get("ewb_number"):     desc_parts.append(f"EWB #{cached['ewb_number']}")
            if cached.get("vehicle_number"): desc_parts.append(f"Vehicle {cached['vehicle_number']}")
            if cached.get("material"):       desc_parts.append(cached["material"])
            if cached.get("quantity_kg"):    desc_parts.append(f"{cached['quantity_kg']}kg")
            if cached.get("rate_per_kg"):    desc_parts.append(f"₹{cached['rate_per_kg']}/kg")
            if cached.get("raw_text"):       desc_parts.append(f'"{cached["raw_text"]}"')
            if desc_parts:
                entry["ocr_summary"] = ", ".join(desc_parts)
        result.append(entry)
    return result


async def _save_classified(
    msg: MessageIn,
    seller_id: str,
    classification: dict,
    att_cache: dict[str, dict] | None = None,
) -> ProcessedMessage:
    """Build ProcessedMessage from a pre-computed classification dict and save it."""
    att_cache = att_cache or {}
    processed_attachments: list[ProcessedAttachment] = []
    for att in msg.attachments:
        cached_ext = att_cache.get(att.filename)
        extraction = None
        if cached_ext:
            extraction = DocumentExtraction(**{
                k: cached_ext.get(k) for k in DocumentExtraction.model_fields
            })
        s3_key = s3_url = mp_url = None
        if att.local_path:
            result = _upload_to_s3(att.local_path, msg.message_id, att.filename, att.mimetype)
            if result:
                s3_key, s3_url, mp_url = result
        processed_attachments.append(ProcessedAttachment(
            filename=att.filename, local_path=att.local_path,
            mimetype=att.mimetype, caption=att.caption, extraction=extraction,
            s3_key=s3_key, s3_url=s3_url, marketplace_file_url=mp_url,
        ))

    updated_at = msg.updated_at or datetime.now(timezone.utc).strftime("%Y-%m-%d")
    processed = ProcessedMessage(
        message_id=msg.message_id,
        timestamp=msg.timestamp,
        updated_at=updated_at,
        group_id=msg.group_id,
        sender=msg.sender,
        sender_phone=msg.sender_phone,
        text=msg.text,
        message_type=msg.message_type,
        category=classification.get("category", "OTHER"),
        sub_category=classification.get("sub_category"),
        extracted_data=classification.get("extracted_data", {}),
        attachments=processed_attachments,
    )
    await save_message(processed, seller_id)
    return processed


async def _classify_and_save(
    msg: MessageIn,
    seller_id: str,
    context: str = "",
    msg_cache: dict[str, dict] | None = None,
    att_cache: dict[str, dict] | None = None,
    entity_type_slug: str | None = None,
    sync_marketplace: bool = False,
) -> ProcessedMessage:
    """OCR first → classify with enriched context → save.

    sync_marketplace: write the docs to the marketplace table. Only the live
    ingest path sets it; chat-dump replays mint new message IDs (and so new S3
    URLs) on every run and would create duplicate rows there."""
    ocr_types = {"image/jpeg", "image/png", "image/webp", "image/gif", "application/pdf"}

    # ── Step 1: OCR first (with cache) ────────────────────────────────────────
    processed_attachments: list[ProcessedAttachment] = []
    enriched_att_dicts: list[dict] = []

    # Copy to the marketplace's bucket only documents that go to their table.
    marketplace_copy = False
    if sync_marketplace and msg.attachments and cfg.MARKETPLACE_S3_BUCKET:
        from marketplace_doc_sync import _SYNC_ENTITY_SLUGS
        marketplace_copy = ((await get_seller_by_id(seller_id)) or {}).get("entity_type_slug") in _SYNC_ENTITY_SLUGS

    for att in msg.attachments:
        extraction = None
        cached_ext = (att_cache or {}).get(att.filename)
        if cached_ext:
            extraction = DocumentExtraction(**{
                k: cached_ext.get(k) for k in DocumentExtraction.model_fields
            })
        elif att.local_path and att.mimetype in ocr_types:
            # Look up owner + entity so the extractor can resolve a user prompt.
            _oc = msg.owner_user_id
            _et = None
            try:
                _sr = await get_seller_by_id(seller_id)
                if _sr:
                    if not _oc:
                        _oc = _sr.get("owner_user_id")
                    _et = _sr.get("entity_type_id")
            except Exception:
                pass
            raw = await extract_document(
                str(_resolve_local_path(att.local_path)), att.mimetype,
                owner_user_id=_oc, seller_id=seller_id, entity_type_id=_et,
            )
            if not isinstance(raw, dict):
                raw = {}
            fields = raw.get("fields", {})
            extraction = DocumentExtraction(
                doc_type=raw.get("document_type"),
                invoice_number=fields.get("invoice_number"),
                ewb_number=fields.get("eway_bill_number"),
                vehicle_number=fields.get("vehicle_number"),
                material=fields.get("material_name"),
                quantity_kg=_to_float(fields.get("quantity_kg") or fields.get("net_weight_kg") or fields.get("gross_weight_kg")),
                rate_per_kg=_to_float(fields.get("rate_per_kg_inr") or fields.get("rate_per_kg")),
                total_amount=_to_float(fields.get("total_amount_inr") or fields.get("amount_inr")),
                sh_id=fields.get("sh_id"),
                date=fields.get("document_date") or fields.get("date"),
                raw_text=raw.get("summary"),
                ocr_content=raw.get("ocr_content"),
                ocr_fields=fields or None,
            )
        s3_key = s3_url = mp_url = None
        if att.local_path:
            result = _upload_to_s3(att.local_path, msg.message_id, att.filename, att.mimetype, marketplace_copy)
            if result:
                s3_key, s3_url, mp_url = result
        processed_attachments.append(ProcessedAttachment(
            filename=att.filename, local_path=att.local_path,
            mimetype=att.mimetype, caption=att.caption, extraction=extraction,
            s3_key=s3_key, s3_url=s3_url, marketplace_file_url=mp_url,
        ))

        # Build enriched attachment dict for classifier (OCR results inline)
        att_entry: dict = {"filename": att.filename, "mimetype": att.mimetype}
        if extraction:
            desc_parts = []
            if extraction.doc_type:       desc_parts.append(extraction.doc_type)
            if extraction.invoice_number: desc_parts.append(f"Invoice #{extraction.invoice_number}")
            if extraction.sh_id:          desc_parts.append(f"SH {extraction.sh_id}")
            if extraction.ewb_number:     desc_parts.append(f"EWB #{extraction.ewb_number}")
            if extraction.vehicle_number: desc_parts.append(f"Vehicle {extraction.vehicle_number}")
            if extraction.material:       desc_parts.append(extraction.material)
            if extraction.quantity_kg:    desc_parts.append(f"{extraction.quantity_kg}kg")
            if extraction.rate_per_kg:    desc_parts.append(f"₹{extraction.rate_per_kg}/kg")
            if extraction.raw_text:       desc_parts.append(f'"{extraction.raw_text}"')
            if desc_parts:
                att_entry["ocr_summary"] = ", ".join(desc_parts)
        enriched_att_dicts.append(att_entry)

    # ── Step 2: Classify (with cache) ─────────────────────────────────────────
    cache_key = msg.text.strip()
    has_ocr_result = any(pa.extraction and pa.extraction.doc_type for pa in processed_attachments)
    if msg_cache and cache_key and cache_key in msg_cache and not has_ocr_result:
        classification = msg_cache[cache_key]
    else:
        # Resolve entity_type_id + owner so the per-user prompt resolver can walk group→entity→default.
        # msg.owner_user_id is set only by live Baileys ingest; for replay we look it up on the seller.
        _entity_type_id: int | None = None
        _owner_user_id: str | None = msg.owner_user_id
        try:
            _s = await get_seller_by_id(seller_id)
            if _s:
                _entity_type_id = _s.get("entity_type_id")
                if not _owner_user_id:
                    _owner_user_id = _s.get("owner_user_id")
        except Exception:
            pass
        # Only treat as "non-admin" if the resolved owner isn't the legacy admin id.
        _resolver_user = _owner_user_id if _owner_user_id and _owner_user_id != "00000000-0000-0000-0000-000000000001" else None
        classification = await classify_message(
            msg.text, enriched_att_dicts,
            context=context,
            entity_type_slug=entity_type_slug,
            owner_user_id=_resolver_user,
            seller_id=seller_id,
            entity_type_id=_entity_type_id,
        )

    updated_at = msg.updated_at or datetime.now(timezone.utc).strftime("%Y-%m-%d")
    processed = ProcessedMessage(
        message_id=msg.message_id,
        timestamp=msg.timestamp,
        updated_at=updated_at,
        group_id=msg.group_id,
        sender=msg.sender,
        sender_phone=msg.sender_phone,
        text=msg.text,
        message_type=msg.message_type,
        category=classification.get("category", "OTHER"),
        sub_category=classification.get("sub_category"),
        extracted_data=classification.get("extracted_data", {}),
        attachments=processed_attachments,
    )
    await save_message(processed, seller_id, sync_marketplace=sync_marketplace)
    return processed


async def _apply_and_save_summary(seller_id: str, group_id: str, date: str, llm_result: dict, source: str = "whatsapp") -> dict:
    """Apply actions from llm_result and save summary to DB. Does NOT call the LLM."""
    stats     = await get_stats_for_date(group_id, date, seller_id)
    open_acts = await get_open_actions(seller_id)

    # Apply resolutions (only valid open IDs)
    open_ids = {a["id"] for a in open_acts}
    for res in llm_result.get("resolved_action_ids", []):
        if isinstance(res, dict):
            res_id = str(res.get("id"))
            if res_id in open_ids:
                await resolve_action(
                    res_id,
                    date,
                    res.get("resolved_reason") or "Resolved by daily update",
                    "llm",
                )

    # Apply updates (only valid open IDs that weren't just resolved)
    for upd in llm_result.get("updated_actions", []):
        if isinstance(upd, dict):
            upd_id = str(upd.get("id"))
            if upd_id in open_ids:
                await update_action(
                    upd_id,
                    upd.get("description", ""),
                    upd.get("material"),
                    upd.get("reference"),
                    date,
                )

    # Create new actions — skip duplicates of already-open actions for this source
    _created_fps: set[tuple] = set()
    open_acts_after = await get_open_actions(seller_id, source=source)
    _open_fps = {_action_fingerprint(a["type"], a.get("description", ""), a.get("reference")) for a in open_acts_after}
    for a in llm_result.get("new_actions", []):
        if isinstance(a, dict) and a.get("type") and a.get("description"):
            _fp = _action_fingerprint(a["type"], a["description"], a.get("reference"))
            if _fp in _open_fps or _fp in _created_fps:
                continue
            _created_fps.add(_fp)
            await create_action(
                seller_id, a["type"], a["description"], date,
                a.get("material"), a.get("reference"),
                action_id=a.get("id"),
                source=source,
            )

    all_actions = await get_actions_as_of_date(seller_id, date)

    # ── Sanitise summary_bullets: dedup by id + normalised text ────────────
    # No hard cap here — UI wants to show every real bullet the day produced.
    # LLM prompt is capped separately (last MAX_SUMMARY_BULLETS shown as
    # "TODAY'S SUMMARY SO FAR") so context stays lean.
    raw_bullets = llm_result.get("summary_bullets", []) or []
    seen_ids: set[str] = set()
    seen_text: set[str] = set()
    deduped_bullets: list[dict] = []
    for b in raw_bullets:
        if not isinstance(b, dict):
            continue
        bid = str(b.get("id") or "")
        norm = (b.get("text") or "").strip().lower()
        if bid and bid in seen_ids:
            continue
        if not bid and norm and norm in seen_text:
            continue
        if bid: seen_ids.add(bid)
        if norm: seen_text.add(norm)
        deduped_bullets.append(b)

    summary = Summary(
        generated_at=llm_result["generated_at"],
        window=date,
        seller_id=seller_id,
        summary_bullets=deduped_bullets,
        pending_actions=all_actions,
        stats=stats,
        new_actions=llm_result.get("new_actions", []),
        resolved_action_ids=llm_result.get("resolved_action_ids", []),
        updated_actions=llm_result.get("updated_actions", []),
    )
    await save_summary(summary)
    return summary.model_dump()


# ── Configurable batch settings ──────────────────────────────────────────────
SUMMARY_TAIL_MSGS    = 3   # last N summarised messages sent as RECENT CONTEXT
SUMMARY_ACTIONS_DAYS = 10  # only include open actions updated within N days
SUMMARY_HISTORY_DAYS = 1   # only previous day for now (semantic retrieval later)


async def summarize_batch(
    seller_id: str,
    group_id: str,
    date: str,
    batch_msgs: list[dict],
    tail_msgs: list[dict] | None = None,
    sender_roles: dict[str, str] | None = None,
) -> dict | None:
    """Unified summary step used by both live and replay paths.

    Live path passes batch_msgs = [just_arrived_msg] and tail_msgs = last 3
    already-summarised msgs. Replay iterates and passes a slice of size N +
    the 3 msgs immediately before that slice.

    Returns the LLM result dict (already applied and saved), or None on error.
    """
    if not batch_msgs:
        return None
    stats            = await get_stats_for_date(group_id, date, seller_id)
    prior_summaries  = await get_recent_summaries(seller_id, date, days=SUMMARY_HISTORY_DAYS)
    current          = await get_summary_for_date(seller_id, date)
    open_acts        = await get_open_actions(seller_id, recent_days=SUMMARY_ACTIONS_DAYS)
    seller_rec       = await get_seller_by_id(seller_id)
    seller_name      = seller_rec.get("name", str(seller_id)) if seller_rec else str(seller_id)
    entity_type_slug = seller_rec.get("entity_type_slug") if seller_rec else None
    source           = "email" if (entity_type_slug or "").startswith("marketplace-shipment") else "whatsapp"

    try:
        llm_result = await generate_summary(
            seller=seller_name,
            messages=batch_msgs,
            stats=stats,
            open_actions=open_acts,
            date=date,
            previous_summary=(prior_summaries[-1] if prior_summaries else None),
            current_day_summary=current,
            sender_roles=sender_roles,
            entity_type_slug=entity_type_slug,
            tail_msgs=tail_msgs,
            prior_summaries=prior_summaries,
        )
    except Exception as e:
        print(f"[summarize_batch] seller={seller_id} date={date} LLM failed: {e}")
        return None
    return await _apply_and_save_summary(seller_id, group_id, date, llm_result, source=source)


async def _generate_and_save_summary(seller_id: str, group_id: str, date: str) -> dict | None:
    """Back-compat wrapper: full-day one-shot (batch_size = all-of-today, no tail).

    New callers should use summarize_batch directly with batch_size=1 for live
    and batch_size=N (typically 3) for replay. Kept because a few callers still
    reach for this shape."""
    messages = await get_messages_for_date(group_id, date, seller_id)
    if not messages:
        return None
    return await summarize_batch(seller_id, group_id, date,
                                 batch_msgs=messages, tail_msgs=None)


async def _run_replay(seller_id: str, target_date: str, force: bool = False, reprocess: bool = False) -> None:
    """Background task: parse one day from chat dump → classify+OCR each msg → summary."""
    state    = _replay_states.setdefault(seller_id, _default_state())
    group_id = await _group_id_for(seller_id)
    chat_path      = await _resolve_chat_path(seller_id)
    attachments_src = await _resolve_attachments_src(seller_id)

    rec = await get_seller_by_id(seller_id)
    seller_name      = rec["name"] if rec else str(seller_id)
    entity_type_slug = rec.get("entity_type_slug") if rec else None
    source           = "email" if (entity_type_slug or "").startswith("marketplace-shipment") else "whatsapp"

    dest_dir = str(SELLERS_DIR / seller_name / "attachments")
    Path(dest_dir).mkdir(parents=True, exist_ok=True)

    # Load sender roles from members.json
    sender_roles: dict[str, str] = {}
    members_path = SELLERS_DIR / seller_name / "members.json"
    if members_path.exists():
        try:
            for m in json.loads(members_path.read_text()):
                sender_roles[m["name"]] = m["role"]
        except Exception:
            pass

    job_id = await create_job(seller_id, "replay")
    state["_job_id"] = job_id

    try:
        state.update({"running": True, "date": target_date, "progress": 0, "total": 0, "error": None, "skipped": False, "rolling_summary": None})

        if not force and not reprocess and await is_day_processed(target_date, group_id, seller_id):
            state.update({"running": False, "skipped": True})
            return

        # ── Build caches from existing data before wiping ─────────────────────
        msg_cache: dict[str, dict] = {}
        att_cache: dict[str, dict] = {}

        if reprocess:
            existing = await get_messages_for_date(group_id, target_date, seller_id)
            for row in existing:
                text_key = (row.get("text") or "").strip()
                if text_key:
                    msg_cache[text_key] = {
                        "category": row.get("category", "OTHER"),
                        "sub_category": row.get("sub_category"),
                        "extracted_data": json.loads(row.get("extracted_data") or "{}") if isinstance(row.get("extracted_data"), str) else row.get("extracted_data", {}),
                    }
                atts = row.get("attachments", [])
                if isinstance(atts, str):
                    atts = json.loads(atts or "[]")
                for att in atts:
                    if isinstance(att, dict) and att.get("filename") and att.get("extraction"):
                        att_cache[att["filename"]] = att["extraction"]

        if not chat_path:
            # No chat dump — messages already in DB (upload/live/email sellers).
            # Rolling batches via unified summarize_batch(...).
            existing_msgs = await get_messages_for_date(group_id, target_date, seller_id)
            if existing_msgs:
                state["total"] = len(existing_msgs)
                BATCH_SIZE = 3
                for batch_start in range(0, len(existing_msgs), BATCH_SIZE):
                    batch_end = min(batch_start + BATCH_SIZE, len(existing_msgs))
                    new_msgs = existing_msgs[batch_start:batch_end]
                    tail = existing_msgs[max(0, batch_start - SUMMARY_TAIL_MSGS):batch_start]
                    rolling_result = await summarize_batch(
                        seller_id, group_id, target_date,
                        batch_msgs=new_msgs, tail_msgs=tail,
                        sender_roles=sender_roles,
                    )
                    state["progress"] = batch_end
                    state["rolling_summary"] = rolling_result
            else:
                await _generate_and_save_summary(seller_id, group_id, target_date)
            await mark_day_processed(target_date, group_id, len(existing_msgs), seller_id)
            state.update({"running": False, "skipped": False})
            await update_job(job_id, status="completed",
                             completed_at=datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"))
            return

        # Chat dump seller: check if messages are already classified in DB for this date
        existing_msgs = await get_messages_for_date(group_id, target_date, seller_id)
        if existing_msgs:
            # Already processed — skip parse/classify/OCR, unified rolling batch.
            state["total"] = len(existing_msgs)
            BATCH_SIZE = 3
            for batch_start in range(0, len(existing_msgs), BATCH_SIZE):
                batch_end = min(batch_start + BATCH_SIZE, len(existing_msgs))
                new_msgs = existing_msgs[batch_start:batch_end]
                tail = existing_msgs[max(0, batch_start - SUMMARY_TAIL_MSGS):batch_start]
                rolling_result = await summarize_batch(
                    seller_id, group_id, target_date,
                    batch_msgs=new_msgs, tail_msgs=tail,
                    sender_roles=sender_roles,
                )
                state["progress"] = batch_end
                state["rolling_summary"] = rolling_result
            await mark_day_processed(target_date, group_id, len(existing_msgs), seller_id)
            state.update({"running": False, "skipped": False})
            await update_job(job_id, status="completed",
                             completed_at=datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"))
            return

        # No existing messages — parse from chat dump and classify
        # Wipe partial data for this date so we start clean
        await unmark_day_processed(target_date, group_id, seller_id)

        messages = _parse_day_messages(chat_path, target_date)

        # Resolve attachments referenced in message text (both formats)
        for msg in messages:
            filenames, cleaned = _extract_attachments_from_text(msg["text"])
            for fn in filenames:
                msg["attachments"].append(_resolve_attachment(fn, attachments_src, dest_dir))
            msg["text"] = cleaned

        state["total"] = len(messages)

        # Fetch context once before the loop
        previous_summary = await get_previous_summary(seller_id, target_date)
        rolling_result: dict | None = None
        last_summary_msg_count = 0
        processed_count = 0

        # Process 3 messages at a time: classify+OCR the batch, then roll summary
        BATCH_SIZE = 3
        for batch_start in range(0, len(messages), BATCH_SIZE):
            batch = messages[batch_start:batch_start + BATCH_SIZE]

            for m in batch:
                msg_in = MessageIn(
                    message_id=uuid.uuid4().hex,
                    timestamp=m["timestamp"],
                    updated_at=m["updated_at"],
                    group_id=group_id,
                    seller_id=seller_id,
                    sender=m["sender"],
                    sender_phone="",
                    text=m["text"],
                    message_type="conversation" if not m["attachments"] else "image",
                    attachments=[AttachmentIn(**a) for a in m["attachments"]],
                )
                await _classify_and_save(msg_in, seller_id, msg_cache=msg_cache, att_cache=att_cache, entity_type_slug=entity_type_slug)
                processed_count += 1
                state["progress"] = processed_count

            # After each batch: run unified summarize_batch on the delta
            try:
                all_msgs = await get_messages_for_date(group_id, target_date, seller_id)
                new_msgs = all_msgs[last_summary_msg_count:]
                tail = all_msgs[max(0, last_summary_msg_count - SUMMARY_TAIL_MSGS):last_summary_msg_count]
                rolling_result = await summarize_batch(
                    seller_id, group_id, target_date,
                    batch_msgs=new_msgs, tail_msgs=tail,
                    sender_roles=sender_roles,
                )
                last_summary_msg_count = len(all_msgs)
                state["rolling_summary"] = rolling_result
            except Exception as sum_err:
                print(f"[replay:{seller_id}:{target_date}] summary error after batch ending at msg {processed_count}: {sum_err}")

        # End of day: no separate re-apply needed — summarize_batch already
        # saves after every batch. Only fall back to full-day if nothing ran.
        if not rolling_result:
            print(f"[replay:{seller_id}:{target_date}] rolling_result is None, falling back to full-day summary")
            await _generate_and_save_summary(seller_id, group_id, target_date)
        await mark_day_processed(target_date, group_id, len(messages), seller_id)
        state.update({"running": False, "skipped": False})
        await update_job(job_id, status="completed",
                         completed_at=datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"))

    except Exception as e:
        tb = traceback.format_exc()
        state.update({"running": False, "error": str(e)[:300]})
        await update_job(job_id, status="error", error=str(e)[:300],
                         completed_at=datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"))
        print(f"[replay:{seller_id}:{target_date}] {e}\n{tb}")
        log_path = SELLERS_DIR / seller_name / "replay_error.log"
        try:
            log_path.write_text(f"Error: {e}\n\n{tb}")
        except Exception:
            pass


# ── Full categorization (bulk run) ─────────────────────────────────────────────

def _default_full_run_state() -> dict:
    return {
        "status": "idle",        # idle | running | completed | error
        "phase": "",             # parsing | ocr | classifying
        "total_messages": 0,
        "total_batches": 0,
        "completed_batches": 0,
        "classified_messages": 0,
        "ocr_total": 0,
        "ocr_done": 0,
        "error": None,
        "current_batch_preview": [],
    }


_FULL_RUN_BATCH_SIZE = cfg.MESSAGE_BATCH_SIZE


async def _run_full_categorization(seller_id: str, resume: bool = False) -> None:
    """Background task: parse entire chat dump → parallel OCR → classify all → save."""
    state = _full_run_states.setdefault(seller_id, _default_full_run_state())
    state.update({
        "status": "running", "phase": "parsing",
        "total_messages": 0, "total_batches": 0,
        "completed_batches": 0, "classified_messages": 0, 
        "ocr_total": 0, "ocr_done": 0,
        "error": None, "current_batch_preview": [],
    })
    job_id = await create_job(seller_id, "full")
    state["_job_id"] = job_id

    try:
        # On fresh run, clear all existing data for this seller
        if not resume:
            await clear_all_data(seller_id)
            print(f"[full-run:{seller_id}] cleared old data")

        await ensure_seller(seller_id)
        group_id = await _group_id_for(seller_id)
        chat_path = await _resolve_chat_path(seller_id)
        attachments_src = await _resolve_attachments_src(seller_id)
        rec = await get_seller_by_id(seller_id)
        seller_name      = rec["name"] if rec else str(seller_id)
        entity_type_slug = rec.get("entity_type_slug") if rec else None
        dest_dir = str(SELLERS_DIR / seller_name / "attachments")
        Path(dest_dir).mkdir(parents=True, exist_ok=True)

        if not chat_path:
            raise FileNotFoundError(f"No _chat.txt found for seller '{seller_name}'")

        # ── Phase 1: Parse all messages ───────────────────────────────────
        state["phase"] = "parsing"
        print(f"[full-run:{seller_id}] parsing chat dump…")
        messages = _parse_all_messages(chat_path)

        # Resolve attachment references
        for msg in messages:
            filenames, cleaned = _extract_attachments_from_text(msg["text"])
            for fn in filenames:
                msg["attachments"].append(_resolve_attachment(fn, attachments_src, dest_dir))
            msg["text"] = cleaned

        # Build resume cache
        processed_keys: set[tuple] = set()
        att_cache: dict[str, dict] = {}
        if resume:
            existing = await get_recent_messages_all(limit=100000, seller_id=seller_id)
            for row in existing:
                processed_keys.add((row.get("timestamp", ""), row.get("sender", "")))
                atts = row.get("attachments", [])
                if isinstance(atts, str):
                    atts = json.loads(atts or "[]")
                for att in atts:
                    if isinstance(att, dict) and att.get("filename") and att.get("extraction"):
                        att_cache[att["filename"]] = att["extraction"]

            # Also pull already-extracted filenames from MySQL
            try:
                mysql_att_cache = await get_extracted_filenames(seller_id)
                before = len(att_cache)
                att_cache.update({k: v for k, v in mysql_att_cache.items() if k not in att_cache})
                print(f"[full-run:{seller_id}] resume: att_cache {before} + {len(att_cache)-before} from MySQL = {len(att_cache)} total")
            except Exception as e:
                print(f"[full-run:{seller_id}] resume: att_cache load failed: {e}")

        # Filter out already-processed messages when resuming
        if resume and processed_keys:
            original_count = len(messages)
            messages = [
                m for m in messages
                if (m["timestamp"], m["sender"]) not in processed_keys
            ]
            print(f"[full-run:{seller_id}] resume: skipping {original_count - len(messages)} already-processed messages")

        total = len(messages)
        batches = (total + _FULL_RUN_BATCH_SIZE - 1) // _FULL_RUN_BATCH_SIZE if total else 0
        state.update({"total_messages": total, "total_batches": batches})
        print(f"[full-run:{seller_id}] {total} messages, {batches} batches")

        # ── Phase 2: Parallel OCR for all attachments ─────────────────────
        ocr_types = {"image/jpeg", "image/png", "image/webp", "image/gif", "application/pdf"}
        ocr_items = []
        for msg in messages:
            for att in msg["attachments"]:
                fn = att["filename"]
                if att["local_path"] and att["mimetype"] in ocr_types and fn not in att_cache:
                    ocr_items.append(att)

        if ocr_items:
            state.update({"phase": "ocr", "ocr_total": len(ocr_items), "ocr_done": 0})
            print(f"[full-run:{seller_id}] running OCR on {len(ocr_items)} attachments in parallel…")
            ocr_results = await extract_documents_batch(
                ocr_items, concurrency=cfg.OCR_CONCURRENCY,
                on_progress=lambda done: state.update({"ocr_done": done}),
            )
            att_cache.update(ocr_results)
            print(f"[full-run:{seller_id}] OCR complete")

        # ── Phase 3: Classify all messages in parallel, save serially ────────
        state["phase"] = "classifying"
        classified = 0
        for batch_idx in range(batches):
            start = batch_idx * _FULL_RUN_BATCH_SIZE
            end = min(start + _FULL_RUN_BATCH_SIZE, total)
            batch = messages[start:end]

            # Preview for UI
            state["current_batch_preview"] = [
                {
                    "id": start + j + 1,
                    "sender": m["sender"],
                    "text": (m["text"] or "")[:120],
                    "attachments": len(m["attachments"]),
                }
                for j, m in enumerate(batch[:8])
            ]

            # Build classify inputs
            classify_inputs = [
                {
                    "text": m["text"],
                    "attachments": _build_enriched_att_dicts(m["attachments"], att_cache),
                    "context": "",
                    "entity_type_slug": entity_type_slug,
                }
                for m in batch
            ]

            # Parallel classify
            classifications = await classify_messages_batch(
                classify_inputs, concurrency=cfg.CLASSIFY_CONCURRENCY
            )

            # Save
            for m, classification in zip(batch, classifications):
                msg_in = MessageIn(
                    message_id=uuid.uuid4().hex,
                    timestamp=m["timestamp"],
                    updated_at=m["updated_at"],
                    group_id=group_id,
                    seller_id=seller_id,
                    sender=m["sender"],
                    sender_phone="",
                    text=m["text"],
                    message_type="conversation" if not m["attachments"] else "image",
                    attachments=[AttachmentIn(**a) for a in m["attachments"]],
                )
                await _save_classified(msg_in, seller_id, classification, att_cache=att_cache)
                classified += 1
                state["classified_messages"] = classified

            state["completed_batches"] = batch_idx + 1

        state.update({"status": "completed", "current_batch_preview": []})
        await update_job(job_id, status="completed",
                         classified_messages=classified,
                         completed_at=datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"))
        print(f"[full-run:{seller_id}] done — {classified} messages classified")

    except Exception as e:
        tb = traceback.format_exc()
        state.update({"status": "error", "error": str(e)[:300], "current_batch_preview": []})
        await update_job(job_id, status="error", error=str(e)[:300],
                         completed_at=datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"))
        print(f"[full-run:{seller_id}] {e}\n{tb}")


# ── App setup ──────────────────────────────────────────────────────────────────

async def _seed_default_auth_user() -> None:
    """Create the default admin user if auth_users is empty."""
    if await count_auth_users() > 0:
        return
    import bcrypt as _bcrypt
    password = os.environ.get("AUTH_PASSWORD", "changeme123")
    username = os.environ.get("AUTH_USERNAME", "admin")
    hashed = _bcrypt.hashpw(password.encode(), _bcrypt.gensalt()).decode()
    uid = await create_auth_user(username, hashed, "admin")
    print(f"[auth] seeded default user '{username}' id={uid}")


app = FastAPI(title="WhatsApp Agent")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"], allow_methods=["*"], allow_headers=["*"],
)

_email_start_bg = None
try:
    import sys as _sys
    _email_agent_dir = str(_HERE / "email_agent")
    if _email_agent_dir not in _sys.path:
        _sys.path.insert(0, _email_agent_dir)
    from email_ingest import register_email_routes, start_background_tasks as _email_start_bg
    register_email_routes(app, _apply_and_save_summary)
    print("[email] fetch-emails routes registered")
except Exception as _e:
    print(f"[email] email routes not registered: {_e}")


_MEDIA_RETENTION_SECONDS = 5 * 24 * 3600


def _purge_old_media() -> int:
    """Delete media_store files older than 5 days (documents are kept in S3)."""
    cutoff = datetime.now().timestamp() - _MEDIA_RETENTION_SECONDS
    removed = 0
    for p in MEDIA_STORE_DIR.iterdir() if MEDIA_STORE_DIR.is_dir() else []:
        try:
            if p.is_file() and p.stat().st_mtime < cutoff:
                p.unlink()
                removed += 1
        except OSError:
            pass
    return removed


async def _media_cleanup_loop() -> None:
    """At startup, then every 6 hours."""
    while True:
        try:
            removed = await asyncio.to_thread(_purge_old_media)
            print(f"[media-cleanup] removed {removed} files older than 5 days")
        except Exception as e:
            print(f"[media-cleanup] failed: {e}")
        await asyncio.sleep(6 * 3600)


@asynccontextmanager
async def lifespan(app: FastAPI):
    await init_mysql_pool()
    media_cleanup = asyncio.create_task(_media_cleanup_loop())
    try:
        await seed_sellers_and_users(str(SELLERS_DIR))
    except Exception as e:
        print(f"[mysql] startup seed failed: {e}")
    try:
        await _seed_default_auth_user()
    except Exception as e:
        print(f"[auth] default user seed failed: {e}")
    if _email_start_bg:
        _email_start_bg(_apply_and_save_summary, generate_summary_for_shipment,
                        _generate_and_save_summary, summarize_batch)
    yield
    media_cleanup.cancel()
    await close_mysql_pool()

app.router.lifespan_context = lifespan


async def _push_audit_event(
    msg: MessageIn, processed: ProcessedMessage, seller_id: str
) -> None:
    """Fire-and-forget POST to compliance audit API."""
    if not AUDIT_API_URL:
        return

    pool = await get_pool()

    # Resolve actor & client name
    actor_id = None
    actor_role = "other"
    client_name = ""
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """SELECT u.id, gm.role
                   FROM users u
                   JOIN group_members gm ON gm.user_id = u.id
                   WHERE u.display_name = %s AND gm.seller_id = %s
                   LIMIT 1""",
                (msg.sender, seller_id),
            )
            row = await cur.fetchone()
            if row:
                actor_id, actor_role = row[0], row[1]

            await cur.execute(
                "SELECT name, entity_type_id FROM channels WHERE id = %s LIMIT 1",
                (seller_id,),
            )
            row = await cur.fetchone()
            if row:
                client_name = row[0]
                if row[1] != 1:
                    return
            else:
                return

    try:
        event_time = datetime.fromisoformat(
            msg.timestamp.replace("Z", "+00:00")
        ).strftime("%Y-%m-%dT%H:%M:%S")
    except Exception:
        event_time = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S")

    # Build metadata JSON
    meta = {"Message": msg.text}
    if processed.extracted_data:
        meta.update(processed.extracted_data)

    # Build documents array from attachments with S3 URLs
    documents = []
    for att in processed.attachments:
        if att.s3_url:
            documents.append({
                "url": att.s3_url,
                "fileName": att.filename,
                "fieldName": att.extraction.doc_type if att.extraction and att.extraction.doc_type else "photo",
                "contentType": att.mimetype,
            })

    event_type = msg.message_type.upper()
    if event_type == "CONVERSATION":
        pass
    elif event_type in ("IMAGE", "DOCUMENT"):
        pass
    else:
        event_type = "CONVERSATION"

    payload = [
        {
            "eventTime": event_time,
            "clientType": "SELLER",
            "clientId": str(seller_id),
            "clientName": client_name,
            "entityType": "WHATSAPP_MESSAGE",
            "entityId": msg.message_id,
            "entityLabel": processed.category,
            "businessLine": "Marketplace",
            "eventSource": "WhatsApp",
            "eventType": event_type,
            "eventLabel": "WhatsApp Conversation",
            "actorId": str(actor_id) if actor_id else None,
            "actorName": msg.sender,
            "actorRole": actor_role,
            "actorEmail": None,
            "metadata": json.dumps(meta),
            "modifiedData": None,
            "documents": json.dumps(documents) if documents else None,
            "createdAt": event_time,
            "updatedAt": datetime.now(timezone.utc).strftime(
                "%Y-%m-%dT%H:%M:%S.%f"
            ),
        }
    ]

    try:
        async with httpx.AsyncClient() as client:
            resp = await client.post(
                AUDIT_API_URL,
                json=payload,
                headers={"Content-Type": "application/json"},
                timeout=10,
            )
            if resp.status_code >= 400:
                print(f"[audit:{seller_id}] HTTP {resp.status_code}: {resp.text[:200]}")
    except Exception as e:
        print(f"[audit:{seller_id}] {e}")


async def _notify_slack(seller_id: str, bullets: list[dict]) -> None:
    if not SLACK_WEBHOOK:
        return
    key_types = {"document_received", "listing_created", "deal_finalized", "payment_claim"}
    key_bullets = [b for b in bullets if b.get("type") in key_types]
    if not key_bullets:
        return
    text = f"*Agent — {seller_id}*\n" + "\n".join(f"• {b['text']}" for b in key_bullets)
    try:
        async with httpx.AsyncClient() as client:
            await client.post(SLACK_WEBHOOK, json={"text": text}, timeout=5)
    except Exception:
        pass


# ── Live ingest (Baileys + replay.py) ─────────────────────────────────────────

@app.post("/ingest", response_model=IngestResponse)
async def ingest(msg: MessageIn) -> IngestResponse:
    try:
        return await _ingest(msg)
    finally:
        _delete_leftover_media(msg.attachments)


async def _ingest(msg: MessageIn) -> IngestResponse:
    """
    Receive a message from:
      - Baileys admin singleton (live): no updated_at, no seller field → resolve via group_id (global)
      - Baileys per-user session: owner_user_id set → resolve via (group_id, owner_user_id),
        auto-create the seller if this is a new chat for that user
      - replay.py (simulate): seller field set, updated_at = original message date
    """
    seller_id: str | None = msg.seller_id
    if not seller_id:
        # Owner-scoped lookup for non-admin per-user sessions; global lookup for admin/legacy.
        rec = await get_seller_by_chat_id(msg.group_id, owner_user_id=msg.owner_user_id)
        if rec:
            seller_id = rec["id"]
        elif msg.owner_user_id:
            # First message this user has ever received from this WhatsApp group — mint a seller.
            new_id = await create_live_seller_for_owner(msg.group_id, msg.owner_user_id, name=msg.sender or msg.group_id)
            seller_id = new_id
        if not seller_id:
            return IngestResponse(message_id=msg.message_id, status="error", category="OTHER", summary_updated=False)

    await ensure_seller(seller_id)
    processed = await _classify_and_save(msg, seller_id, sync_marketplace=True)

    # Push to compliance audit API (fire-and-forget)
    asyncio.create_task(_push_audit_event(msg, processed, seller_id))

    # Live messages → delta summary: batch = [this new msg], tail = last 3
    summary_updated = False
    if not msg.updated_at:
        try:
            today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
            all_today = await get_messages_for_date(msg.group_id, today, seller_id)
            new_idx = next(
                (i for i, m in enumerate(all_today) if m.get("message_id") == msg.message_id),
                len(all_today) - 1,
            )
            batch = [all_today[new_idx]] if 0 <= new_idx < len(all_today) else []
            tail  = all_today[max(0, new_idx - SUMMARY_TAIL_MSGS):new_idx]
            if batch:
                summary_data = await summarize_batch(
                    seller_id, msg.group_id, today,
                    batch_msgs=batch, tail_msgs=tail,
                )
                summary_updated = summary_data is not None
                if summary_data:
                    asyncio.create_task(_notify_slack(seller_id, summary_data.get("summary_bullets", [])))
        except Exception as e:
            print(f"[summarizer:{seller_id}] {e}")

    return IngestResponse(
        message_id=msg.message_id,
        status="processed",
        category=processed.category,
        summary_updated=summary_updated,
    )


# ── Replay endpoints ───────────────────────────────────────────────────────────

@app.get("/api/replay/days")
async def get_replay_days(
    seller_id: str = Query(..., alias="seller"),
    shipment_id: str = Query(default=None),
) -> dict:
    """All dates with messages from DB, with processed flag.
    If shipment_id is given, only returns dates that have messages referencing that shipment.
    """
    await ensure_seller(seller_id)
    group_id  = await _group_id_for(seller_id)
    dates     = await get_distinct_dates_for_seller(seller_id, shipment_id=shipment_id)
    processed = {r["date"] for r in await get_processed_days(group_id, seller_id)}
    return {
        "days": [{"date": d, "processed": d in processed} for d in dates]
    }


@app.post("/api/replay/day")
async def replay_day(body: dict) -> dict:
    """Start processing one day. Runs in background."""
    raw_seller = body.get("seller")
    if not raw_seller:
        raise HTTPException(status_code=400, detail="seller required")
    seller_id = str(raw_seller)

    state = _replay_states.get(seller_id, _default_state())
    if state.get("running"):
        return {"error": "Replay already in progress", "state": state}

    target_date = body.get("date")
    if not target_date:
        raise HTTPException(status_code=400, detail="date required")

    reprocess = bool(body.get("reprocess", False))
    force = bool(body.get("force", False)) or reprocess
    await ensure_seller(seller_id)
    asyncio.create_task(_run_replay(seller_id, target_date, force=force, reprocess=reprocess))
    return {"status": "started", "seller": seller_id, "date": target_date}


@app.get("/api/replay/status")
async def get_replay_status(seller_id: str = Query(..., alias="seller")) -> dict:
    return _replay_states.get(seller_id, _default_state())


@app.delete("/api/replay/data")
async def clear_replay_data(seller_id: str = Query(..., alias="seller")) -> dict:
    """Delete all simulation data for a seller and reset replay state."""
    state = _replay_states.get(seller_id, _default_state())
    if state.get("running"):
        raise HTTPException(status_code=409, detail="Replay in progress — wait for it to finish first")
    group_id = await _group_id_for(seller_id)
    await clear_seller_data(group_id, seller_id)
    _replay_states[seller_id] = _default_state()
    return {"status": "cleared", "seller": seller_id}


# ── Data endpoints ─────────────────────────────────────────────────────────────

@app.get("/api/attachments/file")
async def serve_attachment(seller_id: str = Query(..., alias="seller"), filename: str = Query(...)) -> FileResponse:
    """Serve an attachment file by its stored filename (basename of local_path)."""
    safe_name = Path(filename).name  # strip any path traversal
    rec = await get_seller_by_id(seller_id)
    seller_name = rec["name"] if rec else str(seller_id)
    # Check sellers dir first (replay/chat-dump attachments), then media_store (live WA)
    path = SELLERS_DIR / seller_name / "attachments" / safe_name
    if not path.exists():
        path = MEDIA_STORE_DIR / safe_name
    if not path.exists():
        raise HTTPException(status_code=404, detail="File not found")
    mime, _ = mimetypes.guess_type(str(path))
    return FileResponse(str(path), media_type=mime or "application/octet-stream")


@app.post("/api/attachments/update-s3")
async def update_attachment_s3(req: Request) -> dict:
    """Called by Node.js backfill: sets s3_key/s3_url on wa_event_documents row."""
    body = await req.json()
    message_id: str = body.get("message_id", "")
    filename: str = body.get("filename", "")
    s3_key: str = body.get("s3_key", "")
    s3_url: str = body.get("s3_url", "")
    if not message_id or not s3_url:
        raise HTTPException(status_code=400, detail="message_id and s3_url required")
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """UPDATE wa_event_documents wed
                   JOIN wa_events we ON we.id = wed.event_id
                   SET wed.s3_key = %s, wed.s3_url = %s
                   WHERE we.entity_id = %s AND wed.filename = %s""",
                (s3_key, s3_url, message_id, filename),
            )
            updated = cur.rowcount
    return {"ok": True, "updated": updated}


@app.post("/api/attachments/backfill-s3")
async def backfill_s3_attachments() -> dict:
    """Upload to S3 all wa_event_documents rows that have local_path but no s3_key."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """SELECT wed.id, wed.filename, wed.local_path, wed.mimetype, we.entity_id
                   FROM wa_event_documents wed
                   JOIN wa_events we ON we.id = wed.event_id
                   WHERE wed.local_path IS NOT NULL AND wed.s3_key IS NULL"""
            )
            rows = await cur.fetchall()
            cols = [d[0] for d in cur.description]

    records = [dict(zip(cols, r)) for r in rows]
    ok, failed = 0, 0
    errors = []
    pool = await get_pool()
    for rec in records:
        result = _upload_to_s3(rec["local_path"], rec["entity_id"], rec["filename"], rec["mimetype"] or "application/octet-stream")
        if result:
            s3_key, s3_url, mp_url = result
            async with pool.acquire() as conn:
                async with conn.cursor() as cur:
                    await cur.execute(
                        "UPDATE wa_event_documents SET s3_key=%s, s3_url=%s, marketplace_file_url=%s WHERE id=%s",
                        (s3_key, s3_url, mp_url, rec["id"]),
                    )
            ok += 1
        else:
            failed += 1
            errors.append(rec["filename"])

    return {"ok": True, "uploaded": ok, "failed": failed, "failed_files": errors[:20]}


@app.get("/api/messages")
async def get_messages(
    seller_id: str = Query(..., alias="seller"),
    date: str = Query(default=None),
    limit: int = Query(default=200),
) -> dict:
    group_id = await _group_id_for(seller_id)

    if date:
        msgs = await get_messages_for_date(group_id, date, seller_id)
    else:
        msgs = await get_recent_messages_all(limit=limit, seller_id=seller_id)

    for m in msgs:
        if isinstance(m.get("attachments"), str):
            m["attachments"] = json.loads(m["attachments"])
        if isinstance(m.get("extracted_data"), str):
            m["extracted_data"] = json.loads(m["extracted_data"])
        for att in (m.get("attachments") or []):
            if att.get("s3_key"):
                att["s3_url"] = _presigned_url(att["s3_key"]) or att.get("s3_url")

    return {"messages": msgs[:limit], "count": len(msgs)}


@app.get("/api/summary")
async def get_summary(
    seller_id: str = Query(..., alias="seller"),
    date: str = Query(default=None),
) -> dict:
    data = await get_summary_for_date(seller_id, date) if date else await get_latest_summary(seller_id)
    if not data:
        return {}
    data["pending_actions"] = await get_actions_as_of_date(seller_id, data["window"])
    return data


@app.get("/api/shipment-summary")
async def get_shipment_summary(
    shipment_id: str = Query(...),
    date: str = Query(default=None),
) -> dict:
    data = await get_shipment_summary_for_date(shipment_id, date) if date else None
    if not data:
        return {}
    return data


@app.post("/api/summary/generate-for-shipment")
async def generate_summary_for_shipment(body: dict) -> dict:
    """Generate and save a summary scoped to a specific shipment ID.

    Body: { seller_ids: [1, 2, ...], shipment_id: "SH042502015", date: "2026-04-21", force: true }
    When force=true (Regenerate): wipes existing summary and open actions for this shipment
    before rerunning — same as WhatsApp replay/day with force=true.
    Messages from ALL seller_ids are merged and filtered to those referencing shipment_id.
    Summary is saved in the dedicated shipment_summaries table.
    """
    seller_ids: list[str] = [str(s) for s in (body.get("seller_ids") or []) if s]
    shipment_id: str | None = body.get("shipment_id") or None
    date: str = body.get("date") or datetime.now(timezone.utc).strftime("%Y-%m-%d")
    force: bool = bool(body.get("force", False))

    if not seller_ids:
        raise HTTPException(status_code=400, detail="seller_ids required")
    if not shipment_id:
        raise HTTPException(status_code=400, detail="shipment_id required")

    if force:
        # Wipe existing summary and all open actions for this shipment — same as WhatsApp force replay
        await delete_shipment_summary(shipment_id, date)
        for sid in seller_ids:
            await delete_actions_for_shipment(sid, shipment_id)

    # Collect messages from all sellers for this date
    all_messages: list[dict] = []
    for sid in seller_ids:
        group_id = await _group_id_for(sid)
        msgs = await get_messages_for_date(group_id, date, sid)
        for m in msgs:
            m["_seller_id"] = sid
        all_messages.extend(msgs)

    def _references_shipment(msg: dict, sh_id: str) -> bool:
        raw_meta = msg.get("metadata") or msg.get("extracted_data") or {}
        meta = raw_meta if isinstance(raw_meta, dict) else {}
        try:
            if isinstance(raw_meta, str):
                meta = json.loads(raw_meta)
        except Exception:
            pass
        sh_ids_list = meta.get("shipment_ids") or []
        sh_scalar = meta.get("shipment_id") or ""
        return sh_id in sh_ids_list or sh_scalar == sh_id

    scoped_messages = [m for m in all_messages if _references_shipment(m, shipment_id)]
    scoped_messages.sort(key=lambda m: m.get("timestamp") or m.get("created_at") or "")

    # If no messages matched the shipment_id filter (e.g. metadata not tagged yet),
    # fall back to all messages for the date so the summary isn't empty.
    if not scoped_messages and all_messages:
        scoped_messages = sorted(all_messages, key=lambda m: m.get("timestamp") or m.get("created_at") or "")

    stats = {
        "messages_today": len(scoped_messages),
        "total_messages": len(all_messages),
    }

    previous = await get_previous_shipment_summary(shipment_id, date)
    current = await get_shipment_summary_for_date(shipment_id, date)
    # Strip stale "No messages on this day" bullets so they don't get carried forward
    if current and isinstance(current.get("summary_bullets"), list):
        current["summary_bullets"] = [
            b for b in current["summary_bullets"]
            if not (isinstance(b, dict) and b.get("text", "").strip().lower().startswith("no messages"))
        ]
    all_open_acts = await get_open_actions(seller_ids[0])
    # Collect all SH/DN identifiers mentioned across scoped messages so we can
    # show the LLM every open action that touches this shipment — even those
    # whose reference is a DN number rather than the SH ID.
    _shipment_ids_in_msgs: set[str] = {shipment_id.upper()}
    for _m in scoped_messages:
        _meta = _m.get("extracted_data") or _m.get("metadata") or {}
        if isinstance(_meta, str):
            try:
                _meta = json.loads(_meta)
            except Exception:
                _meta = {}
        for _sid in (_meta.get("shipment_ids") or []):
            _shipment_ids_in_msgs.add(str(_sid).upper())
        _combined = f"{_m.get('text', '')} {json.dumps(_meta)}"
        for _m2 in _ID_PATTERN.findall(_combined):
            _shipment_ids_in_msgs.add(_m2.upper())
    open_acts = [
        a for a in all_open_acts
        if any(
            sid in (a.get("reference") or "").upper()
            or sid in (a.get("description") or "").upper()
            for sid in _shipment_ids_in_msgs
        )
    ]
    seller_rec = await get_seller_by_id(seller_ids[0])
    seller_name = seller_rec.get("name", seller_ids[0]) if seller_rec else seller_ids[0]
    entity_type_slug = seller_rec.get("entity_type_slug") if seller_rec else None
    primary_seller_id = seller_ids[0]

    # Rolling batch processing — mirrors WhatsApp replay behaviour.
    # Each batch of BATCH_SIZE messages is summarised incrementally:
    #   - open_actions is re-fetched so the LLM sees actions created by earlier batches
    #   - current_day_summary carries the running summary bullets forward
    # This prevents duplicate actions across batches without relying on post-hoc dedup alone.
    BATCH_SIZE = 3
    rolling_result: dict | None = current  # seed with any existing summary for today
    last_summary_msg_count = 0

    for batch_start in range(0, len(scoped_messages), BATCH_SIZE):
        batch_end = min(batch_start + BATCH_SIZE, len(scoped_messages))
        batch_msgs = scoped_messages[last_summary_msg_count:batch_end]

        # Re-fetch open actions each batch so new actions from prior batches are visible
        batch_open_acts = await get_open_actions(primary_seller_id)
        # Filter to only actions relevant to this shipment
        batch_open_acts = [
            a for a in batch_open_acts
            if any(
                sid in (a.get("reference") or "").upper()
                or sid in (a.get("description") or "").upper()
                for sid in _shipment_ids_in_msgs
            )
        ]

        batch_stats = {
            "messages_today": batch_end,
            "total_messages": len(scoped_messages),
        }

        try:
            rolling_result = await generate_summary(
                seller=seller_name,
                messages=batch_msgs,
                stats=batch_stats,
                open_actions=batch_open_acts,
                date=date,
                previous_summary=previous,
                current_day_summary=rolling_result,
                scope_shipment_id=shipment_id,
                entity_type_slug=entity_type_slug,
            )
            last_summary_msg_count = batch_end

            # Persist after every batch so the next batch sees updated open actions
            await save_shipment_summary(shipment_id, date, rolling_result)

            # 1. Create new actions FIRST — so they exist in DB before resolutions.
            #    This ensures same-batch create+resolve shows the action as struck-through
            #    in the UI (matching WhatsApp agent behaviour).
            _created_fps: set[tuple] = set()
            open_acts_after = await get_open_actions(primary_seller_id, source="email")
            _open_fps = {_action_fingerprint(a["type"], a.get("description", ""), a.get("reference")) for a in open_acts_after}
            for a in rolling_result.get("new_actions", []):
                if isinstance(a, dict) and a.get("type") and a.get("description"):
                    _fp = _action_fingerprint(a["type"], a["description"], a.get("reference"))
                    if _fp in _open_fps or _fp in _created_fps:
                        continue
                    _created_fps.add(_fp)
                    await create_action(primary_seller_id, a["type"], a["description"], date, a.get("material"), a.get("reference"), action_id=a.get("id"), source="email")

            # 2. Apply updates
            open_acts_now = await get_open_actions(primary_seller_id)
            open_ids = {a["id"] for a in open_acts_now}

            for upd in rolling_result.get("updated_actions", []):
                if isinstance(upd, dict):
                    upd_id = str(upd.get("id"))
                    if upd_id in open_ids:
                        await update_action(upd_id, upd.get("description", ""), upd.get("material"), upd.get("reference"), date)

            # 3. Resolve last — now newly created actions are in open_ids and can be resolved
            open_acts_now = await get_open_actions(primary_seller_id)
            open_ids = {a["id"] for a in open_acts_now}

            for res in rolling_result.get("resolved_action_ids", []):
                if isinstance(res, dict):
                    res_id = str(res.get("id"))
                    if res_id in open_ids:
                        await resolve_action(res_id, date, res.get("resolved_reason") or "Resolved by shipment summary", "llm")

        except Exception as sum_err:
            print(f"[shipment-summary:{shipment_id}:{date}] error at batch {batch_start}-{batch_end}: {sum_err}")

    return rolling_result or {}


@app.get("/api/documents")
async def get_documents(
    seller_id: str = Query(..., alias="seller"),
    date: str = Query(default=None),
    shipment_id: str = Query(default=None),
) -> dict:
    rows = await get_messages_with_documents(date=date, seller_id=seller_id)
    docs = []
    for m in rows:
        # If shipment_id filter provided, only include docs from messages that reference it
        if shipment_id:
            try:
                meta = m.get("metadata") or m.get("extracted_data") or {}
                if isinstance(meta, str):
                    meta = json.loads(meta)
                sh_ids = meta.get("shipment_ids") or []
                if shipment_id.upper() not in [s.upper() for s in sh_ids]:
                    continue
            except Exception:
                continue

        atts = m["attachments"] if isinstance(m["attachments"], list) else json.loads(m["attachments"] or "[]")
        for att in atts:
            ext = att.get("extraction") or {}
            filename = att.get("filename", "")
            mimetype = att.get("mimetype", "")
            _excel_exts = (".xls", ".xlsx", ".xlsm", ".csv")
            _excel_mimes = ("application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "text/csv")
            is_excel = any(filename.lower().endswith(e) for e in _excel_exts) or any(mimetype.startswith(m) for m in _excel_mimes)
            doc_type = ext.get("doc_type") or ""
            has_valid_extraction = doc_type and doc_type not in ("other", "Unreadable")
            if has_valid_extraction or is_excel:
                docs.append({
                    "timestamp":      m["timestamp"],
                    "sender":         m["sender"],
                    "filename":       filename,
                    "local_path":     att.get("local_path"),
                    "s3_url":         _presigned_url(att.get("s3_key")) or att.get("s3_url"),
                    "mimetype":       mimetype or "application/octet-stream",
                    "doc_type":       doc_type if has_valid_extraction else (filename.rsplit(".", 1)[-1].upper() if "." in filename else "File"),
                    "summary":        ext.get("summary") or ext.get("raw_text", ""),
                    "invoice_number": ext.get("invoice_number"),
                    "material":       ext.get("material"),
                    "quantity_kg":    ext.get("quantity_kg"),
                    "rate_per_kg":    ext.get("rate_per_kg"),
                    "total_amount":   ext.get("total_amount"),
                    "vehicle_number": ext.get("vehicle_number"),
                    "ocr_content":    ext.get("ocr_content"),
                    "fields":         {k: v for k, v in (ext.get("fields") or {}).items() if v is not None and v != ""},
                })
    return {"documents": docs, "count": len(docs)}


@app.get("/api/actions")
async def get_actions(
    seller_id: str = Query(..., alias="seller"),
    date: str = Query(default=None),
) -> dict:
    if date:
        actions = await get_actions_as_of_date(seller_id, date)
    else:
        actions = await get_actions_for_seller(seller_id)
    open_count = sum(1 for a in actions if a.get("status") == "open")
    return {"actions": actions, "open_count": open_count}


@app.patch("/api/actions/{action_id}/resolve")
async def resolve_action_endpoint(action_id: str, body: dict, seller_id: str = Query(..., alias="seller")) -> dict:
    action = await get_action_by_id(action_id)
    if not action:
        raise HTTPException(status_code=404, detail="Action not found")
    if action["status"] != "open":
        raise HTTPException(status_code=400, detail="Action already resolved")
    today   = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    updated = await resolve_action(
        action_id, today,
        body.get("resolved_reason") or "Manually resolved", "user",
    )
    if not updated:
        raise HTTPException(status_code=400, detail="Could not resolve action")
    return {"status": "resolved", "id": action_id}


@app.post("/api/actions")
async def create_action_endpoint(body: dict) -> dict:
    raw_seller = body.get("seller")
    if not raw_seller:
        raise HTTPException(status_code=400, detail="seller required")
    seller_id = str(raw_seller)
    if not body.get("type") or not body.get("description"):
        raise HTTPException(status_code=400, detail="type and description required")
    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    action_id = await create_action(
        seller_id, body["type"], body["description"], today,
        body.get("material"), body.get("reference"),
    )
    return {"id": action_id, "status": "created"}


@app.get("/api/actions/{action_id}/history")
async def action_history_endpoint(action_id: str, seller_id: str = Query(..., alias="seller")) -> dict:
    history = await get_action_history(action_id)
    return {"action_id": action_id, "history": history}


# ── Transaction builder ────────────────────────────────────────────────────────

def _compute_lifecycle(categories: set[str], doc_types: set[str]) -> str:
    if "PAYMENT_CLAIMS" in categories:
        return "payment_released"
    if doc_types & {"weight_slip", "invoice"}:
        return "documents_received"
    if "LOGISTICS_UPDATE" in categories or "ewb" in doc_types:
        return "in_transit"
    if "LISTING_CREATION" in categories:
        return "listing_created"
    if "DEAL_FINALIZATION" in categories:
        return "deal_confirmed"
    return "negotiating"


def _normalise(s: str | None) -> str | None:
    return s.strip().upper() if s and s.strip() else None


async def _build_transactions_task(seller_id: str) -> None:
    """Catch-up transaction builder: runs link_document on every
    wa_event_documents row where transaction_id IS NULL, chronologically
    ordered by wa_events.created_at. Non-destructive — never deletes
    transactions. Once incremental linking runs reliably at ingest, this
    endpoint becomes purely a break-glass to sweep any orphans."""
    state = _txn_build_states.setdefault(seller_id, {})
    state.update({"running": True, "status": "running",
                  "total": 0, "processed": 0, "error": None})
    job_id = await create_job(seller_id, "transactions")
    state["_job_id"] = job_id
    try:
        pool = await get_pool()
        async with pool.acquire() as conn:
            async with conn.cursor(aiomysql.DictCursor) as cur:
                await cur.execute(
                    """SELECT d.id AS doc_id, d.event_id, d.invoice_number,
                              d.vehicle_number, d.ewb_number, d.sh_id, d.material,
                              e.created_at
                         FROM wa_event_documents d
                         JOIN wa_events e ON e.id = d.event_id
                        WHERE e.seller_id = %s
                          AND d.transaction_id IS NULL
                     ORDER BY e.created_at ASC, d.id ASC""",
                    (seller_id,),
                )
                rows = await cur.fetchall()
        state["total"] = len(rows)

        from link_document import link_document
        for r in rows:
            if not state.get("running"):
                break
            extracted = {
                "invoice_number": r["invoice_number"],
                "vehicle_number": r["vehicle_number"],
                "ewb_number":     r["ewb_number"],
                "sh_id":          r["sh_id"],
                "material":       r["material"],
            }
            if any(extracted.values()):
                try:
                    _, action = await link_document(
                        seller_id=int(seller_id),
                        event_id=int(r["event_id"]),
                        doc_id=int(r["doc_id"]),
                        extracted=extracted,
                        received_at=r["created_at"],
                    )
                    if action != "skipped":
                        from marketplace_doc_sync import update_cluster
                        await update_cluster(int(r["doc_id"]), action)
                except Exception as e:
                    print(f"[link_document] catchup doc={r['doc_id']} failed: {e}")
            state["processed"] += 1

        state.update({"running": False, "status": "completed"})
        await update_job(job_id, status="completed",
                         completed_at=datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"))
    except Exception as e:
        import traceback
        print(f"[txn-builder] catchup seller={seller_id} failed: {e}\n{traceback.format_exc()}")
        state.update({"running": False, "status": "error", "error": str(e)[:300]})
        await update_job(job_id, status="error", error=str(e)[:300],
                         completed_at=datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"))


@app.get("/api/transactions")
async def get_transactions_endpoint(seller_id: str = Query(..., alias="seller")) -> dict:
    txns         = await get_transactions(seller_id)
    state        = _txn_build_states.get(seller_id, {"running": False, "status": "idle", "total": 0, "processed": 0, "error": None})
    by_status: dict[str, int] = {}
    by_stage:  dict[str, int] = {}
    total_val = 0.0
    for t in txns:
        by_status[t.get("status", "active")] = by_status.get(t.get("status", "active"), 0) + 1
        by_stage[t.get("lifecycle_stage", "negotiating")] = by_stage.get(t.get("lifecycle_stage", "negotiating"), 0) + 1
        total_val += t.get("total_value_inr") or 0
    return {
        **state,
        "transactions": {
            "metadata": {
                "seller_id":          seller_id,
                "generated_at":       datetime.now(timezone.utc).isoformat(),
                "total_transactions": len(txns),
                "by_status":          by_status,
                "by_stage":           by_stage,
                "total_value_inr":    total_val or None,
            },
            "transactions": txns,
        },
    }


@app.post("/api/transactions")
async def build_transactions_endpoint(seller_id: str = Query(..., alias="seller"), body: dict = {}) -> dict:
    """Catch-up: link any wa_event_documents rows for this seller that
    still have transaction_id IS NULL. Non-destructive — existing
    transactions are never deleted or overwritten."""
    state = _txn_build_states.get(seller_id, {})
    if state.get("running"):
        return {"error": "Build already in progress", "state": state}
    asyncio.create_task(_build_transactions_task(seller_id))
    return {"status": "started", "seller": seller_id}


@app.delete("/api/transactions")
async def cancel_transactions_endpoint(seller_id: str = Query(..., alias="seller")) -> dict:
    state = _txn_build_states.get(seller_id, {})
    state["running"] = False
    return {"status": "cancelled"}


@app.patch("/api/transactions")
async def reassign_document_endpoint(seller_id: str = Query(..., alias="seller"), body: dict = {}) -> dict:
    ok = await reassign_txn_document(
        seller_id,
        body.get("from_txn_id", ""),
        body.get("to_txn_id", ""),
        body.get("doc_id", -1),
    )
    if not ok:
        raise HTTPException(status_code=404, detail="Document or transaction not found")
    from shipment_matcher import schedule_refresh_after_move
    schedule_refresh_after_move(body.get("doc_id"), body.get("from_txn_id", ""), body.get("to_txn_id", ""))
    return {"status": "reassigned"}


# ── Full categorization endpoints ──────────────────────────────────────────────

@app.post("/api/reclassify")
async def reclassify_seller(request: Request):
    """Re-run classifier on all existing messages for a seller.
    Updates category + sub_category in-place. No messages, summaries, or actions are deleted."""
    body = await request.json()
    raw_seller = body.get("seller")
    if not raw_seller:
        return JSONResponse({"error": "seller required"}, status_code=400)
    seller_id = str(raw_seller)

    rec = await get_seller_by_id(seller_id)
    if not rec:
        return JSONResponse({"error": "seller not found"}, status_code=404)
    entity_type_slug = rec.get("entity_type_slug")

    messages = await get_all_messages_for_seller(seller_id)
    total = len(messages)
    updated = 0
    errors = 0

    for msg in messages:
        try:
            # Build attachments list from stored data
            raw_atts = msg.get("attachments", "[]")
            atts = raw_atts if isinstance(raw_atts, list) else json.loads(raw_atts)
            _ext_to_mime = {
                ".pdf": "application/pdf",
                ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                ".xls": "application/vnd.ms-excel",
                ".csv": "text/csv",
                ".png": "image/png",
                ".jpg": "image/jpeg",
                ".jpeg": "image/jpeg",
            }
            enriched_atts = []
            for att in atts:
                if not isinstance(att, dict):
                    continue
                ext = att.get("extraction") or {}
                filename = att.get("filename", "")
                # Fix wrong mimetype stored from Gmail (e.g. image/gif for PDFs)
                mimetype = att.get("mimetype", "")
                _file_ext = Path(filename).suffix.lower()
                if _file_ext in _ext_to_mime:
                    mimetype = _ext_to_mime[_file_ext]
                att_entry = {"filename": filename, "mimetype": mimetype}
                desc_parts = []
                if ext.get("doc_type"):       desc_parts.append(ext["doc_type"])
                if ext.get("document_type"):  desc_parts.append(ext["document_type"])
                if ext.get("invoice_number"): desc_parts.append(f"Invoice #{ext['invoice_number']}")
                if ext.get("sh_id"):          desc_parts.append(f"SH {ext['sh_id']}")
                if ext.get("ewb_number"):     desc_parts.append(f"EWB #{ext['ewb_number']}")
                if ext.get("vehicle_number"): desc_parts.append(f"Vehicle {ext['vehicle_number']}")
                if ext.get("summary"):        desc_parts.append(ext["summary"][:150])
                if ext.get("raw_text"):       desc_parts.append(f'"{ext["raw_text"]}"')
                # Fall back to filename as hint when OCR produced nothing
                if not desc_parts and filename:
                    desc_parts.append(f"Document: {filename}")
                if desc_parts:
                    att_entry["ocr_summary"] = ", ".join(desc_parts)
                enriched_atts.append(att_entry)

            if entity_type_slug in cfg.EMAIL_ENTITY_SLUGS:
                classification = await email_classify_message(
                    msg.get("text", ""),
                    enriched_atts,
                )
            else:
                classification = await classify_message(
                    msg.get("text", ""),
                    enriched_atts,
                    entity_type_slug=entity_type_slug,
                )
            await update_message_category(
                msg["_event_id"],
                classification.get("category", "OTHER"),
                classification.get("sub_category"),
            )
            updated += 1
        except Exception as e:
            print(f"[reclassify:{seller_id}] error on event {msg.get('_event_id')}: {e}")
            errors += 1

    return {"seller": seller_id, "total": total, "updated": updated, "errors": errors}


_PHONE_RE = re.compile(r"^\+?\d[\d\s\-]{6,}$")
# Matches @⁨~Name⁩ mentions inside message bodies (with unicode direction marks)
_MENTION_RE = re.compile(r"@[⁨⁩‎‏]*~([^⁨⁩\n@]+?)[⁨⁩‎‏]+")
# Matches system events like "~ Name added +91 ..." or "~ Name changed the subject..."
_SYSTEM_ACTOR_RE = re.compile(r"^~\s+([^+\d][^\n]*?)\s+(?:added|removed|changed|created|left|joined)\b")


def _normalize_phone(s: str) -> str:
    """Strip spaces, dashes, etc — keep only digits and leading '+'."""
    s = s.strip()
    if s.startswith("+"):
        return "+" + re.sub(r"\D", "", s[1:])
    return re.sub(r"\D", "", s)


def _clean_mention(name: str) -> str:
    """Remove trailing emoji/whitespace from a mention name."""
    return re.sub(r"[\s‎‏]+$", "", name).strip()


@app.get("/api/sellers/{seller_id}/preview-members")
async def preview_members(seller_id: str):
    """Read the seller's chat.txt (from input_dir or workspace) and return unique participants
    with separated name + phone columns. Also extracts known names from @mentions and system
    events so users can map phone numbers to contact names. Used by the upload-chat wizard."""
    chat_path = await _resolve_chat_path(seller_id)
    if not chat_path:
        return JSONResponse({"members": [], "suggested_names": [], "error": "chat.txt not found"}, status_code=404)
    try:
        messages = _parse_all_messages(chat_path)
    except Exception as e:
        return JSONResponse({"members": [], "suggested_names": [], "error": f"parse failed: {e}"}, status_code=500)

    # Collect unique senders preserving first-seen order, plus all @mentions across bodies
    seen_order: list[str] = []
    seen_set: set[str] = set()
    mention_names: set[str] = set()
    for m in messages:
        s = (m.get("sender") or "").strip()
        if s and s not in seen_set:
            seen_set.add(s)
            seen_order.append(s)
        body = m.get("text") or ""
        for match in _MENTION_RE.finditer(body):
            nm = _clean_mention(match.group(1))
            if nm and len(nm) <= 80:
                mention_names.add(nm)
        # Also catch system actors from message text (e.g. "~ Sunil Sharma added +91 ...")
        sm = _SYSTEM_ACTOR_RE.match(body)
        if sm:
            mention_names.add(_clean_mention(sm.group(1)))

    # Read raw chat.txt for system lines that aren't picked up as messages
    try:
        with open(chat_path, encoding="utf-8", errors="replace") as f:
            for line in f:
                # Look for "<datetime> - ~ Name added/..."
                idx = line.find(" - ~ ")
                if idx > 0:
                    after = line[idx + 3:]
                    sm = _SYSTEM_ACTOR_RE.match(after)
                    if sm:
                        mention_names.add(_clean_mention(sm.group(1)))
    except Exception:
        pass

    members: list[dict] = []
    for sender in seen_order:
        # Pattern 1: "Name (+91 98765 43210)" or "Name (98765 43210)"
        m = re.match(r"^(.+?)\s*\((\+?[\d\s\-]{7,})\)\s*$", sender)
        if m:
            name = m.group(1).strip()
            phone = _normalize_phone(m.group(2))
            members.append({"name": name, "phone": phone, "role": "other"})
            continue
        # Pattern 2: bare phone number
        if _PHONE_RE.match(sender):
            members.append({"name": "", "phone": _normalize_phone(sender), "role": "other"})
            continue
        # Pattern 3: bare name (no phone visible in chat)
        members.append({"name": sender, "phone": "", "role": "other"})

    return {
        "members": members,
        "suggested_names": sorted(mention_names),
    }


@app.post("/api/run/start")
async def start_full_run(request: Request):
    body = await request.json()
    raw_seller = body.get("seller")
    resume = body.get("resume", False)
    if not raw_seller:
        return JSONResponse({"error": "seller required"}, status_code=400)
    seller_id = str(raw_seller)
    existing = _full_run_tasks.get(seller_id)
    if existing and not existing.done():
        return JSONResponse({"error": "already running"}, status_code=409)
    task = asyncio.create_task(_run_full_categorization(seller_id, resume))
    task.add_done_callback(lambda _t: _full_run_tasks.pop(seller_id, None))
    _full_run_tasks[seller_id] = task
    return {"status": "started"}


@app.get("/api/run/status")
async def full_run_status(seller: int):
    state = _full_run_states.get(str(seller))
    if not state:
        return _default_full_run_state()
    return state


@app.delete("/api/run/stop")
async def stop_full_run(seller: int):
    sid = str(seller)
    state = _full_run_states.get(sid)
    if state and state.get("status") == "running":
        state["status"] = "error"
        state["error"] = "Stopped by user"
    task = _full_run_tasks.get(sid)
    if task and not task.done():
        task.cancel()
    _full_run_tasks.pop(sid, None)
    return {"status": "stopped"}


@app.get("/health")
async def health() -> dict:
    return {"status": "ok", "timestamp": datetime.now(timezone.utc).isoformat()}


# ── Marketplace shipment inbound (from marketplace portal) ──────────────────
# The marketplace side POSTs shipment metadata here whenever a shipment is
# created/updated. Data is stored in marketplace_shipments for later use by
# the clustering algorithm (Tier 1.5 lookup) and shipment-suggestion features.
# The application works fully without this being called — it's purely additive.
from marketplace_shipments import receive_shipment as _marketplace_receive_shipment


@app.post("/api/marketplace/shipment")
async def marketplace_shipment_endpoint(request: Request) -> dict:
    return await _marketplace_receive_shipment(request)


# ── Entity/relationship knowledge graph (Graph 2) ────────────────────────────
# Extracts named entities (people, orgs, places, products, events, concepts)
# from the seller's summary text and returns a nodes+edges graph. Fully LLM-driven.
_entity_graph_tasks: dict[str, asyncio.Task] = {}


async def _generate_entity_graph(seller_id: str) -> None:
    """Background: read all summaries, ask Gemini to extract entities +
    relationships, store JSON in seller_entity_graphs."""
    pool = await get_pool()
    try:
        async with pool.acquire() as conn:
            async with conn.cursor() as cur:
                await cur.execute(
                    "INSERT INTO seller_entity_graphs (seller_id, status) VALUES (%s, 'generating') "
                    "ON DUPLICATE KEY UPDATE status='generating', error=NULL",
                    (seller_id,),
                )
            async with conn.cursor(aiomysql.DictCursor) as cur:
                await cur.execute(
                    """SELECT created_at, actor_name, message_text
                         FROM wa_events
                        WHERE client_id=%s AND message_text IS NOT NULL AND message_text <> ''
                        ORDER BY created_at ASC""",
                    (seller_id,),
                )
                msg_rows = await cur.fetchall()
                await cur.execute("SELECT id, name FROM channels WHERE id=%s", (seller_id,))
                seller_row = await cur.fetchone() or {}

        seller_name = seller_row.get("name") or str(seller_id)

        # Raw messages, capped to ~120k chars so we stay within Gemini's context
        source_lines: list[str] = []
        total_chars = 0
        MAX_CHARS = 120_000
        for m in msg_rows:
            text = (m.get("message_text") or "").strip()
            if not text:
                continue
            ts = m.get("created_at")
            when = ts.strftime("%Y-%m-%d %H:%M") if hasattr(ts, "strftime") else str(ts)[:16]
            sender = (m.get("actor_name") or "?").strip()
            line = f"[{when}] {sender}: {text[:400]}"
            if total_chars + len(line) > MAX_CHARS:
                break
            source_lines.append(line)
            total_chars += len(line)

        if not source_lines:
            raise ValueError("no messages found for this seller")

        source_text = "\n".join(source_lines)

        prompt = f"""You are extracting a knowledge graph from a business WhatsApp/email conversation.

BUSINESS: {seller_name}

INPUT — raw messages (timestamp, sender, text):
{source_text}

TASK: Identify the DISTINCT ENTITIES that recur in the text and the RELATIONSHIPS between them.

Entity kinds (pick the best fit):
  - person       (individual names, contacts)
  - org          (companies, teams, government bodies)
  - concept      (business processes, agreements, terms — "PO", "auction", "SLA", material grades)
  - place        (cities, plants, ports, warehouses)
  - product      (traded materials or SKUs — copper scrap, aluminium ingot, TMT bar)
  - event        (specific one-off events — a shipment, an auction on a date, a payment)
  - other        (fallback)

Consolidate mentions: "Ambuja Cement" and "Ambuja Cement Ltd" → ONE node.
Skip trivial mentions that only appear once and add no value.
Keep total nodes under 120.

Output ONLY a JSON object of this exact shape (no markdown, no commentary):
{{
  "nodes": [
    {{ "id": "<short unique slug, lowercase-with-dashes>",
       "label": "<display name>",
       "kind": "person|org|concept|place|product|event|other",
       "description": "<one-sentence context if useful>" }}
  ],
  "edges": [
    {{ "from": "<node id>", "to": "<node id>",
       "label": "<short verb phrase describing the relationship>" }}
  ]
}}

RULES:
- ids must be unique, short, lowercase-with-dashes (e.g. "ambuja-cement", "sh05260506", "invoice-request").
- edges label should read like "buys from", "located in", "part of", "issued", "attended".
- Return ONLY the JSON object."""

        from google.genai import types as gen_types
        from document_extractor import get_client
        client = get_client()
        print(f"[entity_graph:{seller_id}] calling Gemini · lines={len(source_lines)}")
        try:
            resp = await asyncio.wait_for(
                client.aio.models.generate_content(
                    model="gemini-2.5-flash",
                    contents=prompt,
                    config=gen_types.GenerateContentConfig(
                        response_mime_type="application/json",
                        temperature=0,
                        max_output_tokens=32768,
                        thinking_config=gen_types.ThinkingConfig(thinking_budget=0),
                    ),
                ),
                timeout=240,
            )
        except asyncio.TimeoutError:
            raise ValueError("Gemini timed out after 240s")
        content = resp.text or ""

        # Best-effort JSON parse (fences + json_repair fallback)
        import re as _re
        from json_repair import repair_json
        raw = content.strip()
        raw = _re.sub(r"^```(?:json)?\s*", "", raw)
        raw = _re.sub(r"\s*```$", "", raw)
        m = _re.search(r"\{.*\}", raw, _re.DOTALL)
        candidate = m.group(0) if m else raw
        try:
            graph = json.loads(candidate)
        except Exception:
            repaired = repair_json(candidate)
            graph = json.loads(repaired) if isinstance(repaired, str) else repaired

        if not isinstance(graph, dict) or not isinstance(graph.get("nodes"), list):
            raise ValueError("bad graph JSON from LLM")
        graph.setdefault("edges", [])

        graph["meta"] = {
            "seller_id": int(seller_id),
            "seller_name": seller_name,
            "source_lines": len(source_lines),
            "message_count": len(msg_rows),
        }

        async with pool.acquire() as conn:
            async with conn.cursor() as cur:
                now = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
                await cur.execute(
                    """UPDATE seller_entity_graphs
                          SET data=%s, status='ready', error=NULL, generated_at=%s
                        WHERE seller_id=%s""",
                    (json.dumps(graph, ensure_ascii=False), now, seller_id),
                )
        print(f"[entity_graph:{seller_id}] built · {len(graph['nodes'])} nodes / {len(graph['edges'])} edges")
    except Exception as e:
        print(f"[entity_graph:{seller_id}] failed: {e}")
        try:
            async with pool.acquire() as conn:
                async with conn.cursor() as cur:
                    await cur.execute(
                        "UPDATE seller_entity_graphs SET status='error', error=%s WHERE seller_id=%s",
                        (str(e)[:1000], seller_id),
                    )
        except Exception:
            pass
    finally:
        _entity_graph_tasks.pop(seller_id, None)


@app.post("/api/graph2/generate")
async def api_graph2_generate(seller: str = Query(...)) -> dict:
    live = _entity_graph_tasks.get(seller)
    if live and not live.done():
        return {"status": "already_generating"}
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "INSERT INTO seller_entity_graphs (seller_id, status) VALUES (%s, 'generating') "
                "ON DUPLICATE KEY UPDATE status='generating', error=NULL",
                (seller,),
            )
    task = asyncio.create_task(_generate_entity_graph(seller))
    _entity_graph_tasks[seller] = task
    return {"status": "started"}


@app.get("/api/graph2/status")
async def api_graph2_status(seller: str = Query(...)) -> dict:
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute(
                "SELECT data, status, error, generated_at FROM seller_entity_graphs WHERE seller_id=%s",
                (seller,),
            )
            row = await cur.fetchone()
    if not row:
        return {"status": "empty", "graph": None}
    graph = None
    if row.get("data"):
        try: graph = json.loads(row["data"])
        except Exception: pass
    return {
        "status": row["status"],
        "error": row.get("error"),
        "generated_at": str(row["generated_at"]) if row.get("generated_at") else None,
        "graph": graph,
    }


# ── LLM-generated knowledge graph ─────────────────────────────────────────────
# One graph per seller, cached in seller_graphs. Regenerate is a background task
# that pulls ALL bullets across ALL summaries + ALL actions, asks Gemini to
# emit {nodes, edges}, and stores the JSON.

_graph_gen_tasks: dict[str, asyncio.Task] = {}


async def _generate_seller_graph(seller_id: str) -> None:
    """Background: build a deterministic date → summary → action graph from DB.
    No LLM — the schema:

        date  ──has_bullet──►  summary bullet
        date  ──has_action──►  action created on that date
        summary bullet  ──resolves──►  action (when this bullet's day closed it)
    """
    pool = await get_pool()
    try:
        async with pool.acquire() as conn:
            async with conn.cursor() as cur:
                await cur.execute(
                    "INSERT INTO seller_graphs (seller_id, status) VALUES (%s, 'generating') "
                    "ON DUPLICATE KEY UPDATE status='generating', error=NULL",
                    (seller_id,),
                )

            async with conn.cursor(aiomysql.DictCursor) as cur:
                await cur.execute(
                    "SELECT window_date, data FROM summaries WHERE seller_id=%s ORDER BY window_date ASC",
                    (seller_id,),
                )
                sm_rows = await cur.fetchall()
                await cur.execute(
                    """SELECT id, type, description, reference, material, status, since,
                              resolved_at, resolved_reason
                         FROM pending_actions WHERE seller_id=%s ORDER BY since ASC""",
                    (seller_id,),
                )
                a_rows = await cur.fetchall()
                # Precise bullet→action links (from live summarizer or backfill).
                await cur.execute(
                    """SELECT summary_date, bullet_id, action_id, relation, confidence, reason
                         FROM summary_action_links WHERE seller_id=%s""",
                    (seller_id,),
                )
                link_rows = await cur.fetchall()
                # Load the created + resolved events for these actions — these are
                # the DEFINITIVE signals for matching a bullet to an action.
                # `pending_actions.description` gets overwritten on `updated` events,
                # so it can drift away from what was originally said on the creation date.
                if a_rows:
                    action_ids = [str(a["id"]) for a in a_rows]
                    ph = ",".join(["%s"] * len(action_ids))
                    await cur.execute(
                        f"""SELECT action_id, event, description, reason, timestamp
                              FROM action_history
                             WHERE action_id IN ({ph})
                               AND event IN ('created', 'resolved')""",
                        action_ids,
                    )
                    ah_rows = await cur.fetchall()
                else:
                    ah_rows = []
                # Extra date sources so the timeline covers every activity day,
                # not just days a summary was generated for.
                await cur.execute(
                    "SELECT DISTINCT date_val AS d FROM processed_days WHERE seller_id=%s",
                    (seller_id,),
                )
                pd_rows = await cur.fetchall()
                await cur.execute(
                    "SELECT DISTINCT DATE(created_at) AS d FROM wa_events WHERE client_id=%s",
                    (seller_id,),
                )
                ev_rows = await cur.fetchall()
                await cur.execute("SELECT id, name FROM channels WHERE id=%s", (seller_id,))
                seller_row = await cur.fetchone() or {}

        seller_name = seller_row.get("name") or str(seller_id)

        # Only include dates that have SUMMARY DATA (bullets) — user-facing timeline
        # is per requirement: "only the dates for which data exists in the database".
        # Other date sources (events, processed_days) are kept for future use but
        # not surfaced as columns without bullets.

        # ── Step 1: Show each bullet ONCE — on its FIRST-seen (creation) date ──
        # Carry-forward bullets (that a later rolling summary re-emits) are dropped.
        # A date only appears in the timeline if the summarizer generated NEW bullets
        # on that day.
        bullet_by_key: dict[str, dict] = {}
        date_bullets: dict[str, list[str]] = {}
        seen_keys: set[str] = set()

        for sm in sm_rows:
            date = str(sm["window_date"])[:10]
            try:
                d = json.loads(sm["data"])
            except Exception:
                continue
            for i, b in enumerate(d.get("summary_bullets") or []):
                key = b.get("id") or f"{date}:{i}:{(b.get('text') or '')[:20]}"
                if key in seen_keys:
                    continue     # bullet was already recorded on an earlier date
                seen_keys.add(key)
                bullet_by_key[key] = {
                    "id": f"b:{key}",
                    "kind": "summary",
                    "label": str((b.get("type") or "other")).lower(),
                    "description": str(b.get("text") or ""),
                    "date": date,
                    "reference": None,
                    "has_open_action": False,
                }
                date_bullets.setdefault(date, []).append(key)

        # ── Step 2: For every action, figure out the ORIGINATING bullet and,
        #    if resolved, the RESOLVING bullet, so we can draw a bullet→bullet arrow.
        #
        # Heuristics used, in order of preference:
        #   (a) If the action has a `reference` (SH-ID / invoice number), find
        #       bullets whose text contains that reference — pick the earliest on
        #       the action's `since` date as originating, and any bullet on the
        #       resolved_at date that mentions the reference as resolving.
        #   (b) Fall back to the first bullet on the relevant date.
        _STOP = {"the","a","an","and","or","but","in","on","at","to","from","by","of",
                 "for","with","is","are","was","were","be","been","this","that","it",
                 "as","have","has","had","will","would","can","could","also","its",
                 "confirmed","request","requested","pending","still","also","not",
                 "must","should","may","which","who","whose","today"}
        def _tokens(text: str) -> set[str]:
            import re as _re
            return {t for t in _re.findall(r"[A-Za-z0-9]+", text.lower())
                    if len(t) >= 4 and t not in _STOP}

        def _find_bullet(date: str, semantic_text: str | None,
                          reference: str | None = None,
                          exclude: str | None = None,
                          require_positive: bool = False) -> str | None:
            """Return the bullet on `date` best matching `semantic_text` (action
            description or resolved reason). Scoring:

              1. Reference match (SH-ID / invoice / material): +2
              2. Token overlap with the semantic text: +overlap_ratio
              3. Fallback: first bullet on that day (if `require_positive` is False).

            `exclude` — skip this bullet key (used so a resolving bullet isn't
            the same as the originating one when they share a date).
            `require_positive` — if True, return None when no bullet has any
            positive signal (used for resolves: better to skip the edge than
            invent a self-loop).
            """
            keys = [k for k in (date_bullets.get(date) or []) if k != exclude]
            if not keys:
                return None
            needle_tokens = _tokens(semantic_text or "")
            ref_low = (reference or "").strip().lower() or None

            best_score = 0.0
            best_key: str | None = None
            for k in keys:
                bd = bullet_by_key[k]["description"].lower()
                score = 0.0
                if ref_low and ref_low in bd:
                    score += 2.0
                if needle_tokens:
                    b_tokens = _tokens(bullet_by_key[k]["description"])
                    if b_tokens:
                        overlap = len(needle_tokens & b_tokens)
                        score += overlap / max(1, min(len(needle_tokens), 8))
                if score > best_score:
                    best_score = score
                    best_key = k
            if require_positive:
                return best_key if best_key and best_score >= 0.35 else None
            return best_key if best_key and best_score >= 0.35 else keys[0]

# Action items become first-class nodes; edges are STRICTLY driven by two
        # DB signals inside each summary JSON:
        #   • summaries.data.new_actions[]         → this summary raised these actions
        #   • summaries.data.resolved_action_ids[] → this summary resolved these actions
        # We do NOT infer anything from action.since/resolved_at columns or from
        # date proximity — if a summary didn't explicitly declare an action as
        # new/resolved, no edge is drawn.
        actions_out: list[dict] = []
        edges_out: list[dict] = []
        action_id_to_node: dict[str, str] = {}
        open_action_by_bullet: dict[str, list[dict]] = {}

        # 1. Emit an "action" node for every DB action
        for a in a_rows:
            aid = str(a["id"])
            action_node_id = f"a:{aid}"
            actions_out.append({
                "id": action_node_id,
                "kind": "action",
                "action_type": str(a.get("type") or ""),
                "description": str(a.get("description") or ""),
                "status": "resolved" if a.get("status") == "resolved" else "open",
                "reference": a.get("reference") or None,
                "material": a.get("material"),
                "since": str(a.get("since") or "")[:10] or None,
                "resolved_at": str(a.get("resolved_at") or "")[:10] if a.get("resolved_at") else None,
                "resolved_reason": a.get("resolved_reason") or None,
            })
            action_id_to_node[aid] = action_node_id

        # 2. Read the precise bullet→action links straight from summary_action_links.
        #    Each row tells us: on this date, THIS specific bullet created/resolved
        #    THIS specific action. No inference done here — the link is either
        #    from the live summarizer or from the LLM backfill script, both of which
        #    write into this table with a confidence score.
        for link in link_rows:
            bid = str(link["bullet_id"])
            aid = str(link["action_id"])
            relation = link["relation"]
            # Look up the bullet node by its DB id — dedup keeps it at its first-seen date.
            bullet_node_id = None
            for k, v in bullet_by_key.items():
                if k == bid:
                    bullet_node_id = v["id"]
                    break
            if not bullet_node_id or aid not in action_id_to_node:
                continue
            edge = {
                "from": bullet_node_id,
                "to": action_id_to_node[aid],
                "kind": "raises" if relation == "created" else "resolves",
            }
            if relation == "resolved" and link.get("reason"):
                edge["reason"] = link["reason"]
            edges_out.append(edge)

        # 3. Bullets that raised an unresolved action get the ⚠ chip
        raised_to_action: dict[str, str] = {}  # bullet_id → action_id (first found)
        resolved_action_ids_set: set[str] = set()
        for e in edges_out:
            if e["kind"] == "raises":
                raised_to_action.setdefault(e["from"], e["to"])
            elif e["kind"] == "resolves":
                resolved_action_ids_set.add(e["to"])
        for bullet_id, action_id in raised_to_action.items():
            action = next((a for a in actions_out if a["id"] == action_id), None)
            if action and action["status"] != "resolved":
                # Find the bullet dict and flag it
                for _, v in bullet_by_key.items():
                    if v["id"] == bullet_id:
                        v["has_open_action"] = True
                        open_action_by_bullet.setdefault(bullet_id, []).append({
                            "action_id": action_id.replace("a:", ""),
                            "type": action["action_type"],
                            "description": action["description"],
                            "reference": action.get("reference"),
                            "since": action.get("since"),
                        })
                        break

        # ── Step 3: Assemble the output ──────────────────────────────────────
        # The client renders one column per date (chronological), each column
        # holding its bullets. Resolution arrows draw between bullet ids.
        columns: list[dict] = []
        for date in sorted(date_bullets.keys()):
            bullets = [bullet_by_key[k] for k in date_bullets[date]]
            columns.append({
                "date": date,
                "bullets": bullets,
            })

        graph = {
            "columns": columns,
            "actions": actions_out,
            "edges": edges_out,
            "open_actions_by_bullet": open_action_by_bullet,
            "meta": {
                "seller_id": int(seller_id),
                "seller_name": seller_name,
                "sources": {
                    "dates": len(columns),
                    "summary_bullets": len(bullet_by_key),
                    "actions": len(a_rows),
                    "raises_edges": sum(1 for e in edges_out if e["kind"] == "raises"),
                    "resolves_edges": sum(1 for e in edges_out if e["kind"] == "resolves"),
                    "open_actions": sum(1 for a in actions_out if a["status"] == "open"),
                },
            },
        }
        print(f"[graph:{seller_id}] built · {len(columns)} columns / {len(bullet_by_key)} bullets / "
              f"{len(actions_out)} actions / {len(edges_out)} edges")

        async with pool.acquire() as conn:
            async with conn.cursor() as cur:
                now = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
                await cur.execute(
                    """UPDATE seller_graphs
                          SET data = %s, status = 'ready', error = NULL, generated_at = %s
                        WHERE seller_id = %s""",
                    (json.dumps(graph, ensure_ascii=False), now, seller_id),
                )

    except Exception as e:
        print(f"[graph:{seller_id}] gen failed: {e}")
        try:
            async with pool.acquire() as conn:
                async with conn.cursor() as cur:
                    await cur.execute(
                        "UPDATE seller_graphs SET status='error', error=%s WHERE seller_id=%s",
                        (str(e)[:1000], seller_id),
                    )
        except Exception:
            pass
    finally:
        _graph_gen_tasks.pop(seller_id, None)


@app.post("/api/graph/generate")
async def api_graph_generate(seller: str = Query(...)) -> dict:
    """Kick off a background regeneration of the seller's LLM graph.
    If the tracked task is dead (crashed silently) we still start a new one."""
    live = _graph_gen_tasks.get(seller)
    if live and not live.done():
        return {"status": "already_generating"}
    # Clear stale DB status so the client immediately sees 'generating' from the fresh task.
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "INSERT INTO seller_graphs (seller_id, status) VALUES (%s, 'generating') "
                "ON DUPLICATE KEY UPDATE status='generating', error=NULL",
                (seller,),
            )
    task = asyncio.create_task(_generate_seller_graph(seller))
    _graph_gen_tasks[seller] = task
    return {"status": "started"}


@app.get("/api/graph/status")
async def api_graph_status(seller: str = Query(...)) -> dict:
    """Return the cached graph + status for a seller."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute(
                "SELECT data, status, error, generated_at FROM seller_graphs WHERE seller_id=%s",
                (seller,),
            )
            row = await cur.fetchone()
    if not row:
        return {"status": "empty", "graph": None}
    graph = None
    if row.get("data"):
        try:
            graph = json.loads(row["data"])
        except Exception:
            graph = None
    return {
        "status": row["status"],
        "error": row.get("error"),
        "generated_at": str(row["generated_at"]) if row.get("generated_at") else None,
        "graph": graph,
    }
