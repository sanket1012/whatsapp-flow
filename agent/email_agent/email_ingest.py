"""
email_ingest.py — Email fetch, classify, store, and summarize pipeline.

Registers two endpoints on the FastAPI app:
  POST /api/fetch-emails        Start a fetch cycle
  GET  /api/fetch-emails/status Poll progress
"""

import asyncio
import json
import re
from datetime import datetime, timezone, timedelta
from pathlib import Path

from fastapi import BackgroundTasks, FastAPI, Request
from fastapi.responses import JSONResponse, StreamingResponse

import config as cfg
from email_agent.classifier import classify_message
from document_extractor import extract_document
from gmail_client import fetch_threads, fetch_thread_by_id, download_attachment, _get_valid_token, _DEFAULT_SH_QUERY, _SH_REGEX, _strip_quoted_reply
from mysql_storage import get_pool, get_seller_by_id, get_seller_ids_for_shipment
from mysql_storage import get_all_sellers, get_messages_for_date, get_stats_for_date, get_previous_summary, get_open_actions
from summarizer import generate_summary

# SSE: set of active subscriber queues
_sse_subscribers: set[asyncio.Queue] = set()


def _sse_broadcast(event_type: str, payload: dict) -> None:
    data = json.dumps({"type": event_type, **payload})
    dead = set()
    for q in _sse_subscribers:
        try:
            q.put_nowait(data)
        except asyncio.QueueFull:
            dead.add(q)
    _sse_subscribers.difference_update(dead)


_fetch_email_state: dict = {
    "running": False, "progress": 0,
    "phase": "idle",
    "total": 0, "fetched": 0,
    "processed": 0, "emails_stored": 0,
    "error": None,
}

# Global lock — prevents any two fetch pipelines running simultaneously
# (silent background fetch + manual fetch would otherwise both run at once)
_fetch_lock = asyncio.Lock()

# Shared reference so the poll loop can call the full fetch pipeline
_apply_and_save_summary_ref = None
_generate_summary_for_shipment_ref = None  # set by main.py after startup
_generate_seller_summary_ref = None        # legacy full-day one-shot (kept for compat)
_summarize_batch_ref = None                # unified batch summariser (batch=[new_msg], tail=last 3)
_gmail_poll_running = False

# Tracks the last Gmail historyId seen by the Pub/Sub webhook so we can
# request only the delta on the next notification. Resets on agent restart.
_pubsub_last_history_id: dict = {"id": None}




def _classify_source_from_age(age_days: int) -> str:
    if age_days == 0:
        return "live"
    if age_days <= 30:
        return "recent"
    return "dump"


def _email_source_for_date(newest_msg_ts: str | None) -> str:
    if not newest_msg_ts:
        return "dump"
    try:
        ts = datetime.fromisoformat(newest_msg_ts.replace("Z", "+00:00"))
        if ts.tzinfo is not None:
            ts = ts.astimezone(timezone.utc)
        else:
            ts = ts.replace(tzinfo=timezone.utc)
        age_days = (datetime.now(timezone.utc) - ts).days
        return _classify_source_from_age(age_days)
    except Exception:
        return "dump"


async def _run_fetch_emails(
    apply_and_save_summary_fn,
    shipment_id: str | None = None,
    _newer_than_override: str | None = None,
    _silent: bool = False,
    _thread_ids_override: list[str] | None = None,
    _apply_date_cutoff: bool = True,
) -> None:
    global _fetch_email_state, _apply_and_save_summary_ref
    _apply_and_save_summary_ref = apply_and_save_summary_fn

    # Only one fetch pipeline at a time.
    # Non-silent (manual) fetches wait up to 2s for a silent background fetch to release,
    # then proceed regardless. Silent fetches skip immediately if lock is held.
    if _fetch_lock.locked():
        if _silent:
            print("[fetch-emails] another fetch already running — skipping silent fetch", flush=True)
            return
        else:
            print("[fetch-emails] waiting briefly for background fetch to finish…", flush=True)
            try:
                await asyncio.wait_for(_fetch_lock.acquire(), timeout=2.0)
                _fetch_lock.release()
            except asyncio.TimeoutError:
                pass
    async with _fetch_lock:
        await _run_fetch_emails_inner(
            apply_and_save_summary_fn, shipment_id,
            _newer_than_override, _silent, _thread_ids_override, _apply_date_cutoff,
        )


async def _run_fetch_emails_inner(
    apply_and_save_summary_fn,
    shipment_id: str | None = None,
    _newer_than_override: str | None = None,  # kept for backwards compat, unused
    _silent: bool = False,
    _thread_ids_override: list[str] | None = None,
    _apply_date_cutoff: bool = True,  # kept for backwards compat, unused
) -> None:
    if not _silent:
        _fetch_email_state.update({
            "running": True, "progress": 0,
            "phase": "fetching",
            "total": 0, "fetched": 0,
            "processed": 0, "emails_stored": 0,
            "error": None,
        })
    try:
        print("[fetch-emails] starting...", flush=True)

        # When a specific shipment_id is given, search Gmail for that ID directly.
        # Otherwise use the broad SH-prefix query to find all shipment threads.
        sh_query: str = shipment_id if shipment_id else getattr(cfg, "EMAIL_SH_QUERY", _DEFAULT_SH_QUERY)

        print(f"[fetch-emails] sh_query={sh_query!r}", flush=True)

        all_sellers = await get_all_sellers()
        thread_to_seller = {s["chat_id"]: s for s in all_sellers if s.get("chat_id")}
        pool = await get_pool()
        _seller_lock = asyncio.Lock()

        # Resolve email entity_type_ids — from config slugs if set, else any slug containing "email"
        _email_entity_type_ids: list[int] = []
        _entity_type_id: int | None = None
        try:
            async with pool.acquire() as conn:
                async with conn.cursor() as cur:
                    configured_slugs = getattr(cfg, "EMAIL_ENTITY_SLUGS", [])
                    if configured_slugs:
                        placeholders = ",".join(["%s"] * len(configured_slugs))
                        await cur.execute(f"SELECT id FROM entity_types WHERE slug IN ({placeholders})", configured_slugs)
                    else:
                        await cur.execute("SELECT id FROM entity_types WHERE slug LIKE '%email%' OR slug LIKE '%shipment%'")
                    rows = await cur.fetchall()
                    _email_entity_type_ids = [r[0] for r in rows]
                    _entity_type_id = _email_entity_type_ids[0] if _email_entity_type_ids else None
            # Backfill existing email sellers with no entity assigned.
            # Only touch sellers whose chat_id looks like a Gmail thread ID
            # (16 hex chars) to avoid overwriting WhatsApp sellers.
            if _entity_type_id:
                async with pool.acquire() as conn:
                    async with conn.cursor() as cur:
                        await cur.execute(
                            "UPDATE channels SET entity_type_id = %s WHERE external_ref IS NOT NULL AND entity_type_id IS NULL AND external_ref REGEXP '^[0-9a-f]{16}$'",
                            (_entity_type_id,),
                        )
                    await conn.commit()
        except Exception as e:
            print(f"[fetch-emails] could not resolve entity_type_id: {e}", flush=True)

        async def _get_or_create_seller(thread_id: str, subject: str, newest_msg_ts: str | None = None) -> dict:
            async with _seller_lock:
                if thread_id in thread_to_seller:
                    existing = thread_to_seller[thread_id]
                    # Only update source for email sellers — never overwrite WhatsApp sellers
                    if existing.get("entity_type_id") in _email_entity_type_ids:
                        new_source = _email_source_for_date(newest_msg_ts)
                        if existing.get("source") != new_source:
                            async with pool.acquire() as conn:
                                async with conn.cursor() as cur:
                                    await cur.execute(
                                        "UPDATE channels SET status = %s WHERE id = %s",
                                        (new_source, existing["id"]),
                                    )
                                await conn.commit()
                            existing["source"] = new_source
                            _sse_broadcast("source_changed", {"seller_id": existing["id"], "source": new_source})
                    return existing
                name = subject.strip()
                for prefix in ("Re:", "Fwd:", "FW:", "RE:", "FWD:"):
                    if name.lower().startswith(prefix.lower()):
                        name = name[len(prefix):].strip()
                name = name[:80] or thread_id[:40]
                base_name = name
                suffix = 1
                existing_names = {s["name"] for s in all_sellers}
                while name in existing_names:
                    name = f"{base_name} ({suffix})"
                    suffix += 1
                source = _email_source_for_date(newest_msg_ts)
                async with pool.acquire() as conn:
                    async with conn.cursor() as cur:
                        await cur.execute(
                            """INSERT INTO channels (name, created_at, status, external_ref, seller_id, seller_name, input_dir, entity_type_id)
                               VALUES (%s, %s, %s, %s, NULL, NULL, NULL, %s)
                               ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id), status = VALUES(status)""",
                            (name, datetime.now(timezone.utc).strftime("%Y-%m-%d"), source, thread_id, _entity_type_id),
                        )
                        seller_id_new = cur.lastrowid
                        # Set seller_id = id so it mirrors the primary key
                        await cur.execute(
                            "UPDATE channels SET seller_id = %s WHERE id = %s AND seller_id IS NULL",
                            (seller_id_new, seller_id_new),
                        )
                        # Re-fetch in case ON DUPLICATE KEY returned the existing row
                        await cur.execute("SELECT id, name, external_ref AS chat_id, status AS source, entity_type_id FROM channels WHERE id = %s", (seller_id_new,))
                        row = await cur.fetchone()
                    await conn.commit()
                seller_row = {"id": row[0], "name": row[1], "chat_id": row[2], "source": row[3], "entity_type_id": row[4]}
                thread_to_seller[thread_id] = seller_row
                all_sellers.append(seller_row)
                return seller_row

        # Per-attachment OCR timeout: if Gemini is backlogged, don't let one
        # attachment block the entire pipeline indefinitely.
        _OCR_TIMEOUT = 120  # seconds per attachment (covers 7s gap + network)

        async def _download_and_ocr(em: dict) -> list[dict]:
            raw_atts = em.get("attachments", [])
            if not raw_atts:
                return []
            enriched = []
            for att in raw_atts:
                att_id = att.get("attachment_id")
                filename = att.get("filename", "file")
                mimetype = att.get("mimetype", "application/octet-stream")
                # Gmail sometimes reports wrong mimeType (e.g. image/gif for PDFs).
                # Override with the correct type derived from the file extension.
                _ext_mime = {
                    ".pdf": "application/pdf",
                    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    ".xls": "application/vnd.ms-excel",
                    ".csv": "text/csv",
                    ".png": "image/png",
                    ".jpg": "image/jpeg",
                    ".jpeg": "image/jpeg",
                }
                _ext = Path(filename).suffix.lower()
                if _ext in _ext_mime and mimetype != _ext_mime[_ext]:
                    mimetype = _ext_mime[_ext]
                if not att_id:
                    enriched.append(att)
                    continue
                try:
                    data = await download_attachment(em["message_id"], att_id)
                    if not data:
                        enriched.append(att)
                        continue
                    suffix = Path(filename).suffix or ".bin"
                    tmp_path = Path(f"/tmp/email_att_{em['message_id']}_{att_id[:8]}{suffix}")
                    tmp_path.write_bytes(data)

                    _excel_exts = (".xls", ".xlsx", ".xlsm", ".csv")
                    is_excel = Path(filename).suffix.lower() in _excel_exts
                    if not cfg.ENABLE_DOCUMENT_EXTRACTOR and not is_excel:
                        extraction = {"document_type": "skipped", "fields": {}, "summary": "Extractor disabled"}
                    else:
                        try:
                            extraction = await asyncio.wait_for(
                                extract_document(str(tmp_path), mimetype),
                                timeout=_OCR_TIMEOUT,
                            )
                        except asyncio.TimeoutError:
                            print(f"[fetch-emails] OCR timed out for {filename} — skipping extraction", flush=True)
                            extraction = {"document_type": "Unreadable", "fields": {}, "summary": "OCR timed out"}

                    # Upload to S3 before deleting the temp file
                    s3_key: str | None = None
                    s3_url: str | None = None
                    mp_url: str | None = None
                    import asyncio as _aio
                    from main import _upload_to_s3  # lazy import to avoid circular dep at module load
                    loop = _aio.get_running_loop()
                    s3_result = await loop.run_in_executor(
                        None, _upload_to_s3, str(tmp_path), em["message_id"], filename, mimetype, True
                    )  # True: email documents go to the marketplace table, so copy them to its bucket
                    if s3_result:
                        s3_key, s3_url, mp_url = s3_result
                        print(f"[email-s3] uploaded {filename} → {s3_key}", flush=True)

                    try:
                        tmp_path.unlink()
                    except Exception:
                        pass
                    enriched.append({**att, "extraction": extraction, "s3_key": s3_key, "s3_url": s3_url,
                                     "marketplace_file_url": mp_url})
                except Exception as e:
                    print(f"[fetch-emails] OCR failed for {filename}: {e}", flush=True)
                    enriched.append(att)
            return enriched

        # Pipeline concurrency: higher when OCR is disabled (no Gemini bottleneck).
        # With OCR enabled, Gemini serialises at 1 slot + 7s gap, so 5 is the sweet spot.
        # With OCR disabled, pure network I/O — 15 concurrent workers is safe.
        _PIPELINE_CONCURRENCY = 5 if cfg.ENABLE_DOCUMENT_EXTRACTOR else 15

        async def _store_event(em: dict, seller: dict, clf: dict, enriched_atts: list[dict],
                               thread_snippets: dict[str, str] | None) -> int | None:
            """Insert/update wa_events and wa_event_documents. Returns event_id or None."""
            seller_id = str(seller["id"])
            group_id = em["thread_id"]
            clean_body = _strip_quoted_reply(em.get("body", ""))
            store_text = f"Sender: {em['sender']}\nSubject: {em['subject']}\n\n{clean_body}"

            category = clf.get("category", "OTHER")
            sub_category = clf.get("sub_category")
            extracted_data = clf.get("extracted_data", {})
            if em.get("rfc_message_id"):
                extracted_data["rfc_message_id"] = em["rfc_message_id"]
            if em.get("in_reply_to"):
                extracted_data["in_reply_to"] = em["in_reply_to"]
                if thread_snippets:
                    parent_snippet = thread_snippets.get(em["in_reply_to"])
                    if parent_snippet:
                        extracted_data["in_reply_to_snippet"] = parent_snippet

            # Normalise shipment_ids: LLM returns list; backwards-compat with old shipment_id scalar
            sh_ids_raw = extracted_data.get("shipment_ids") or []
            if not sh_ids_raw and extracted_data.get("shipment_id"):
                sh_ids_raw = [extracted_data["shipment_id"]]
            # Split any comma-joined values the LLM packed into one element
            sh_ids_split: list[str] = []
            for s in sh_ids_raw:
                for part in re.split(r"[,\s]+", str(s)):
                    part = part.strip()
                    if part and part.lower() not in ("null", "") and re.match(r"SH-?\d{4,}", part, re.IGNORECASE):
                        sh_ids_split.append(part)
            # Only keep SH IDs that actually appear in subject or stripped body
            # (not quoted reply chains). LLM may hallucinate IDs from quoted text.
            stripped_body = _strip_quoted_reply(em.get("body", ""))
            scan_text = f"{em.get('subject', '')} {stripped_body}"
            valid_ids = {m.upper() for m in _SH_REGEX.findall(scan_text)}
            sh_ids_split = [sid for sid in sh_ids_split if sid.upper() in valid_ids]
            # Regex sweep to catch any the LLM missed
            for m in _SH_REGEX.findall(scan_text):
                norm = m.upper()
                if norm not in sh_ids_split:
                    sh_ids_split.append(norm)
            extracted_data["shipment_ids"] = sh_ids_split

            metadata = json.dumps(extracted_data)
            documents_json = json.dumps(enriched_atts) if enriched_atts else None

            try:
                created_at = datetime.fromisoformat(em["timestamp"].replace("Z", "+00:00"))
            except Exception:
                created_at = datetime.now(timezone.utc)

            async with pool.acquire() as conn:
                async with conn.cursor() as cur:
                    await cur.execute(
                        """INSERT INTO wa_events
                           (created_at, client_type, seller_id, client_id, client_name,
                            entity_type, entity_id, entity_label,
                            business_line, module, event_source,
                            event_type, `trigger`, event_label,
                            actor_id, actor_name, actor_role,
                            message_text, message_type, category, sub_category,
                            metadata, documents, updated_at, group_id, parent_event_id)
                           VALUES (%s, %s, %s, %s, %s,
                                   %s, %s, %s,
                                   %s, %s, %s,
                                   %s, %s, %s,
                                   %s, %s, %s,
                                   %s, %s, %s, %s,
                                   %s, %s, %s, %s, %s)
                           ON DUPLICATE KEY UPDATE
                               message_text = VALUES(message_text),
                               actor_name = VALUES(actor_name),
                               category = VALUES(category),
                               sub_category = VALUES(sub_category),
                               metadata = VALUES(metadata),
                               documents = VALUES(documents),
                               updated_at = VALUES(updated_at)""",
                        (
                            created_at, "Seller", seller_id, seller_id,
                            seller.get("name", ""),
                            "EMAIL", em["message_id"], em["subject"],
                            "Marketplace", "", "email",
                            "EMAIL", "", em["subject"],
                            None, em["sender"], "external",
                            store_text[:4000], "email",
                            category, sub_category,
                            metadata, documents_json,
                            datetime.now(timezone.utc),
                            group_id, seller_id,
                        ),
                    )
                    await cur.execute(
                        "SELECT id FROM wa_events WHERE entity_id = %s LIMIT 1",
                        (em["message_id"],),
                    )
                    row = await cur.fetchone()
                    event_id = row[0] if row else None

                    _wa_doc_ids: list[tuple[int, dict]] = []
                    if event_id and enriched_atts:
                        await cur.execute("DELETE FROM wa_event_documents WHERE event_id = %s", (event_id,))
                        for att in enriched_atts:
                            ext = att.get("extraction") or {}
                            # extract_document nests values under "fields"; lift them so the
                            # reads below (and link_document) see them. Top-level keys win.
                            ext = {**(ext.get("fields") or {}), **ext}
                            fsize = att.get("file_size")
                            if fsize is None and att.get("local_path"):
                                try:
                                    import os as _os
                                    fsize = _os.path.getsize(att["local_path"])
                                except OSError:
                                    fsize = None
                            await cur.execute(
                                """INSERT INTO wa_event_documents
                                   (event_id, filename, local_path, mimetype, file_size, caption,
                                    doc_type, invoice_number, ewb_number, vehicle_number,
                                    material, quantity_kg, rate_per_kg, total_amount,
                                    sh_id, doc_date, raw_text, ocr_content, s3_key, s3_url,
                                    marketplace_file_url)
                                   VALUES (%s, %s, %s, %s, %s, %s,
                                           %s, %s, %s, %s,
                                           %s, %s, %s, %s,
                                           %s, %s, %s, %s, %s, %s, %s)""",
                                (
                                    event_id,
                                    att.get("filename", ""),
                                    att.get("local_path"),
                                    att.get("mimetype", "application/octet-stream"),
                                    fsize,
                                    att.get("caption", ""),
                                    ext.get("doc_type") or ext.get("document_type"),
                                    ext.get("invoice_number"),
                                    ext.get("ewb_number") or ext.get("eway_bill_number"),
                                    ext.get("vehicle_number"),
                                    ext.get("material") or ext.get("material_name"),
                                    ext.get("quantity_kg") or ext.get("net_weight_kg"),
                                    ext.get("rate_per_kg_inr") or ext.get("rate_per_kg"),
                                    ext.get("total_amount_inr") or ext.get("total_amount") or ext.get("amount_inr"),
                                    ext.get("sh_id"),
                                    ext.get("document_date") or ext.get("date"),
                                    ext.get("raw_text") or ext.get("summary"),
                                    ext.get("ocr_content"),
                                    att.get("s3_key"),
                                    att.get("s3_url"),
                                    att.get("marketplace_file_url"),
                                ),
                            )
                            _wa_doc_ids.append((cur.lastrowid, ext))
                await conn.commit()

            # Link each doc → transaction (outside the write conn).
            if _wa_doc_ids and event_id:
                try:
                    from link_document import link_document
                    for doc_id, ext in _wa_doc_ids:
                        extracted = {
                            "invoice_number": ext.get("invoice_number"),
                            "vehicle_number": ext.get("vehicle_number"),
                            "ewb_number":     ext.get("ewb_number") or ext.get("eway_bill_number"),
                            "sh_id":          ext.get("sh_id"),
                            "material":       ext.get("material") or ext.get("material_name"),
                        }
                        action = None
                        if any(extracted.values()):
                            try:
                                _, action = await link_document(
                                    seller_id=int(seller_id),
                                    event_id=int(event_id),
                                    doc_id=int(doc_id),
                                    extracted=extracted,
                                    received_at=datetime.now(timezone.utc),
                                )
                            except Exception as e:
                                print(f"[link_document] email doc={doc_id} failed: {e}")
                        from marketplace_doc_sync import schedule_document_sync
                        schedule_document_sync(int(doc_id), link_action=action,
                                               ocr_fields=ext.get("fields"))
                except ImportError as e:
                    print(f"[link_document] import failed: {e}")
            return event_id

        async def _process_one(em: dict, seller: dict, thread_snippets: dict[str, str] | None = None) -> None:
            """Fetch → OCR → classify → store → summary (live/recent) → SSE for a single message."""
            try:
                clean_body = _strip_quoted_reply(em.get("body", ""))
                classify_text = f"Sender: {em['sender']}\nSubject: {em['subject']}\n\n{clean_body}"
                raw_atts = em.get("attachments", [])

                # OCR attachments first (if any) so classifier sees full context
                enriched_atts: list[dict] = []
                clf_atts: list[dict] = []
                if raw_atts:
                    enriched_atts = await _download_and_ocr(em)
                    for a in enriched_atts:
                        ext = a.get("extraction") or {}
                        ocr_summary = ext.get("summary") or ext.get("raw_text", "")
                        clf_atts.append({**a, "ocr_summary": ocr_summary[:200] if ocr_summary else None})

                clf = await classify_message(classify_text, clf_atts)
                await _store_event(em, seller, clf, enriched_atts, thread_snippets)
                if not _silent:
                    _fetch_email_state["emails_stored"] = _fetch_email_state.get("emails_stored", 0) + 1
                _sse_broadcast("email_stored", {"seller_id": seller["id"], "message_id": em.get("message_id", "")})

                if _email_source_for_date(em.get("timestamp")) in ("live", "recent"):
                    try:
                        try:
                            stored_date = datetime.fromisoformat(em["timestamp"].replace("Z", "+00:00")).strftime("%Y-%m-%d")
                        except Exception:
                            stored_date = datetime.now(timezone.utc).strftime("%Y-%m-%d")

                        # Seller-level summary — delta only (batch=[this msg], tail=3 prev)
                        if _summarize_batch_ref:
                            group_id = em["thread_id"]
                            all_today = await get_messages_for_date(group_id, stored_date, str(seller["id"]))
                            new_msg_id = em.get("message_id")
                            new_idx = next(
                                (i for i, m in enumerate(all_today) if m.get("message_id") == new_msg_id),
                                len(all_today) - 1,
                            )
                            batch = [all_today[new_idx]] if 0 <= new_idx < len(all_today) else []
                            tail = all_today[max(0, new_idx - 3):new_idx]
                            if batch:
                                await _summarize_batch_ref(str(seller["id"]), group_id, stored_date,
                                                           batch, tail)
                                print(f"[email-summary] delta summary updated for seller {seller['id']} (tail={len(tail)})", flush=True)

                        # Shipment-scoped summary (for each SH ID found in the email)
                        if _generate_summary_for_shipment_ref:
                            extracted_data = clf.get("extracted_data", {})
                            sh_ids = extracted_data.get("shipment_ids") or []
                            for sh_id in sh_ids:
                                all_seller_ids = await get_seller_ids_for_shipment(sh_id)
                                if str(seller["id"]) not in all_seller_ids:
                                    all_seller_ids.append(str(seller["id"]))
                                await _generate_summary_for_shipment_ref({
                                    "seller_ids": all_seller_ids,
                                    "shipment_id": sh_id,
                                    "date": stored_date,
                                })
                            if sh_ids:
                                print(f"[email-summary] shipment summary updated for seller {seller['id']} shipments={sh_ids}", flush=True)
                    except Exception as sum_err:
                        print(f"[email-summary] summary failed for seller {seller['id']}: {sum_err}", flush=True)

            except Exception as e:
                import traceback
                print(f"[fetch-emails] skipped message {em.get('message_id')}: {e}\n{traceback.format_exc()}", flush=True)

        async def _process_batch(batch: list[dict]) -> None:
            if not batch:
                return

            def _parse_ts(ts: str) -> datetime:
                try:
                    return datetime.fromisoformat(ts.replace("Z", "+00:00"))
                except Exception:
                    return datetime.min.replace(tzinfo=timezone.utc)

            # Dedup: skip messages already in DB
            message_ids = [em["message_id"] for em in batch if em.get("message_id")]
            already_stored: set[str] = set()
            if message_ids:
                try:
                    placeholders = ",".join(["%s"] * len(message_ids))
                    async with pool.acquire() as conn:
                        async with conn.cursor() as cur:
                            await cur.execute(
                                f"SELECT entity_id FROM wa_events WHERE entity_id IN ({placeholders})",
                                message_ids,
                            )
                            already_stored = {r[0] for r in await cur.fetchall()}
                except Exception as e:
                    print(f"[fetch-emails] dedup check failed: {e}", flush=True)

            newest_ts = max(
                (em.get("timestamp", "") for em in batch if em.get("timestamp")),
                key=_parse_ts,
                default=None,
            )

            new_msgs = [em for em in batch if em.get("message_id") not in already_stored]
            if not new_msgs:
                # All stored — still update source if it changed
                await _get_or_create_seller(batch[0]["thread_id"], batch[0]["subject"], newest_ts)
                return

            print(f"[fetch-emails] thread {batch[0]['thread_id'][:12]} — {len(new_msgs)} new msg(s)", flush=True)
            seller = await _get_or_create_seller(batch[0]["thread_id"], batch[0]["subject"], newest_ts)

            thread_snippets: dict[str, str] = {}
            for em in batch:
                rfc_id = em.get("rfc_message_id", "")
                if rfc_id:
                    snippet = _strip_quoted_reply(em.get("body", "")).strip()[:100]
                    thread_snippets[rfc_id] = snippet or em.get("subject", "")[:100]

            # Build reply-chain map: rfc_message_id → {shipment_ids, inherited}
            # Used to inherit shipment IDs for reply messages that don't repeat the SH ID
            # (e.g. "Approved", "uploaded to MIP portal" replies).
            # We do a one-hop inheritance: if msg has no SH IDs and its in_reply_to parent
            # has SH IDs, we inherit them and mark them as inherited.
            # This is built from pre-classified data (extracted_data already on the em dict
            # from classification), so we pre-classify all new messages first to populate it.
            # However, since classification happens inside _process_one, we use a two-pass
            # approach: build the map from the full batch (including already-stored), then
            # inject inherited IDs before storage.
            #
            # Map: rfc_message_id → list[str] of shipment_ids (from classifier output or inherited)
            # We build this progressively as we process chronologically.
            _rfc_to_sh_ids: dict[str, list[str]] = {}

            # Pre-populate from already-stored messages in this thread that we fetched
            # (all msgs in batch, not just new ones — gives full reply chain context).
            # We fetch metadata from DB for already-stored messages.
            if already_stored:
                try:
                    placeholders = ",".join(["%s"] * len(already_stored))
                    async with pool.acquire() as conn:
                        async with conn.cursor() as cur:
                            await cur.execute(
                                f"SELECT entity_id, metadata FROM wa_events WHERE entity_id IN ({placeholders})",
                                list(already_stored),
                            )
                            stored_rows = await cur.fetchall()
                    for entity_id, metadata_json in stored_rows:
                        try:
                            meta = json.loads(metadata_json) if isinstance(metadata_json, str) else (metadata_json or {})
                            rfc_id = meta.get("rfc_message_id", "")
                            sh_ids = meta.get("shipment_ids") or []
                            if rfc_id:
                                _rfc_to_sh_ids[rfc_id] = sh_ids
                        except Exception:
                            pass
                except Exception as e:
                    print(f"[fetch-emails] reply-chain pre-populate failed: {e}", flush=True)

            # Process new messages sequentially (chronological order within thread)
            # so the reply chain map is populated as we go.
            async def _process_one_with_inheritance(em: dict, seller: dict) -> None:
                try:
                    clean_body = _strip_quoted_reply(em.get("body", ""))
                    classify_text = f"Sender: {em['sender']}\nSubject: {em['subject']}\n\n{clean_body}"
                    raw_atts = em.get("attachments", [])

                    enriched_atts: list[dict] = []
                    clf_atts: list[dict] = []
                    if raw_atts:
                        enriched_atts = await _download_and_ocr(em)
                        for a in enriched_atts:
                            ext = a.get("extraction") or {}
                            ocr_summary = ext.get("summary") or ext.get("raw_text", "")
                            clf_atts.append({**a, "ocr_summary": ocr_summary[:200] if ocr_summary else None})

                    clf = await classify_message(classify_text, clf_atts)

                    # ── Reply-chain inheritance ────────────────────────────────────
                    # Normalise the classifier's shipment_ids first (same logic as _store_event)
                    extracted_data = clf.get("extracted_data", {})
                    sh_ids_raw = extracted_data.get("shipment_ids") or []
                    if not sh_ids_raw and extracted_data.get("shipment_id"):
                        sh_ids_raw = [extracted_data["shipment_id"]]
                    sh_ids_split: list[str] = []
                    for s in sh_ids_raw:
                        for part in re.split(r"[,\s]+", str(s)):
                            part = part.strip()
                            if part and part.lower() not in ("null", "") and re.match(r"SH-?\d{4,}", part, re.IGNORECASE):
                                sh_ids_split.append(part)
                    # Only keep SH IDs that appear in subject or stripped body (not quoted chains).
                    stripped_body = _strip_quoted_reply(em.get("body", ""))
                    scan_text = f"{em.get('subject', '')} {stripped_body}"
                    valid_ids = {m.upper() for m in _SH_REGEX.findall(scan_text)}
                    sh_ids_split = [sid for sid in sh_ids_split if sid.upper() in valid_ids]
                    # Regex sweep to catch any the LLM missed
                    for m in _SH_REGEX.findall(scan_text):
                        norm = m.upper()
                        if norm not in sh_ids_split:
                            sh_ids_split.append(norm)

                    in_reply_to = em.get("in_reply_to") or extracted_data.get("in_reply_to") or ""
                    inherited = False
                    if not sh_ids_split and in_reply_to and in_reply_to in _rfc_to_sh_ids:
                        parent_ids = _rfc_to_sh_ids[in_reply_to]
                        if parent_ids:
                            sh_ids_split = list(parent_ids)
                            inherited = True
                            print(
                                f"[fetch-emails] reply-chain inherit: {em.get('message_id','')[:12]} "
                                f"← {in_reply_to[:20]} → {sh_ids_split}",
                                flush=True,
                            )

                    # Fallback: if in_reply_to didn't resolve (e.g. parent stored before
                    # rfc_message_id tracking was added), inherit from any message in the
                    # same thread that already has shipment_ids in the DB.
                    if not sh_ids_split and em.get("thread_id"):
                        try:
                            async with pool.acquire() as conn:
                                async with conn.cursor() as cur:
                                    await cur.execute(
                                        """SELECT metadata FROM wa_events
                                           WHERE group_id = %s AND event_source = 'email'
                                             AND JSON_LENGTH(JSON_EXTRACT(metadata, '$.shipment_ids')) > 0
                                           LIMIT 1""",
                                        (em["thread_id"],),
                                    )
                                    row = await cur.fetchone()
                            if row:
                                meta = json.loads(row[0]) if isinstance(row[0], str) else (row[0] or {})
                                thread_ids = meta.get("shipment_ids") or []
                                if thread_ids:
                                    sh_ids_split = list(thread_ids)
                                    inherited = True
                                    print(
                                        f"[fetch-emails] thread-level inherit fallback: {em.get('message_id','')[:12]} → {sh_ids_split}",
                                        flush=True,
                                    )
                        except Exception as _inh_err:
                            print(f"[fetch-emails] thread-inherit fallback error: {_inh_err}", flush=True)

                    # Patch classifier output with resolved IDs and inheritance flag
                    extracted_data["shipment_ids"] = sh_ids_split
                    if inherited:
                        extracted_data["shipment_ids_source"] = "inherited"
                        extracted_data["shipment_ids_inherited_from"] = in_reply_to
                    else:
                        extracted_data["shipment_ids_source"] = "classified"
                    clf["extracted_data"] = extracted_data

                    # Update the live map so the next message in this thread can inherit
                    rfc_id = em.get("rfc_message_id") or extracted_data.get("rfc_message_id") or ""
                    if rfc_id:
                        _rfc_to_sh_ids[rfc_id] = sh_ids_split

                    await _store_event(em, seller, clf, enriched_atts, thread_snippets)
                    if not _silent:
                        _fetch_email_state["emails_stored"] = _fetch_email_state.get("emails_stored", 0) + 1
                    _sse_broadcast("email_stored", {"seller_id": seller["id"], "message_id": em.get("message_id", "")})

                    if _email_source_for_date(em.get("timestamp")) in ("live", "recent"):
                        try:
                            try:
                                stored_date = datetime.fromisoformat(em["timestamp"].replace("Z", "+00:00")).strftime("%Y-%m-%d")
                            except Exception:
                                stored_date = datetime.now(timezone.utc).strftime("%Y-%m-%d")

                            # Seller-level summary + action items (same as WhatsApp live ingest)
                            if _generate_seller_summary_ref:
                                group_id = em["thread_id"]
                                await _generate_seller_summary_ref(str(seller["id"]), group_id, stored_date)
                                print(f"[email-summary] seller summary updated for seller {seller['id']}", flush=True)

                            # Shipment-scoped summary
                            if _generate_summary_for_shipment_ref:
                                for sh_id in sh_ids_split:
                                    all_seller_ids = await get_seller_ids_for_shipment(sh_id)
                                    if str(seller["id"]) not in all_seller_ids:
                                        all_seller_ids.append(str(seller["id"]))
                                    await _generate_summary_for_shipment_ref({
                                        "seller_ids": all_seller_ids,
                                        "shipment_id": sh_id,
                                        "date": stored_date,
                                    })
                                if sh_ids_split:
                                    print(f"[email-summary] shipment summary updated for seller {seller['id']} shipments={sh_ids_split}", flush=True)
                        except Exception as sum_err:
                            print(f"[email-summary] summary failed for seller {seller['id']}: {sum_err}", flush=True)

                except Exception as e:
                    import traceback
                    print(f"[fetch-emails] skipped message {em.get('message_id')}: {e}\n{traceback.format_exc()}", flush=True)

            # Sequential within a thread so DB writes and SSE events
            # for a single conversation land in chronological order.
            for em in new_msgs:
                await _process_one_with_inheritance(em, seller)

        if not _silent:
            _fetch_email_state.update({"progress": 5})
        print("[fetch-emails] getting OAuth token...", flush=True)
        import asyncio as _aio
        _access_token = await _aio.get_running_loop().run_in_executor(None, _get_valid_token)
        print("[fetch-emails] token ok, calling fetch_threads...", flush=True)

        def _on_fetch_progress(fetched: int, total: int) -> None:
            if _silent:
                return
            # During pagination total == fetched (we don't know final count yet),
            # so cap progress at 20% to indicate "collecting threads" phase.
            is_paginating = fetched >= total
            _fetch_email_state.update({
                "phase": "collecting" if is_paginating else "fetching",
                "total": total,
                "fetched": fetched,
            })
            if is_paginating:
                # Pulse between 5-20% while paginating — shows activity without implying completion
                _fetch_email_state["progress"] = min(5 + (fetched // 10) % 15, 20)
            else:
                pct = 20 + int(fetched / max(total, 1) * 30)  # 20–50%: thread download phase
                _fetch_email_state["progress"] = min(pct, 50)

        async def _on_thread(thread_msgs: list[dict], thread_num: int, total_threads: int) -> None:
            # Called by each pipeline worker after its fetch completes.
            # Awaited directly — the worker's semaphore slot in gmail_client is the
            # concurrency bound, so we don't need a separate _process_sem here.
            if not _silent:
                _fetch_email_state.update({"phase": "processing", "total": total_threads})
            await _process_batch(thread_msgs)
            if not _silent:
                _fetch_email_state["processed"] = _fetch_email_state.get("processed", 0) + 1
                processed = _fetch_email_state["processed"]
                pct = 50 + int(processed / max(total_threads, 1) * 45)
                _fetch_email_state["progress"] = min(pct, 95)
            print(f"[fetch-emails] done thread {thread_num}/{total_threads} ({len(thread_msgs)} msgs)", flush=True)

        if not _silent:
            _fetch_email_state.update({"phase": "fetching", "progress": 5})

        if _thread_ids_override:
            # For explicit thread IDs, skip the query/pagination phase entirely
            all_threads = await fetch_threads(
                on_thread=_on_thread,
                access_token=_access_token,
                on_fetch_progress=_on_fetch_progress,
                pipeline_concurrency=_PIPELINE_CONCURRENCY,
                _thread_ids=_thread_ids_override,
            )
        else:
            all_threads = await fetch_threads(
                sh_query=sh_query,
                on_thread=_on_thread,
                access_token=_access_token,
                on_fetch_progress=_on_fetch_progress,
                pipeline_concurrency=_PIPELINE_CONCURRENCY,
            )

        if not _silent:
            _fetch_email_state.update({"fetched": len(all_threads), "total": len(all_threads)})
            if not all_threads:
                _fetch_email_state.update({"running": False, "progress": 100, "phase": "done", "fetched": 0})
            else:
                _fetch_email_state.update({"running": False, "progress": 100, "phase": "done"})

    except Exception as e:
        import traceback
        tb = traceback.format_exc()
        print(f"[fetch-emails] FATAL ERROR: {e}\n{tb}", flush=True)
        _fetch_email_state.update({"running": False, "phase": "idle", "error": str(e)[:300]})


async def _source_decay_loop() -> None:
    """Every 30s re-evaluate source for all email sellers, broadcast SSE on change."""
    pool = await get_pool()
    while True:
        try:
            async with pool.acquire() as conn:
                async with conn.cursor() as cur:
                    # Resolve email entity_type_ids dynamically
                    configured_slugs = getattr(cfg, "EMAIL_ENTITY_SLUGS", [])
                    if configured_slugs:
                        placeholders = ",".join(["%s"] * len(configured_slugs))
                        await cur.execute(f"SELECT id FROM entity_types WHERE slug IN ({placeholders})", configured_slugs)
                    else:
                        await cur.execute("SELECT id FROM entity_types WHERE slug LIKE '%email%' OR slug LIKE '%shipment%'")
                    id_rows = await cur.fetchall()
                    email_type_ids = [r[0] for r in id_rows]
                    if not email_type_ids:
                        await asyncio.sleep(30)
                        continue
                    placeholders = ",".join(["%s"] * len(email_type_ids))
                    await cur.execute(f"""
                        SELECT s.id, s.status,
                               DATEDIFF(NOW(), MAX(e.created_at)) AS age_days
                        FROM channels s
                        JOIN wa_events e ON CAST(e.seller_id AS UNSIGNED) = s.id
                        WHERE s.external_ref IS NOT NULL AND s.entity_type_id IN ({placeholders})
                        GROUP BY s.id, s.status
                    """, email_type_ids)
                    rows = await cur.fetchall()
                    for seller_id, current_source, age_days in rows:
                        new_source = _classify_source_from_age(age_days or 0)
                        if new_source != current_source:
                            await cur.execute(
                                "UPDATE channels SET status = %s WHERE id = %s",
                                (new_source, seller_id),
                            )
                            _sse_broadcast("source_changed", {"seller_id": seller_id, "source": new_source})
                            print(f"[decay] seller {seller_id}: {current_source} → {new_source} (age={age_days}d)", flush=True)
                await conn.commit()
        except Exception as e:
            print(f"[decay] error: {e}", flush=True)
        await asyncio.sleep(30)


async def _poll_known_threads() -> None:
    """Check known threads for new replies (no subject filter needed)."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute("SELECT external_ref FROM channels WHERE external_ref IS NOT NULL")
            rows = await cur.fetchall()
    thread_ids = [r[0] for r in rows]
    if not thread_ids:
        return

    print(f"[gmail-poll] checking {len(thread_ids)} known threads for new replies", flush=True)
    import asyncio as _aio
    access_token = await _aio.get_running_loop().run_in_executor(None, _get_valid_token)

    sem = asyncio.Semaphore(5)
    results: list[tuple[str, list[dict] | None]] = [None] * len(thread_ids)  # type: ignore

    async def _fetch_one(i: int, tid: str) -> None:
        async with sem:
            msgs = await fetch_thread_by_id(tid, access_token=access_token)
            results[i] = (tid, msgs)

    await asyncio.gather(*[_fetch_one(i, tid) for i, tid in enumerate(thread_ids)])

    threads_with_new: list[str] = []
    for tid, msgs in results:
        if not msgs:
            continue
        message_ids = [m["message_id"] for m in msgs if m.get("message_id")]
        if not message_ids:
            continue
        try:
            placeholders = ",".join(["%s"] * len(message_ids))
            async with pool.acquire() as conn:
                async with conn.cursor() as cur:
                    await cur.execute(
                        f"SELECT entity_id FROM wa_events WHERE entity_id IN ({placeholders})",
                        message_ids,
                    )
                    stored = {r[0] for r in await cur.fetchall()}
            if any(m.get("message_id") not in stored for m in msgs):
                threads_with_new.append(tid)
        except Exception as e:
            print(f"[gmail-poll] dedup check failed for {tid}: {e}", flush=True)

    if not threads_with_new:
        print(f"[gmail-poll] no new replies in {len(thread_ids)} known threads", flush=True)
        return

    print(f"[gmail-poll] {len(threads_with_new)} thread(s) have new replies — processing", flush=True)
    await _run_fetch_emails(
        _apply_and_save_summary_ref,
        _silent=True,
        _thread_ids_override=threads_with_new,
    )


async def _gmail_poll_loop() -> None:
    """
    Every GMAIL_POLL_INTERVAL seconds:
    Pass 1 — re-check all known thread IDs for new replies (any subject).
    Pass 2 — search for brand-new threads matching EMAIL_SUBJECT_FILTER.
    Both run concurrently. Dedup inside _process_batch prevents double-storing.
    """
    global _gmail_poll_running
    poll_interval = getattr(cfg, "GMAIL_POLL_INTERVAL", 300)
    while True:
        if _fetch_email_state.get("running"):
            print("[gmail-poll] skipping — manual fetch in progress", flush=True)
        elif _gmail_poll_running:
            print("[gmail-poll] skipping — previous poll still running", flush=True)
        else:
            _gmail_poll_running = True
            try:
                print("[gmail-poll] starting (known threads + broad SH query)", flush=True)
                await asyncio.gather(
                    _poll_known_threads(),
                    _run_fetch_emails(
                        _apply_and_save_summary_ref,
                        _silent=True,
                    ),
                    return_exceptions=True,
                )
            except Exception as e:
                print(f"[gmail-poll] error: {e}", flush=True)
            finally:
                _gmail_poll_running = False
        await asyncio.sleep(poll_interval)


async def _initial_fetch_if_empty(apply_and_save_summary_fn) -> None:
    """On startup, do a full historical fetch if the DB has no email events yet."""
    try:
        pool = await get_pool()
        async with pool.acquire() as conn:
            async with conn.cursor() as cur:
                await cur.execute(
                    "SELECT COUNT(*) FROM wa_events WHERE event_source = 'email' LIMIT 1"
                )
                row = await cur.fetchone()
                count = row[0] if row else 0
        if count == 0:
            print("[email] no emails in DB — running initial full fetch", flush=True)
            await _run_fetch_emails(apply_and_save_summary_fn, _apply_date_cutoff=False, _silent=True)
            print("[email] initial full fetch complete", flush=True)
        else:
            print(f"[email] {count} emails already in DB — skipping initial full fetch", flush=True)
    except Exception as e:
        print(f"[email] initial fetch check failed: {e}", flush=True)


async def _gmail_watch_renew_loop() -> None:
    """Register Gmail Pub/Sub watch on startup, then renew every 6 days (watch expires after 7)."""
    import httpx as _httpx
    import asyncio as _aio

    _SIX_DAYS = 6 * 24 * 60 * 60

    async def _do_watch() -> None:
        topic = getattr(cfg, "GMAIL_PUBSUB_TOPIC", "")
        if not topic:
            print("[gmail-watch-renew] GMAIL_PUBSUB_TOPIC not set — skipping", flush=True)
            return
        try:
            loop = _aio.get_running_loop()
            access_token = await loop.run_in_executor(None, _get_valid_token)
            headers = {"Authorization": f"Bearer {access_token}", "Content-Type": "application/json"}
            async with _httpx.AsyncClient(timeout=30) as client:
                resp = await client.post(
                    "https://gmail.googleapis.com/gmail/v1/users/me/watch",
                    headers=headers,
                    json={"topicName": topic, "labelIds": ["INBOX"]},
                )
            if resp.status_code == 200:
                result = resp.json()
                expiry_ms = int(result.get("expiration", 0))
                expiry_dt = datetime.fromtimestamp(expiry_ms / 1000, tz=timezone.utc).isoformat()
                print(f"[gmail-watch-renew] watch registered. expires={expiry_dt}", flush=True)
            else:
                print(f"[gmail-watch-renew] registration failed: {resp.status_code} {resp.text}", flush=True)
        except Exception as e:
            print(f"[gmail-watch-renew] error: {e}", flush=True)

    # Register immediately on startup so a fresh server start always has an active watch
    await _do_watch()

    while True:
        await asyncio.sleep(_SIX_DAYS)
        await _do_watch()


def start_background_tasks(apply_and_save_summary_fn, generate_summary_for_shipment_fn=None,
                           generate_seller_summary_fn=None, summarize_batch_fn=None) -> None:
    global _apply_and_save_summary_ref, _generate_summary_for_shipment_ref
    global _generate_seller_summary_ref, _summarize_batch_ref
    _apply_and_save_summary_ref = apply_and_save_summary_fn
    _generate_summary_for_shipment_ref = generate_summary_for_shipment_fn
    _generate_seller_summary_ref = generate_seller_summary_fn
    _summarize_batch_ref = summarize_batch_fn
    asyncio.create_task(_source_decay_loop())
    asyncio.create_task(_gmail_watch_renew_loop())
    # Polling replaced by Gmail Pub/Sub push (see /api/gmail/pubsub webhook below).
    # Uncomment the line below to revert to polling if Pub/Sub is not working.
    # asyncio.create_task(_gmail_poll_loop())
    # Initial fetch disabled — use the "Fetch Emails" button instead.
    # Running OCR on startup blocks the event loop before the HTTP server is ready.
    # asyncio.create_task(_initial_fetch_if_empty(apply_and_save_summary_fn))
    print("[email] decay loop + watch auto-renew started (Pub/Sub push mode)", flush=True)


def register_email_routes(app: FastAPI, apply_and_save_summary_fn) -> None:

    @app.get("/api/email-events")
    async def email_events(request: Request):
        queue: asyncio.Queue = asyncio.Queue(maxsize=100)
        _sse_subscribers.add(queue)

        async def _stream():
            try:
                yield "data: {\"type\":\"connected\"}\n\n"
                while True:
                    if await request.is_disconnected():
                        break
                    try:
                        data = await asyncio.wait_for(queue.get(), timeout=30)
                        yield f"data: {data}\n\n"
                    except asyncio.TimeoutError:
                        yield ": heartbeat\n\n"
            finally:
                _sse_subscribers.discard(queue)

        return StreamingResponse(
            _stream(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    @app.post("/api/fetch-emails")
    async def fetch_emails_start(request: Request, background_tasks: BackgroundTasks) -> dict:
        if _fetch_email_state.get("running"):
            return JSONResponse({"error": "already running"}, status_code=409)
        body = {}
        try:
            body = await request.json()
        except Exception:
            pass
        shipment_id = body.get("shipment_id") or None
        background_tasks.add_task(
            _run_fetch_emails,
            apply_and_save_summary_fn,
            shipment_id,        # shipment_id
            None,               # _newer_than_override
            False,              # _silent
            None,               # _thread_ids_override
            False,              # _apply_date_cutoff — manual fetch gets ALL emails, no date cutoff
        )
        _fetch_email_state.update({
            "running": True, "progress": 0,
            "phase": "fetching",
            "total": 0, "fetched": 0,
            "processed": 0, "emails_stored": 0,
            "error": None,
        })
        return {"status": "started", "shipment_id": shipment_id}

    @app.get("/api/fetch-emails/status")
    async def fetch_emails_status() -> dict:
        return _fetch_email_state

    @app.post("/api/gmail/pubsub")
    async def gmail_pubsub_push(request: Request, background_tasks: BackgroundTasks) -> dict:
        """
        Gmail Pub/Sub push endpoint.

        Google sends a POST here whenever a new message arrives in the watched mailbox.
        The payload contains a base64-encoded Gmail historyId. We decode it to get the
        affected thread ID and trigger the existing fetch pipeline for just that thread.

        Setup (run once):
          1. Create a Pub/Sub topic:  gcloud pubsub topics create gmail-push
          2. Grant Gmail publish rights:
               gcloud pubsub topics add-iam-policy-binding gmail-push \
                 --member=serviceAccount:gmail-api-push@system.gserviceaccount.com \
                 --role=roles/pubsub.publisher
          3. Create a push subscription pointing to this endpoint:
               gcloud pubsub subscriptions create gmail-push-sub \
                 --topic=gmail-push \
                 --push-endpoint=https://<your-public-host>/api/gmail/pubsub \
                 --ack-deadline=60
          4. Call POST /api/gmail/watch to register the Gmail watch.
             Gmail watches expire after ~7 days — re-call /api/gmail/watch weekly
             (or set up a cron to hit it automatically).

        Alternatively, hit POST /api/gmail/watch — it prints the watch expiry so you know
        when to renew.
        """
        import base64 as _b64

        try:
            body = await request.json()
        except Exception:
            return {"status": "ignored", "reason": "invalid json"}

        message = body.get("message", {})
        encoded = message.get("data", "")
        if not encoded:
            return {"status": "ignored", "reason": "no data"}

        try:
            decoded = _b64.b64decode(encoded + "==").decode("utf-8")
            import json as _json
            notification = _json.loads(decoded)
        except Exception as e:
            print(f"[pubsub] failed to decode notification: {e}", flush=True)
            return {"status": "error", "reason": str(e)}

        email_address = notification.get("emailAddress", "")
        history_id = notification.get("historyId")
        print(f"[pubsub] notification for {email_address} historyId={history_id}", flush=True)

        if not history_id:
            return {"status": "ignored", "reason": "no historyId"}

        # Use Gmail History API to get only the thread IDs that changed since last historyId.
        # This is instant — no subject search, no pagination over thousands of threads.
        import asyncio as _aio
        import httpx as _httpx

        try:
            loop = _aio.get_running_loop()
            access_token = await loop.run_in_executor(None, _get_valid_token)
            headers = {"Authorization": f"Bearer {access_token}"}

            # Read last known historyId from a simple in-memory store (reset on restart)
            last_id = _pubsub_last_history_id.get("id")
            params = {"historyTypes": "messageAdded"}
            if last_id:
                params["startHistoryId"] = last_id
            else:
                params["startHistoryId"] = history_id  # fallback: use current notification's id

            async with _httpx.AsyncClient(timeout=30) as client:
                resp = await client.get(
                    "https://gmail.googleapis.com/gmail/v1/users/me/history",
                    headers=headers,
                    params=params,
                )

            # Update stored historyId for next notification
            _pubsub_last_history_id["id"] = str(history_id)

            if resp.status_code != 200:
                print(f"[pubsub] history API error {resp.status_code} — falling back to known-thread poll", flush=True)
                background_tasks.add_task(_poll_known_threads)
                return {"status": "ok", "fallback": "known-thread-poll"}

            data = resp.json()
            thread_ids: set[str] = set()
            for record in data.get("history", []):
                for added in record.get("messagesAdded", []):
                    msg = added.get("message", {})
                    label_ids = msg.get("labelIds", [])
                    # Skip drafts — Gmail fires pubsub on every auto-save keystroke
                    if "DRAFT" in label_ids:
                        print("[pubsub] skipping draft message", flush=True)
                        continue
                    # Only process messages in INBOX or SENT (ignore Spam, Trash, etc.)
                    if not any(l in label_ids for l in ("INBOX", "SENT")):
                        print(f"[pubsub] skipping message with labels {label_ids}", flush=True)
                        continue
                    tid = msg.get("threadId")
                    if tid:
                        thread_ids.add(tid)

            if not thread_ids:
                print("[pubsub] no new threads in history — nothing to do", flush=True)
                return {"status": "ok", "new_threads": 0}

            print(f"[pubsub] {len(thread_ids)} new/updated thread(s) — processing", flush=True)
            if not _fetch_email_state.get("running"):
                background_tasks.add_task(
                    _run_fetch_emails,
                    _apply_and_save_summary_ref,
                    None,                   # shipment_id
                    None,                   # _newer_than_override
                    True,                   # _silent
                    list(thread_ids),       # _thread_ids_override — only these threads
                    False,                  # _apply_date_cutoff
                )
            else:
                print("[pubsub] fetch already running — skipping", flush=True)

        except Exception as e:
            print(f"[pubsub] error resolving history: {e}", flush=True)
            background_tasks.add_task(_poll_known_threads)

        return {"status": "ok"}

    @app.post("/api/gmail/watch")
    async def gmail_watch(request: Request) -> dict:
        """
        Register (or renew) a Gmail push watch.

        Body (JSON, all optional):
          topic_name: full Pub/Sub topic resource name
                      e.g. "projects/my-project/topics/gmail-push"
                      Defaults to GMAIL_PUBSUB_TOPIC from config_<APP_ENV>.yaml.

        Gmail watches expire after ~7 days. Call this endpoint weekly to renew.
        Returns the watch expiry timestamp.
        """
        import asyncio as _aio

        body = {}
        try:
            body = await request.json()
        except Exception:
            pass

        topic_name = (
            body.get("topic_name")
            or getattr(cfg, "GMAIL_PUBSUB_TOPIC", "")
        )
        if not topic_name:
            return JSONResponse(
                {"error": "topic_name required — pass in body or set GMAIL_PUBSUB_TOPIC in config_<APP_ENV>.yaml"},
                status_code=400,
            )

        loop = _aio.get_running_loop()
        access_token = await loop.run_in_executor(None, _get_valid_token)
        headers = {"Authorization": f"Bearer {access_token}", "Content-Type": "application/json"}

        import httpx as _httpx
        async with _httpx.AsyncClient(timeout=30) as client:
            resp = await client.post(
                "https://gmail.googleapis.com/gmail/v1/users/me/watch",
                headers=headers,
                json={
                    "topicName": topic_name,
                    "labelIds": ["INBOX"],
                },
            )

        if resp.status_code != 200:
            print(f"[gmail-watch] failed: {resp.status_code} {resp.text}", flush=True)
            return JSONResponse({"error": resp.text, "status_code": resp.status_code}, status_code=502)

        result = resp.json()
        expiry_ms = int(result.get("expiration", 0))
        expiry_dt = datetime.fromtimestamp(expiry_ms / 1000, tz=timezone.utc).isoformat()
        print(f"[gmail-watch] watch registered. historyId={result.get('historyId')} expires={expiry_dt}", flush=True)
        return {"status": "ok", "history_id": result.get("historyId"), "expires": expiry_dt}

    @app.post("/api/source-sync")
    async def source_sync() -> dict:
        pool = await get_pool()
        updated = []
        try:
            async with pool.acquire() as conn:
                async with conn.cursor() as cur:
                    configured_slugs = getattr(cfg, "EMAIL_ENTITY_SLUGS", [])
                    if configured_slugs:
                        placeholders = ",".join(["%s"] * len(configured_slugs))
                        await cur.execute(f"SELECT id FROM entity_types WHERE slug IN ({placeholders})", configured_slugs)
                    else:
                        await cur.execute("SELECT id FROM entity_types WHERE slug LIKE '%email%' OR slug LIKE '%shipment%'")
                    id_rows = await cur.fetchall()
                    email_type_ids = [r[0] for r in id_rows]
                    if email_type_ids:
                        placeholders = ",".join(["%s"] * len(email_type_ids))
                        await cur.execute(f"""
                            SELECT s.id, s.status,
                                   DATEDIFF(NOW(), MAX(e.created_at)) AS age_days
                            FROM channels s
                            JOIN wa_events e ON CAST(e.seller_id AS UNSIGNED) = s.id
                            WHERE s.external_ref IS NOT NULL AND s.entity_type_id IN ({placeholders})
                            GROUP BY s.id, s.status
                        """, email_type_ids)
                    else:
                        await cur.execute("SELECT 1 WHERE 0")
                    rows = await cur.fetchall()
                    for seller_id, current_source, age_days in rows:
                        new_source = _classify_source_from_age(age_days or 0)
                        if new_source != current_source:
                            await cur.execute(
                                "UPDATE channels SET status = %s WHERE id = %s",
                                (new_source, seller_id),
                            )
                            updated.append(seller_id)
                            _sse_broadcast("source_changed", {"seller_id": seller_id, "source": new_source})
                await conn.commit()
        except Exception as e:
            print(f"[source-sync] error: {e}", flush=True)
        return {"updated": updated}
