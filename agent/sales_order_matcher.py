"""Sales order (SO) suggestion for document clusters in seller groups.

The marketplace creates the SO before the seller group shares documents, so a
seller cluster is scored against the seller's open SOs (marketplace.mp_sales_order)
created between 10 days before and 1 day after the cluster's first document.
Called from shipment_matcher.refresh_cluster for seller groups only; buyer groups
never reach this module. The result goes to recommended_sales_order_id in
marketplace.mp_shipment_ocr_documents (a JSON list, best pick first); its breakdown is
kept in transactions.suggestion_signals.sales_order. No columns of our own.

Score: weighted sum of four signals, each 0..1:
  buyer          0.40  the SO buyer's business name (parties) found in the documents' text
                       (same fuzzy name match as the shipment matcher)
  material       0.25  SO item HSN code in the text, or SO item material word overlap
  quantity       0.20  1 at 0 % difference from a document weight, 0 at 10 %; 0.5 when the
                       document is smaller (one truck of a multi-truck SO); 0 when larger
  drop location  0.15  1 when the SO drop pincode is in the text, 0.5 when only the city is

Decision:
  best score < 0.40 -> no SO suggestion
  one best SO       -> that SO, confidence = score
  several tied      -> all of them, ordered: the SO of the cluster's suggested shipment
                       first, then the newest created before the documents, then newest first
"""
from __future__ import annotations

import json
import re
from datetime import datetime, timedelta
from typing import Optional

import config as cfg

_IST = timedelta(hours=5, minutes=30)    # mp_sales_order.created_date is IST; wa_events.created_at is UTC
_WINDOW_BEFORE = timedelta(days=10)      # SO created up to 10 days before the first document
_WINDOW_AFTER = timedelta(days=1)        # ... or up to 1 day after it
_CLOSED_STATUSES = {"CLOSED", "REJECTED", "CANCELLED", "CANCELLATION_REQUESTED",
                    "COMPLETED", "FULFILLED", "DELIVERED"}
_WEIGHTS = {"buyer": 0.40, "material": 0.25, "quantity": 0.20, "location": 0.15}
_MIN_SCORE = 0.40
_QTY_ZERO_AT = 0.10
_PART_QTY = 0.5                          # document smaller than the SO: one truck of several


def _quantity_signal(doc_qtys: list[float], so_qty: Optional[float]) -> float:
    """1 at 0 % difference -> 0 at 10 %; else 0.5 if a document fits inside the SO, else 0.
    An SO quantity under 100 is also tried as tonnes."""
    if not so_qty or not doc_qtys:
        return 0.0
    targets = [so_qty] + ([so_qty * 1000] if so_qty < 100 else [])
    best = 0.0
    for q in doc_qtys:
        for t in targets:
            d = abs(q - t) / t
            if d <= _QTY_ZERO_AT:
                best = max(best, 1 - d / _QTY_ZERO_AT)
            elif q < t:
                best = max(best, _PART_QTY)
    return best


def _location_signal(text_words: str, pincode: Optional[str], city: Optional[str]) -> float:
    pin = re.sub(r"\D", "", str(pincode or ""))
    if len(pin) == 6 and f" {pin} " in text_words:
        return 1.0
    from shipment_matcher import _words
    c = _words(city).strip()
    if len(c) >= 3 and f" {c} " in text_words:
        return 0.5
    return 0.0


def _material_signal(text_words: str, cluster_materials: set, names: set, hsns: set) -> float:
    from shipment_matcher import _material_words
    for h in hsns:
        h = re.sub(r"\D", "", str(h or ""))
        if len(h) >= 4 and f" {h} " in text_words:
            return 1.0
    for n in names:
        if _material_words(n) & cluster_materials:
            return 1.0
    return 0.0


def score_sales_orders(cluster: dict, sos: list[dict], shipment_so_ids: Optional[set] = None) -> dict:
    """Pure decision. cluster: {first_doc_at (UTC), qtys, text_words, materials}.
    sos: one dict per SO {so_id, buyer_name, created_date (IST), quantity, item_names, hsns,
    pincode, city}. shipment_so_ids: SOs of the cluster's suggested shipments (tie-break).
    Returns {sales_order_ids, confidence, signals}."""
    from shipment_matcher import name_similarity
    first = cluster["first_doc_at"]
    runs: dict = {}
    names: dict = {}
    cands = []
    for so in sos:
        bname = so.get("buyer_name")
        if bname not in names:
            names[bname] = name_similarity(bname, cluster["text_words"], runs) if bname else 0.0
        parts = {
            "buyer": names[bname],
            "material": _material_signal(cluster["text_words"], cluster["materials"],
                                         so.get("item_names") or set(), so.get("hsns") or set()),
            "quantity": _quantity_signal(cluster["qtys"], so.get("quantity")),
            "location": _location_signal(cluster["text_words"], so.get("pincode"), so.get("city")),
        }
        delta = (so["created_date"] - _IST - first).total_seconds()
        cands.append({
            "sales_order_id": so["so_id"],
            "score": round(sum(_WEIGHTS[k] * v for k, v in parts.items()), 2),
            **{k: round(v, 2) for k, v in parts.items()},
            "buyer_name": bname,
            "hours_from_first_doc": round(delta / 3600, 1),
            "_delta": delta,
        })
    ranked = sorted(cands, key=lambda c: (-c["score"], abs(c["_delta"])))
    signals: dict = {
        "first_doc_at_utc": first.isoformat(sep=" "),
        "candidates": [{k: v for k, v in c.items() if not k.startswith("_")} for c in ranked[:10]],
    }

    def result(ids, confidence, outcome):
        signals["result"] = outcome
        if ids:
            signals["sales_order_ids"] = ids
        return {"sales_order_ids": ids, "confidence": confidence, "signals": signals}

    if not sos:
        return result([], None, "no_candidates")
    top = ranked[0]["score"]
    if top < _MIN_SCORE:
        return result([], None, "no_match")
    best = [c for c in ranked if c["score"] == top]
    if len(best) == 1:
        return result([best[0]["sales_order_id"]], top, "scored")
    shipment_so_ids = shipment_so_ids or set()
    before = [c for c in best if c["_delta"] <= 0]
    newest_before = max(before, key=lambda c: c["_delta"]) if before else None
    ordered = sorted(best, key=lambda c: (c["sales_order_id"] not in shipment_so_ids,
                                          c is not newest_before, -c["_delta"]))
    signals["tiebreak"] = {"shipment_sales_orders": sorted(shipment_so_ids & {c["sales_order_id"] for c in best})}
    return result([c["sales_order_id"] for c in ordered], top, "tie")


async def _candidate_sales_orders(seller_ids: list[str], first_doc_at: datetime) -> list[dict]:
    """The sellers' open SOs created in the window, one dict per SO (items aggregated)."""
    from marketplace_doc_sync import _get_mp_pool
    ids = [int(s) for s in seller_ids if str(s).strip().isdigit()]
    if not ids:
        return []
    lo = first_doc_at + _IST - _WINDOW_BEFORE
    hi = first_doc_at + _IST + _WINDOW_AFTER
    pool = await _get_mp_pool()
    async with pool.acquire() as conn, conn.cursor() as cur:
        await cur.execute(
            f"""SELECT so.id, so.buyer_id, so.status, so.created_date, so.shipping_address_id,
                       soi.quantity, it.name, it.hsn
                  FROM mp_sales_order so
                  LEFT JOIN mp_sales_order_items soi ON soi.sales_order_id = so.id
                  LEFT JOIN item it ON it.id = soi.item_id
                 WHERE so.seller_id IN ({', '.join(['%s'] * len(ids))})
                   AND so.created_date BETWEEN %s AND %s""",
            (*ids, lo, hi),
        )
        rows = await cur.fetchall()
    sos: dict = {}
    for so_id, buyer_id, status, created, addr_id, qty, item_name, hsn in rows:
        if (status or "").strip().upper() in _CLOSED_STATUSES:
            continue
        so = sos.setdefault(so_id, {"so_id": so_id, "buyer_id": buyer_id, "created_date": created,
                                    "address_id": addr_id, "quantity": 0.0, "item_names": set(),
                                    "hsns": set(), "pincode": None, "city": None, "buyer_name": None})
        if qty is not None:
            so["quantity"] += float(qty)
        if item_name:
            so["item_names"].add(item_name)
        if hsn:
            so["hsns"].add(hsn)
    for so in sos.values():
        so["quantity"] = so["quantity"] or None
    return list(sos.values())


async def _add_drop_addresses(sos: list[dict]) -> None:
    """Drop city / pincode: mp_sales_order.shipping_address_id -> stakeholders.customer_address.
    Without access the location signal is simply 0."""
    addr_ids = sorted({so["address_id"] for so in sos if so.get("address_id")})
    if not addr_ids:
        return
    from marketplace_doc_sync import _get_mp_pool
    try:
        pool = await _get_mp_pool()
        async with pool.acquire() as conn, conn.cursor() as cur:
            await cur.execute(
                f"""SELECT id, city, zip_code FROM stakeholders.customer_address
                     WHERE id IN ({', '.join(['%s'] * len(addr_ids))})""",
                tuple(addr_ids),
            )
            found = {r[0]: (r[1], r[2]) for r in await cur.fetchall()}
    except Exception as e:
        print(f"[so-matcher] drop addresses unavailable: {e}")
        return
    for so in sos:
        so["city"], so["pincode"] = found.get(so.get("address_id"), (None, None))


async def _add_buyer_names(cur, sos: list[dict], source: str) -> None:
    """SO buyer names. mp_sales_order.buyer_id is the marketplace's recycler id, not the
    stakeholders id: mp_recycler_details.id = buyer_id -> party_id = customer_details.id.
    First source that has a name:
      1. stakeholders.customer_details.business_name for that party_id
      2. our parties (buyer) for that party_id (when stakeholders isn't readable)
      3. the buyer_name the marketplace pushed with one of the SO's shipments
    Without a name the buyer signal is 0 for that SO."""
    from marketplace_doc_sync import _get_mp_pool
    pool = await _get_mp_pool()
    ids = sorted({int(so["buyer_id"]) for so in sos if str(so.get("buyer_id") or "").strip().isdigit()})
    party: dict = {}  # recycler id -> (party_id, name)
    if ids:
        ph = ", ".join(["%s"] * len(ids))
        async with pool.acquire() as conn, conn.cursor() as mcur:
            try:
                await mcur.execute(
                    f"""SELECT rd.id, rd.party_id, cd.business_name
                          FROM mp_recycler_details rd
                          LEFT JOIN stakeholders.customer_details cd ON cd.id = rd.party_id
                         WHERE rd.id IN ({ph})""", tuple(ids))
            except Exception as e:  # no access to stakeholders: party ids only, names from our parties
                print(f"[so-matcher] stakeholders.customer_details unavailable: {e}")
                await mcur.execute(f"SELECT id, party_id, NULL FROM mp_recycler_details WHERE id IN ({ph})", tuple(ids))
            party = {r[0]: (r[1], r[2]) for r in await mcur.fetchall()}
    for so in sos:
        so["buyer_party_id"], so["buyer_name"] = party.get(so.get("buyer_id"), (None, None))
    pids = sorted({so["buyer_party_id"] for so in sos if so["buyer_party_id"] and not so["buyer_name"]})
    if pids:
        await cur.execute(
            f"""SELECT party_id, business_name FROM parties
                 WHERE party_type = 'buyer' AND source = %s AND party_id IN ({', '.join(['%s'] * len(pids))})""",
            (source, *pids),
        )
        by_pid = {r["party_id"]: r["business_name"] for r in await cur.fetchall()}
        for so in sos:
            if not so["buyer_name"]:
                so["buyer_name"] = by_pid.get(so["buyer_party_id"])
    missing = [so["so_id"] for so in sos if not so.get("buyer_name")]
    if not missing:
        return
    async with pool.acquire() as conn, conn.cursor() as mcur:
        await mcur.execute(
            f"SELECT id, sales_order_id FROM mp_shipment WHERE sales_order_id IN ({', '.join(['%s'] * len(missing))})",
            tuple(missing),
        )
        ship_so = {r[0]: r[1] for r in await mcur.fetchall()}
    if not ship_so:
        return
    await cur.execute(
        f"""SELECT shipment_id, buyer_name FROM marketplace_shipments
             WHERE buyer_name IS NOT NULL AND shipment_id IN ({', '.join(['%s'] * len(ship_so))})""",
        tuple(ship_so),
    )
    so_name = {ship_so[r["shipment_id"]]: r["buyer_name"] for r in await cur.fetchall()}
    for so in sos:
        if not so.get("buyer_name"):
            so["buyer_name"] = so_name.get(so["so_id"])


async def _shipment_sales_orders(shipment_ids: list[str]) -> set:
    """SOs of the given shipments (mp_shipment.sales_order_id)."""
    if not shipment_ids:
        return set()
    from marketplace_doc_sync import _get_mp_pool
    pool = await _get_mp_pool()
    async with pool.acquire() as conn, conn.cursor() as cur:
        await cur.execute(
            f"SELECT sales_order_id FROM mp_shipment WHERE id IN ({', '.join(['%s'] * len(shipment_ids))})",
            tuple(shipment_ids),
        )
        return {r[0] for r in await cur.fetchall() if r[0]}


async def decide(cur, cluster: dict, seller_ids: list[str], source: str,
                 shipment_ids: list[str]) -> Optional[dict]:
    """Score one seller cluster against its open SOs. None when the marketplace DB is not configured."""
    if not cfg.MARKETPLACE_DB_HOST:
        return None
    sos = await _candidate_sales_orders(seller_ids, cluster["first_doc_at"])
    if sos:
        await _add_drop_addresses(sos)
        await _add_buyer_names(cur, sos, source)
    shipment_sos = await _shipment_sales_orders(shipment_ids)
    return score_sales_orders(cluster, sos, shipment_sos)


async def write_marketplace(docs: list[dict], so_ids: list[str]) -> int:
    """Set recommended_sales_order_id (JSON list text, best pick first; NULL for none) on the
    cluster's marketplace rows. Skips rows a person confirmed and rows already holding the value.
    recommendation_confidence belongs to the shipment suggestion and is not touched."""
    urls = [d["file_url"] for d in docs if d["file_url"]]
    if not urls or not cfg.MARKETPLACE_DB_HOST:
        return 0
    from marketplace_doc_sync import _TABLE, _get_mp_pool
    value = json.dumps(so_ids) if so_ids else None
    pool = await _get_mp_pool()
    async with pool.acquire() as conn, conn.cursor() as cur:
        await cur.execute(
            f"""UPDATE {_TABLE} SET recommended_sales_order_id = %s
                 WHERE file_url IN ({', '.join(['%s'] * len(urls))})
                   AND confirmed_shipment_id IS NULL
                   AND NOT (recommended_sales_order_id <=> %s)""",
            (value, *urls, value),
        )
        return cur.rowcount
