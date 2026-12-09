"""Marketplace shipment inbound receiver.

Endpoint: POST /api/marketplace/shipment  (registered from main.py)

The marketplace portal calls this whenever a shipment is created/updated.
We UPSERT into marketplace_shipments so the linker's Tier 1.5 lookup and
future shipment-suggestion features have authoritative reference data.

Behaviour is purely additive: the app works fully even if this endpoint is
never called. Failures here never affect WhatsApp/email ingest.
"""
from __future__ import annotations
import json
from typing import Optional

import aiomysql
from fastapi import HTTPException, Request

from mysql_storage import get_pool


def _to_kg(payload: dict) -> Optional[float]:
    """Accept quantity as either quantity_kg or quantity_mt; normalise to kg."""
    if payload.get("quantity_kg") is not None:
        try:
            return float(payload["quantity_kg"])
        except (TypeError, ValueError):
            return None
    if payload.get("quantity_mt") is not None:
        try:
            return float(payload["quantity_mt"]) * 1000.0
        except (TypeError, ValueError):
            return None
    return None


def _norm(s) -> Optional[str]:
    if s is None:
        return None
    v = str(s).strip()
    return v.lower() if v else None


async def _resolve_seller_id(cur, seller_id_mp: Optional[str],
                             seller_name: Optional[str]) -> Optional[int]:
    """Return our internal sellers.id (= channels.id) or None. Resolution priority:
    1. The channel linked to the stakeholders seller party with this id (live first).
    2. Case-insensitive exact name match, only if unique.
    Never fuzzy — silent wrong matches are worse than leaving it NULL.
    """
    if seller_id_mp and str(seller_id_mp).strip().isdigit():
        await cur.execute(
            """SELECT cp.channel_id
                 FROM channel_parties cp
                 JOIN parties p ON p.id = cp.party_ref
                 LEFT JOIN channels c ON c.id = cp.channel_id
                WHERE p.party_type = 'seller' AND p.party_id = %s
                ORDER BY (c.status = 'live') DESC, cp.linked_at DESC
                LIMIT 1""",
            (int(str(seller_id_mp).strip()),),
        )
        row = await cur.fetchone()
        if row:
            return int(row[0])
    if seller_name:
        await cur.execute(
            "SELECT id FROM channels WHERE LOWER(name) = LOWER(%s)",
            (seller_name.strip(),),
        )
        rows = await cur.fetchall()
        if len(rows) == 1:
            return int(rows[0][0])
    return None


async def receive_shipment(request: Request) -> dict:
    """Handler for POST /api/marketplace/shipment.

    Public endpoint — no authentication. The marketplace portal pushes
    shipment metadata here whenever a shipment is created/updated.

    Body: {
      shipment_id       (str, required),
      seller_id / seller_id_mp   (str, optional),
      seller_name       (str, required),
      buyer_id  / buyer_id_mp    (str, optional),
      buyer_name        (str, required),
      vehicle_number    (str, optional),
      material          (str, required),
      quantity_kg | quantity_mt  (number, required — one of),
      status            (str, optional, default 'active')
    }
    """
    try:
        payload = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="invalid JSON body")
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="body must be a JSON object")

    shipment_id  = (payload.get("shipment_id") or "").strip()
    seller_name  = (payload.get("seller_name") or "").strip() or None
    buyer_name   = (payload.get("buyer_name")  or "").strip() or None
    material     = (payload.get("material")    or "").strip() or None
    if not shipment_id:
        raise HTTPException(status_code=400, detail="shipment_id required")
    if not seller_name:
        raise HTTPException(status_code=400, detail="seller_name required")
    if not buyer_name:
        raise HTTPException(status_code=400, detail="buyer_name required")
    if not material:
        raise HTTPException(status_code=400, detail="material required")

    quantity_kg  = _to_kg(payload)
    if quantity_kg is None:
        raise HTTPException(status_code=400, detail="quantity_kg or quantity_mt required")

    # Accept either the natural `seller_id`/`buyer_id` OR the more explicit
    # `_mp` variants. Both are stored in the *_mp columns since they represent
    # the marketplace side's IDs, not ours.
    seller_id_mp = (str(payload.get("seller_id") or payload.get("seller_id_mp") or "")).strip() or None
    buyer_id_mp  = (str(payload.get("buyer_id")  or payload.get("buyer_id_mp")  or "")).strip() or None
    vehicle      = (payload.get("vehicle_number") or "").strip() or None
    status       = (payload.get("status") or "active").strip() or "active"
    material_norm = _norm(material)

    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            matched_seller_id = await _resolve_seller_id(cur, seller_id_mp, seller_name)

            await cur.execute(
                """INSERT INTO marketplace_shipments
                   (shipment_id, seller_id_mp, seller_id, seller_name,
                    buyer_id_mp, buyer_name, vehicle_number,
                    material, material_norm, quantity_kg, status, raw_payload)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                   ON DUPLICATE KEY UPDATE
                     seller_id_mp   = VALUES(seller_id_mp),
                     seller_id      = VALUES(seller_id),
                     seller_name    = VALUES(seller_name),
                     buyer_id_mp    = VALUES(buyer_id_mp),
                     buyer_name     = VALUES(buyer_name),
                     vehicle_number = VALUES(vehicle_number),
                     material       = VALUES(material),
                     material_norm  = VALUES(material_norm),
                     quantity_kg    = VALUES(quantity_kg),
                     status         = VALUES(status),
                     raw_payload    = VALUES(raw_payload)""",
                (
                    shipment_id, seller_id_mp, matched_seller_id, seller_name,
                    buyer_id_mp, buyer_name, vehicle,
                    material, material_norm, quantity_kg, status,
                    json.dumps(payload, ensure_ascii=False),
                ),
            )
            await conn.commit()

    # Re-score the buyer group's document clusters against this shipment (background).
    from shipment_matcher import schedule_refresh_for_shipment
    schedule_refresh_for_shipment(shipment_id)

    return {
        "status": "ok",
        "shipment_id": shipment_id,
        "matched_seller_id": matched_seller_id,
        "quantity_kg": quantity_kg,
    }
