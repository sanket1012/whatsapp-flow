"""Incremental document → transaction linker.

Called at the end of the OCR path in both WhatsApp and email ingest. Given
a freshly-inserted `wa_event_documents` row with its extracted keys, either
attaches it to an existing active `transactions` row for that seller, or
creates a new one.

Tiers (first hit wins):
  1. Exact key match on {invoice_number, vehicle_number, ewb_number, sh_id}
     against active transactions where anchor_ts <= received_at.
  2. Heuristic: same material and anchor within 72h of received_at.
  3. Create new transaction anchored on the strongest key present.

Concurrency: per-seller asyncio.Lock so two docs from the same seller can't
both create duplicate transactions for the same invoice in the same tick.
"""
from __future__ import annotations
import asyncio
import json
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional

import aiomysql

from mysql_storage import get_pool


def _normalise(s) -> Optional[str]:
    if s is None:
        return None
    # Drop spaces/hyphens/dots/slashes so "DL-1-MA-1745" == "DL1MA 1745".
    s = re.sub(r"[^0-9A-Z]", "", str(s).upper())
    return s or None


_seller_locks: dict[int, asyncio.Lock] = {}


def _seller_lock(seller_id: int) -> asyncio.Lock:
    lock = _seller_locks.get(seller_id)
    if lock is None:
        lock = asyncio.Lock()
        _seller_locks[seller_id] = lock
    return lock


def _txn_keys(row: dict) -> dict[str, set[str]]:
    """Extract normalised keys from a transactions row (JSON columns parsed)."""
    inv = {_normalise(row.get("invoice_number"))}
    veh = {_normalise(row.get("vehicle_number"))}
    ewb = set()
    sh  = {_normalise(row.get("sh_id"))}
    for col, bucket in (("sh_ids", sh), ("vehicle_numbers", veh)):
        raw = row.get(col)
        if raw:
            try:
                arr = json.loads(raw) if isinstance(raw, str) else raw
                if isinstance(arr, list):
                    for v in arr:
                        n = _normalise(v)
                        if n:
                            bucket.add(n)
            except (ValueError, TypeError):
                pass
    return {
        "inv": {v for v in inv if v},
        "veh": {v for v in veh if v},
        "ewb": {v for v in ewb if v},
        "sh":  {v for v in sh  if v},
    }


# Only sellers under these entity slugs get transactions. Internal /
# transporter / product / travel / epr / etc. groups are chat-only.
_TXN_ELIGIBLE_ENTITY_SLUGS = {"marketplace-seller", "marketplace-buyer"}


async def _seller_is_txn_eligible(seller_id: int) -> bool:
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """SELECT et.slug
                     FROM channels s LEFT JOIN entity_types et
                       ON et.id = s.entity_type_id
                    WHERE s.id = %s LIMIT 1""",
                (seller_id,),
            )
            row = await cur.fetchone()
    if not row:
        return False
    return (row[0] or "") in _TXN_ELIGIBLE_ENTITY_SLUGS


async def link_document(
    seller_id: int,
    event_id: int,
    doc_id: int,
    extracted: dict,
    received_at: datetime,
) -> tuple[str, str]:
    """Link a document to a transaction. Returns (transaction_id, action).

    action ∈ {"matched", "heuristic", "created", "skipped"}.
    Sets wa_event_documents.transaction_id and updates the transaction's
    documents / message_ids / grouping_signals JSON. Skipped when the
    seller's entity slug is not in _TXN_ELIGIBLE_ENTITY_SLUGS.
    """
    if not await _seller_is_txn_eligible(int(seller_id)):
        return ("", "skipped")
    # transactions.anchor_ts is naive UTC; an aware received_at can't be compared with it (tier 2).
    if received_at.tzinfo is not None:
        received_at = received_at.astimezone(timezone.utc).replace(tzinfo=None)
    inv = _normalise(extracted.get("invoice_number"))
    veh = _normalise(extracted.get("vehicle_number"))
    ewb = _normalise(extracted.get("ewb_number"))
    sh  = _normalise(extracted.get("sh_id"))
    mat = _normalise(extracted.get("material"))
    doc_keys = {"inv": {inv} if inv else set(),
                "veh": {veh} if veh else set(),
                "ewb": {ewb} if ewb else set(),
                "sh":  {sh}  if sh  else set()}

    pool = await get_pool()

    async with _seller_lock(int(seller_id)):
        async with pool.acquire() as conn:
            async with conn.cursor(aiomysql.DictCursor) as cur:
                # Fetch active candidate transactions, oldest first (to bias
                # toward stable historical clusters), for anchor_ts <= received_at.
                await cur.execute(
                    """SELECT transaction_id, invoice_number, sh_id, sh_ids,
                              vehicle_number, vehicle_numbers, material,
                              anchor_ts, message_ids, grouping_signals
                         FROM transactions
                        WHERE seller_id = %s
                          AND status = 'active'
                          AND lifecycle_stage NOT IN ('completed','settled','cancelled')
                          AND anchor_ts <= %s
                        ORDER BY anchor_ts DESC""",
                    (seller_id, received_at),
                )
                candidates = await cur.fetchall()

                # Tier 1 — exact key match
                for txn in candidates:
                    tk = _txn_keys(txn)
                    if (doc_keys["inv"] & tk["inv"]
                        or doc_keys["veh"] & tk["veh"]
                        or doc_keys["ewb"] & tk["ewb"]
                        or doc_keys["sh"]  & tk["sh"]):
                        await _attach(conn, cur, txn["transaction_id"],
                                      doc_id, event_id, extracted)
                        return txn["transaction_id"], "matched"

                # Tier 2 — heuristic: same material, anchor within 72h.
                # ONLY fires when the doc has NO distinguishing key. If the doc
                # carries sh_id/invoice/ewb but doesn't match any active txn,
                # it belongs in its own new transaction — don't let material
                # + recency vacuum it into an unrelated cluster.
                has_hard_key = bool(doc_keys["inv"] or doc_keys["sh"] or doc_keys["ewb"])
                if mat and not has_hard_key:
                    window_start = received_at - timedelta(hours=72)
                    for txn in candidates:
                        tmat = _normalise(txn.get("material"))
                        if tmat == mat and txn["anchor_ts"] >= window_start:
                            await _attach(conn, cur, txn["transaction_id"],
                                          doc_id, event_id, extracted,
                                          heuristic=True)
                            return txn["transaction_id"], "heuristic"

                # Tier 3 — create new
                txn_id = uuid.uuid4().hex[:16]
                anchor_type = ("invoice" if inv else "sh_id" if sh
                               else "vehicle" if veh else "ewb" if ewb
                               else "orphan")
                anchor_val = inv or sh or veh or ewb
                grouping = {
                    "anchor": anchor_type,  
                    "anchor_value": anchor_val,
                    "confidence": "key" if anchor_val else "orphan",
                }
                await cur.execute(
                    """INSERT INTO transactions
                       (transaction_id, seller_id, transaction_category,
                        invoice_number, sh_id, sh_ids, vehicle_number,
                        vehicle_numbers, material, status, lifecycle_stage,
                        grouping_signals, message_ids,
                        created_at, anchor_ts)
                       VALUES (%s, %s, 'scrap',
                               %s, %s, %s, %s,
                               %s, %s, 'active', 'documents',
                               %s, %s,
                               %s, %s)""",
                    (
                        txn_id, seller_id,
                        inv, sh,
                        json.dumps([sh]) if sh else None,
                        veh,
                        json.dumps([veh]) if veh else None,
                        mat,
                        json.dumps(grouping),
                        json.dumps([event_id]),
                        received_at.strftime("%Y-%m-%d %H:%M:%S"),
                        received_at,
                    ),
                )
                await cur.execute(
                    "UPDATE wa_event_documents SET transaction_id = %s WHERE id = %s",
                    (txn_id, doc_id),
                )
                await conn.commit()
                return txn_id, "created"


async def _attach(conn, cur, txn_id: str, doc_id: int, event_id: int,
                  extracted: dict, heuristic: bool = False) -> None:
    """Append doc_id + event_id to txn's JSON columns, merge any new keys,
    stamp wa_event_documents.transaction_id."""
    inv = _normalise(extracted.get("invoice_number"))
    veh = _normalise(extracted.get("vehicle_number"))
    sh  = _normalise(extracted.get("sh_id"))

    await cur.execute(
        """SELECT message_ids, sh_ids, vehicle_numbers,
                  invoice_number, sh_id, vehicle_number, grouping_signals
             FROM transactions WHERE transaction_id = %s FOR UPDATE""",
        (txn_id,),
    )
    row = await cur.fetchone()
    if not row:
        return

    def _load(v):
        if not v:
            return []
        try: return json.loads(v) if isinstance(v, str) else v
        except (ValueError, TypeError): return []

    msgs = _load(row["message_ids"]) or []
    sh_ids = _load(row["sh_ids"]) or []
    veh_nums = _load(row["vehicle_numbers"]) or []
    grouping = _load(row["grouping_signals"]) or {}

    if event_id not in msgs:
        msgs.append(event_id)
    if sh and sh not in [_normalise(x) for x in sh_ids]:
        sh_ids.append(sh)
    if veh and veh not in [_normalise(x) for x in veh_nums]:
        veh_nums.append(veh)

    updates = {
        "message_ids": json.dumps(msgs),
        "sh_ids": json.dumps(sh_ids) if sh_ids else None,
        "vehicle_numbers": json.dumps(veh_nums) if veh_nums else None,
    }
    # Backfill primary scalar columns if they were empty.
    if inv and not row["invoice_number"]:
        updates["invoice_number"] = inv
    if sh and not row["sh_id"]:
        updates["sh_id"] = sh
    if veh and not row["vehicle_number"]:
        updates["vehicle_number"] = veh
    if heuristic:
        grouping.setdefault("attached_by", [])
        entry = {"doc_id": doc_id, "confidence": "heuristic",
                 "matched_on": ["material", "recency"]}
        grouping["attached_by"].append(entry)
        updates["grouping_signals"] = json.dumps(grouping)

    set_clause = ", ".join(f"{k} = %s" for k in updates)
    await cur.execute(
        f"UPDATE transactions SET {set_clause} WHERE transaction_id = %s",
        (*updates.values(), txn_id),
    )
    await cur.execute(
        "UPDATE wa_event_documents SET transaction_id = %s WHERE id = %s",
        (txn_id, doc_id),
    )
    await conn.commit()
