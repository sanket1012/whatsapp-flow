"""Write processed documents into the marketplace team's table
`marketplace.mp_shipment_ocr_documents` (separate MySQL host).

Called after a document has been stored and linked to a transaction. Runs as a
background task: failures are logged and never affect ingest. Disabled when
MARKETPLACE_DB_HOST is empty.

We fill 15 of their columns. `confirmed_shipment_id`, `updated_at`,
`updated_by` and `is_tagged` belong to the marketplace side and are never
written. Their table has no key for our document, so rows are matched on
`file_url`: the document's copy in the marketplace's bucket
(wa_event_documents.marketplace_file_url), else our S3 URL.
`recommended_shipment_id` is a JSON list: every tied shipment, best pick first.
"""
from __future__ import annotations

import asyncio
import json
import re
from decimal import Decimal
from typing import Optional

import aiomysql

import config as cfg
from mysql_storage import get_pool

_TABLE = "mp_shipment_ocr_documents"

# Only shipment-related groups are sent. Internal / transporter / product
# groups are chat-only.
_SYNC_ENTITY_SLUGS = {"marketplace-seller", "marketplace-buyer", "marketplace-shipment"}

_mp_pool: Optional[aiomysql.Pool] = None
_mp_pool_lock = asyncio.Lock()
_pending: set[asyncio.Task] = set()


async def _get_mp_pool() -> aiomysql.Pool:
    global _mp_pool
    if _mp_pool is None:
        async with _mp_pool_lock:
            if _mp_pool is None:
                _mp_pool = await aiomysql.create_pool(
                    host=cfg.MARKETPLACE_DB_HOST,
                    port=cfg.MARKETPLACE_DB_PORT,
                    user=cfg.MARKETPLACE_DB_USER,
                    password=cfg.MARKETPLACE_DB_PASSWORD,
                    db=cfg.MARKETPLACE_DB_NAME,
                    charset="utf8mb4",
                    autocommit=True,
                    minsize=1,
                    maxsize=3,
                    connect_timeout=5,
                )
    return _mp_pool


def _num(v):
    return float(v) if isinstance(v, Decimal) else v


def _as_bigint(v) -> Optional[int]:
    """Their seller_id/buyer_id are bigint; only pass values that are integers."""
    if v is None:
        return None
    s = str(v).strip()
    return int(s) if s.isdigit() else None


def recommended_ids(suggested: Optional[str], signals) -> list[str]:
    """A cluster's suggested shipments: all tied ones, best pick first
    (suggestion_signals.shipment_ids), else the single suggestion."""
    try:
        ids = (json.loads(signals) if isinstance(signals, str) else signals or {}).get("shipment_ids")
    except (TypeError, ValueError, AttributeError):
        ids = None
    if ids:
        return ids
    suggested = (suggested or "").strip()
    return [suggested] if suggested else []


def _recommendation(doc: dict) -> tuple[Optional[str], Optional[float]]:
    """The cluster's shipment suggestion (shipment_matcher) as a JSON list. Documents carry no SH number."""
    ids = recommended_ids(doc.get("txn_suggested_shipment_id"), doc.get("txn_suggestion_signals"))
    if ids and doc.get("txn_suggestion_confidence") is not None:
        return json.dumps(ids), float(doc["txn_suggestion_confidence"])
    return None, None


def _fallback_ocr_fields(doc: dict) -> dict:
    """Used when the full Gemini field map isn't available (e.g. cached replays)."""
    fields = {
        "invoice_number":   doc.get("invoice_number"),
        "eway_bill_number": doc.get("ewb_number"),
        "vehicle_number":   doc.get("vehicle_number"),
        "material_name":    doc.get("material"),
        "quantity_kg":      _num(doc.get("quantity_kg")),
        "rate_per_kg_inr":  _num(doc.get("rate_per_kg")),
        "total_amount_inr": _num(doc.get("total_amount")),
        "sh_id":            doc.get("sh_id"),
        "document_date":    doc.get("doc_date"),
    }
    return {k: v for k, v in fields.items() if v not in (None, "")}


async def _load_doc(doc_id: int) -> Optional[dict]:
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute(
                """SELECT d.id, d.filename, d.mimetype, d.file_size, d.doc_type, d.s3_url,
                          COALESCE(d.marketplace_file_url, d.s3_url) AS file_url,
                          d.sh_id, d.invoice_number, d.ewb_number, d.vehicle_number,
                          d.material, d.quantity_kg, d.rate_per_kg, d.total_amount,
                          d.doc_date, d.ocr_content, d.raw_text, d.transaction_id,
                          e.created_at, e.seller_id, e.actor_role, e.event_source,
                          (SELECT MIN(p.party_id) FROM channel_parties cp JOIN parties p ON p.id = cp.party_ref
                            WHERE cp.channel_id = e.seller_id AND p.party_type = 'seller') AS seller_party_id,
                          (SELECT MIN(p.party_id) FROM channel_parties cp JOIN parties p ON p.id = cp.party_ref
                            WHERE cp.channel_id = e.seller_id AND p.party_type = 'buyer') AS buyer_party_id,
                          et.slug AS entity_slug,
                          t.suggested_shipment_id AS txn_suggested_shipment_id,
                          t.suggestion_confidence AS txn_suggestion_confidence,
                          t.suggestion_signals AS txn_suggestion_signals
                     FROM wa_event_documents d
                     JOIN wa_events e ON e.id = d.event_id
                     JOIN channels s ON s.id = e.seller_id
                     LEFT JOIN entity_types et ON et.id = s.entity_type_id
                     LEFT JOIN transactions t ON t.transaction_id = d.transaction_id
                    WHERE d.id = %s""",
                (doc_id,),
            )
            return await cur.fetchone()


# Our doc_type (snake_case from the current prompt, Title Case on older rows)
# -> the marketplace enum. Types not in the enum are sent as upper snake case.
_MP_DOC_TYPES = {
    "truck_photo_front": "TRUCK_FRONT_PHOTO",
    "truck_photo_back": "TRUCK_BACK_PHOTO",
    "weighbridge_empty": "EMPTY_WEIGHTBRIDGE",
    "weighbridge_slip_empty": "EMPTY_WEIGHTBRIDGE",
    "weighbridge_full": "FULL_WEIGHBRIDGE",
    "weighbridge_slip_full": "FULL_WEIGHBRIDGE",
    "lr_copy": "LR_COPY",
    "seller_invoice": "SELLER_INVOICE",
    "invoice": "SELLER_INVOICE",
    "sales_invoice": "SELLER_INVOICE",
    "eway_bill": "SELLER_EWAY_BILL",
    "e_way_bill": "SELLER_EWAY_BILL",
    "gate_entry_pass": "GATE_ENTRY_PASS",
    "goods_delivery_note": "GOODS_DELIVERY_NOTE",
    "purchase_order": "ERP_PURCHASE_ORDER",
    "erp_purchase_order": "ERP_PURCHASE_ORDER",
    "debit_note": "DEBIT_NOTE",
    "payment_advice": "PAYMENT_ADVICE",
    "payment_receipt": "PAYMENT_RECEIPT",
    "pod": "SELLER_POD",
    "seller_pod": "SELLER_POD",
    "qc_report": "QC_REPORT",
}


def _mp_doc_type(doc_type: Optional[str]) -> Optional[str]:
    key = re.sub(r"[^a-z0-9]+", "_", (doc_type or "").lower()).strip("_")
    return _MP_DOC_TYPES.get(key) or key.upper() or None


def _build_row(doc: dict, ocr_fields: Optional[dict], sender_phone: Optional[str]) -> dict:
    slug = doc.get("entity_slug") or ""
    is_email = slug.startswith("marketplace-shipment") or (doc.get("event_source") or "").lower() == "email"

    shipment_id, confidence = _recommendation(doc)

    # Parties: the stakeholders parties linked to the channel (channel_parties).
    seller_id = _as_bigint(doc.get("seller_party_id"))
    buyer_id = _as_bigint(doc.get("buyer_party_id"))

    if slug == "marketplace-buyer":
        sent_by = "buyer_poc"
    elif (doc.get("actor_role") or "") == "seller":
        sent_by = "seller_poc"
    else:
        sent_by = None

    phone = None
    if not is_email and sender_phone:
        digits = re.sub(r"\D", "", sender_phone)
        phone = digits[:20] or None

    return {
        "file_url": doc["file_url"],
        "file_name": (doc.get("filename") or "")[:255] or None,
        "file_size": doc.get("file_size"),
        "mime_type": (doc.get("mimetype") or "")[:128] or None,
        "doc_type": _mp_doc_type(doc.get("doc_type")),
        "ocr_fields": json.dumps(ocr_fields if ocr_fields else _fallback_ocr_fields(doc), ensure_ascii=False, default=str),
        "seller_id": seller_id,
        "buyer_id": buyer_id,
        "document_cluster_id": doc.get("transaction_id"),
        "recommended_shipment_id": shipment_id,
        "recommendation_confidence": confidence,
        "mobile_number": phone,
        "sent_by": sent_by,
        "channel": "email" if is_email else "whatsapp",
        "sent_at": doc.get("created_at"),
    }


async def sync_document(doc_id: int, link_action: Optional[str] = None,
                        ocr_fields: Optional[dict] = None,
                        sender_phone: Optional[str] = None) -> Optional[str]:
    """Insert or update one document row. Returns 'inserted' / 'updated' / None (skipped)."""
    doc = await _load_doc(int(doc_id))
    if not doc:
        return None
    if (doc.get("entity_slug") or "") not in _SYNC_ENTITY_SLUGS:
        return None
    if not doc.get("file_url"):
        print(f"[marketplace-sync] doc={doc_id} skipped: no s3_url")
        return None

    row = _build_row(doc, ocr_fields, sender_phone)
    cols = list(row.keys())
    pool = await _get_mp_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(f"SELECT id FROM {_TABLE} WHERE file_url = %s LIMIT 1", (row["file_url"],))
            existing = await cur.fetchone()
            if existing:
                set_clause = ", ".join(f"{c} = %s" for c in cols if c != "file_url")
                await cur.execute(
                    f"UPDATE {_TABLE} SET {set_clause} WHERE id = %s",
                    (*[row[c] for c in cols if c != "file_url"], existing[0]),
                )
                return "updated"
            await cur.execute(
                f"INSERT INTO {_TABLE} ({', '.join(cols)}) VALUES ({', '.join(['%s'] * len(cols))})",
                tuple(row[c] for c in cols),
            )
            return "inserted"


async def update_cluster(doc_id: int, link_action: Optional[str] = None) -> bool:
    """After a later (re)link: update only the cluster id and shipment
    recommendation on an already-synced row. Returns True if a row was updated."""
    if not cfg.MARKETPLACE_DB_HOST:
        return False
    doc = await _load_doc(int(doc_id))
    if not doc or not doc.get("file_url"):
        return False
    shipment_id, confidence = _recommendation(doc)
    pool = await _get_mp_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(f"SELECT document_cluster_id FROM {_TABLE} WHERE file_url = %s LIMIT 1", (doc["file_url"],))
            prev = await cur.fetchone()
            await cur.execute(
                f"""UPDATE {_TABLE} SET document_cluster_id = %s,
                           recommended_shipment_id = %s, recommendation_confidence = %s
                     WHERE file_url = %s AND confirmed_shipment_id IS NULL""",
                (doc.get("transaction_id"), shipment_id, confidence, doc["file_url"]),
            )
            updated = cur.rowcount > 0
    await _refresh_suggestion(doc_id)
    if prev and prev[0] and prev[0] != doc.get("transaction_id"):
        await _refresh_suggestion(None, cluster_id=prev[0])
    return updated


async def _refresh_suggestion(doc_id: Optional[int], cluster_id: Optional[str] = None) -> None:
    """Re-score the shipment suggestion of a document's cluster (buyer groups only)."""
    try:
        import shipment_matcher
        coro = (shipment_matcher.refresh_cluster(cluster_id) if cluster_id
                else shipment_matcher.refresh_for_doc(int(doc_id)))
        await asyncio.wait_for(coro, timeout=30)
    except Exception as e:
        print(f"[shipment-matcher] doc={doc_id} cluster={cluster_id} failed: {e}")


async def _sync_safe(doc_id: int, link_action, ocr_fields, sender_phone) -> None:
    if cfg.MARKETPLACE_DB_HOST:
        try:
            result = await asyncio.wait_for(
                sync_document(doc_id, link_action, ocr_fields, sender_phone), timeout=20,
            )
            if result:
                print(f"[marketplace-sync] doc={doc_id} {result}")
        except Exception as e:
            print(f"[marketplace-sync] doc={doc_id} failed: {e}")
    # Same task, after the row is written, so the sync can't overwrite the suggestion.
    await _refresh_suggestion(doc_id)


def schedule_document_sync(doc_id: int, link_action: Optional[str] = None,
                           ocr_fields: Optional[dict] = None,
                           sender_phone: Optional[str] = None) -> None:
    """Fire-and-forget. Safe to call from any async ingest path."""
    task = asyncio.create_task(_sync_safe(doc_id, link_action, ocr_fields, sender_phone))
    _pending.add(task)
    task.add_done_callback(_pending.discard)
