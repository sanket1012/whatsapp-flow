"""Shipment suggestion for document clusters in buyer groups.

WhatsApp documents rarely carry an SH number. For a buyer group, a document
cluster (one `transactions` row) is scored against the shipments the marketplace
pushed (`marketplace_shipments`); the best one is recorded on the cluster and
written as recommended_shipment_id to the cluster's documents in
marketplace.mp_shipment_ocr_documents (rows a person already confirmed are left alone).

Candidates: shipments whose buyer_id_mp is a buyer party linked to the channel
(parties of the marketplace's environment, MARKETPLACE_ENV), not cancelled or completed
(status from the marketplace's own mp_shipment table),
received between 15 days before and 2 days after the cluster's first document.

Score: every candidate gets a weighted sum of four signals, each 0..1
(similarity = 1 - normalised edit distance, counted from 0.80 up):
  vehicle      0.60  plate similarity (normalised, OCR digit fixes on Indian plates)
  quantity     0.20  1 at 0 % difference from a document's weight, 0 at 10 %
                     (debit/credit/payment documents excluded)
  seller name  0.15  best similarity of the shipment's seller name (legal suffixes dropped,
                     spaces ignored) to a run of words in the documents' text
  material     0.05  material word overlap

Decision:
  SH number in the cluster's documents  -> not handled here (marketplace_doc_sync)
  best score >= 0.15, one shipment      -> that shipment, confidence = score
  several shipments share the best score -> tie-break:
    1. a shipment that already has the same document (type + number) confirmed
       by a person wins                  -> max(score, 0.85) (score and all of them if several do)
    2. otherwise drop shipments that already have a different document of the
       same type confirmed; all the rest are suggested -> score, best pick first:
       the newest shipment created before the documents (else the newest in the window)
  recommended_shipment_id in the marketplace table is the JSON list of suggested shipments.

Seller groups (entity slug marketplace-seller) get the same logic with the parties swapped
(_PROFILES): candidates are the seller's shipments (seller_id_mp; a shipment without a
seller id counts when its seller_name matches), the buyer's name is the name signal,
received between 15 days before and 7 days after the first document, and a shipment is
fully tagged with SELLER_INVOICE + SELLER_EWAY_BILL confirmed. They also get a sales
order suggestion (sales_order_matcher), written to recommended_sales_order_id in the
marketplace table; its breakdown is kept in suggestion_signals.sales_order.

Triggers: a document is synced or relinked (refresh_for_doc), a document is moved
between clusters (schedule_refresh_after_move), a shipment is received
(refresh_for_shipment), backfill:  python shipment_matcher.py [--dry-run] [--channel ID]
"""
from __future__ import annotations

import argparse
import asyncio
import json
import re
import sys
from datetime import datetime, timedelta
from pathlib import Path
from typing import Optional

import aiomysql

sys.path.insert(0, str(Path(__file__).parent))
import config as cfg
from mysql_storage import get_pool

_IST = timedelta(hours=5, minutes=30)  # marketplace_shipments.received_at is IST; wa_events.created_at is UTC
_WINDOW_BEFORE = timedelta(days=15)    # shipment received up to 15 days before the first document
_WINDOW_AFTER = timedelta(days=2)      # ... or up to 2 days after it
_CLOSED_STATUSES = {"cancelled", "canceled", "rejected", "completed", "order_completed", "closed", "delivered"}
_REQUIRED_TAGS = {"FULL_WEIGHBRIDGE", "GOODS_DELIVERY_NOTE"}  # all tagged -> shipment no longer a candidate
_SOURCES = {"prod": "stakeholders", "stage": "stakeholders_stage"}

# Per group type. Buyer groups: the buyer's shipments, the seller's name is a signal.
# Seller groups: the seller's shipments, the buyer's name is the signal.
_PROFILES = {
    "marketplace-buyer": {
        "party_type": "buyer", "party_col": "buyer_id_mp", "name_field": "seller_name",
        "before": _WINDOW_BEFORE, "after": _WINDOW_AFTER, "required_tags": _REQUIRED_TAGS,
        "name_fallback": False, "sales_orders": False,
    },
    "marketplace-seller": {
        "party_type": "seller", "party_col": "seller_id_mp", "name_field": "buyer_name",
        "before": timedelta(days=15), "after": timedelta(days=7),
        "required_tags": {"SELLER_INVOICE", "SELLER_EWAY_BILL"},
        "name_fallback": True, "sales_orders": True,
    },
}

_WEIGHTS = {"vehicle": 0.60, "quantity": 0.20, "seller_name": 0.15, "buyer_name": 0.15, "material": 0.05}
_MIN_SCORE = 0.15               # best score below this -> no suggestion
_QTY_ZERO_AT = 0.10             # quantity signal falls from 1 (same weight) to 0 at 10 % difference
_MIN_SIMILARITY = 0.80          # plate / seller name similarity below this counts as 0
_SAME_DOC_CONFIDENCE = 0.85     # tie-break: the same document is already confirmed to it

# Document weights from these types are deductions or money, not the load.
_NON_LOAD_DOC_TYPES = {"debit_note", "credit_note", "payment_advice", "payment_receipt"}
_LEGAL_SUFFIX_WORDS = {"PVT", "PRIVATE", "LTD", "LIMITED", "LLP", "CO", "COMPANY", "CORP",
                       "CORPORATION", "INC", "OPC"}
_GENERIC_MATERIAL_WORDS = {"SCRAP", "MATERIAL", "WASTE", "AND", "THE", "OF"}

# Indian plate: state (2 letters), RTO (1-2 digits), series (0-3 letters), number (4 digits).
# OCR confuses I/1, O/0, Z/2, S/5, B/8 — fix them by position so both sides compare equal.
_PLATE_RE = re.compile(r"^([A-Z]{2})([0-9IOZSB]{1,2})([A-Z0-9]{0,3}?)([0-9IOZSB]{4})$")
_TO_DIGIT = str.maketrans("IOZSB", "10258")
_TO_LETTER = str.maketrans("10258", "IOZSB")

_cluster_locks: dict[str, asyncio.Lock] = {}
_pending: set[asyncio.Task] = set()
_background = asyncio.Semaphore(1)  # background refreshes run one at a time


def _source() -> str:
    env = str(cfg.MARKETPLACE_ENV or "").strip().lower()
    if env not in _SOURCES:
        raise ValueError(f"MARKETPLACE_ENV must be one of {sorted(_SOURCES)}, got {cfg.MARKETPLACE_ENV!r}")
    return _SOURCES[env]


def canonical_plate(v) -> Optional[str]:
    n = re.sub(r"[^0-9A-Z]", "", str(v or "").upper())
    if not re.search(r"[0-9]", n):  # empty, "NA", "N/A", ...
        return None
    m = _PLATE_RE.match(n)
    if not m:
        return n
    state, rto, series, num = m.groups()
    return (state + rto.translate(_TO_DIGIT).zfill(2) + series.translate(_TO_LETTER)
            + num.translate(_TO_DIGIT))


def _words(text) -> str:
    return " " + " ".join(re.sub(r"[^A-Z0-9 ]", " ", str(text or "").upper()).split()) + " "


def _name_phrases(name) -> set[str]:
    """The company name as phrases to look for: without M/S / THE and legal-form
    suffixes, and with single-letter initials joined ("K K S LEAD" -> "KKS LEAD")."""
    words = _words(name).split()
    if words[:2] == ["M", "S"]:
        words = words[2:]
    while words and words[0] in ("MS", "THE"):
        words = words[1:]
    while words and words[-1] in _LEGAL_SUFFIX_WORDS:
        words = words[:-1]
    squeezed: list[str] = []
    initials = ""
    for w in words:
        if len(w) == 1 and w.isalpha():
            initials += w
            continue
        if initials:
            squeezed.append(initials)
            initials = ""
        squeezed.append(w)
    if initials:
        squeezed.append(initials)
    phrases = {" ".join(words), " ".join(squeezed)}
    return {p for p in phrases if len(p.replace(" ", "")) >= 4}


def similarity(a: str, b: str) -> float:
    """1 - normalised edit distance; 0.0 below _MIN_SIMILARITY (stops as soon as it can't reach it)."""
    n = max(len(a), len(b))
    if not n:
        return 0.0
    limit = int((1 - _MIN_SIMILARITY) * n + 1e-9)  # most edits that still reach _MIN_SIMILARITY
    if abs(len(a) - len(b)) > limit:
        return 0.0
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        if min(cur) > limit:
            return 0.0
        prev = cur
    return 1 - prev[-1] / n if prev[-1] <= limit else 0.0


def name_similarity(name: Optional[str], text_words: str, runs: dict) -> float:
    """Best similarity between the company name (spaces ignored) and a run of one word fewer
    to one word more in the documents' text, so OCR typos and merged words still count.
    runs: per-cluster cache {word count: set of joined runs}."""
    words = text_words.split()
    best = 0.0
    for p in _name_phrases(name):
        target, n = p.replace(" ", ""), len(p.split())
        for k in range(max(1, n - 1), n + 2):
            if k not in runs:
                runs[k] = {"".join(words[i:i + k]) for i in range(len(words) - k + 1)}
            for run in runs[k]:
                best = max(best, similarity(target, run))
    return best


def _same_company(a: Optional[str], b: Optional[str]) -> bool:
    """Two company names match (spaces ignored, legal suffixes dropped, >= _MIN_SIMILARITY)."""
    pa = {p.replace(" ", "") for p in _name_phrases(a)}
    pb = {p.replace(" ", "") for p in _name_phrases(b)}
    return any(similarity(x, y) > 0 for x in pa for y in pb)


def _material_words(text) -> set[str]:
    return {w for w in _words(text).split() if len(w) >= 3 and w not in _GENERIC_MATERIAL_WORDS}


def quantity_diff(doc_qtys: list[float], shipment_kg: Optional[float]) -> Optional[float]:
    """Smallest relative difference between a document weight (kg) and the shipment
    quantity. A shipment quantity under 100 is also tried as tonnes (sent as MT)."""
    if not shipment_kg:
        return None
    targets = [shipment_kg] + ([shipment_kg * 1000] if shipment_kg < 100 else [])
    best = None
    for q in doc_qtys:
        for t in targets:
            d = abs(q - t) / t
            best = d if best is None or d < best else best
    return best


def _doc_number(v) -> Optional[str]:
    n = re.sub(r"[^0-9A-Z]", "", str(v or "").upper())
    return n or None


def _tiebreak(pool: list[dict], doc_keys: set, tags: dict, score: float) -> tuple[list[dict], Optional[float], str, dict]:
    """Narrow candidates sharing the best score using what people already confirmed. Returns the
    shipments still tied, best pick first, then newest first.
    doc_keys: {(marketplace doc type, document number)} of the cluster's documents.
    tags: {shipment_id: [(marketplace doc type, document number), ...]} confirmed by people."""
    types = {t for t, _ in doc_keys}
    newest = lambda cs: max(cs, key=lambda c: c["_delta"])
    pick_first = lambda cs, pick: [pick] + sorted((c for c in cs if c is not pick), key=lambda c: -c["_delta"])
    same = [c for c in pool
            if any(n and (t, n) in doc_keys for t, n in tags.get(c["shipment_id"], []))]
    info = {"pool": [c["shipment_id"] for c in pool],
            "same_document_confirmed": [c["shipment_id"] for c in same]}
    if same:
        conf = max(score, _SAME_DOC_CONFIDENCE) if len(same) == 1 else score
        return pick_first(same, newest(same)), conf, "same_document_confirmed", info
    excluded = [c["shipment_id"] for c in pool
                if any(t in types for t, _ in tags.get(c["shipment_id"], []))]
    info["excluded_similar_document"] = excluded
    rest = [c for c in pool if c["shipment_id"] not in excluded]
    if not rest:
        return [], None, "all_have_similar_document", info
    before = [c for c in rest if c["_delta"] <= 0]
    return pick_first(rest, newest(before or rest)), score, "latest_without_similar_document", info


def score_cluster(cluster: dict, shipments: list[dict], tags: Optional[dict] = None) -> dict:
    """Pure decision. cluster: {first_doc_at (UTC), plates, qtys, text_words, materials, doc_keys}.
    shipments: rows of marketplace_shipments. tags: confirmed documents per shipment (see
    _tiebreak). Returns {shipment_id (best pick), shipment_ids (all tied), confidence, signals}."""
    first = cluster["first_doc_at"]
    name_field = cluster.get("name_field", "seller_name")  # buyer groups: seller_name, seller groups: buyer_name
    runs: dict = {}
    names: dict = {}
    cands = []
    for s in shipments:
        delta = (s["received_at"] - _IST - first).total_seconds()
        plate = canonical_plate(s.get("vehicle_number"))
        qd = quantity_diff(cluster["qtys"], float(s["quantity_kg"]) if s.get("quantity_kg") else None)
        party_name = s.get(name_field)
        if party_name not in names:
            names[party_name] = name_similarity(party_name, cluster["text_words"], runs)
        parts = {
            "vehicle": max((similarity(plate, p) for p in cluster["plates"]), default=0.0) if plate else 0.0,
            "quantity": max(0.0, 1 - qd / _QTY_ZERO_AT) if qd is not None else 0.0,
            name_field: names[party_name],
            "material": 1.0 if _material_words(s.get("material")) & cluster["materials"] else 0.0,
        }
        cands.append({
            "shipment_id": s["shipment_id"],
            "score": round(sum(_WEIGHTS[k] * v for k, v in parts.items()), 2),
            **{k: round(v, 2) for k, v in parts.items()},
            "quantity_diff_pct": round(qd * 100, 1) if qd is not None else None,
            "hours_from_first_doc": round(delta / 3600, 1),
            "_dist": abs(delta), "_delta": delta,
        })

    ranked = sorted(cands, key=lambda c: (-c["score"], c["_dist"]))
    signals: dict = {
        "first_doc_at_utc": first.isoformat(sep=" "),
        "plates": sorted(cluster["plates"]),
        "doc_quantities_kg": cluster["qtys"],
        "candidates": [{k: v for k, v in c.items() if not k.startswith("_")} for c in ranked[:10]],
    }

    def result(shipment_ids, confidence, outcome):
        out = {**signals, "result": outcome}
        if shipment_ids:
            out["chosen"] = shipment_ids[0]
            out["shipment_ids"] = shipment_ids
        return {"shipment_id": shipment_ids[0] if shipment_ids else None, "shipment_ids": shipment_ids,
                "confidence": confidence, "signals": out}

    if not shipments:
        return result([], None, "no_candidates")
    top = ranked[0]["score"]
    if top < _MIN_SCORE:
        return result([], None, "no_match")
    best = [c for c in ranked if c["score"] == top]
    if len(best) == 1:
        return result([best[0]["shipment_id"]], top, "scored")

    picks, confidence, how, info = _tiebreak(best, cluster.get("doc_keys", set()), tags or {}, top)
    signals["tiebreak"] = {"chosen_by": how, **info}
    return result([c["shipment_id"] for c in picks], confidence, f"tie_{how}")


async def _load_cluster(cur, transaction_id: str) -> tuple[str, Optional[dict]]:
    """('ok' | 'out_of_scope' | 'missing', cluster). 'out_of_scope' = not a
    buyer group of the marketplace's environment. The cluster carries its docs whenever
    it exists, so an earlier suggestion can be withdrawn from them."""
    await cur.execute(
        """SELECT t.transaction_id, t.seller_id AS channel_id, t.vehicle_number,
                  t.vehicle_numbers, t.suggested_shipment_id, t.suggestion_confidence,
                  t.suggestion_signals, et.slug
             FROM transactions t
             JOIN channels c ON c.id = t.seller_id
             LEFT JOIN entity_types et ON et.id = c.entity_type_id
            WHERE t.transaction_id = %s""",
        (transaction_id,),
    )
    txn = await cur.fetchone()
    if not txn:
        return "missing", None
    await cur.execute(
        """SELECT d.id, d.doc_type, d.invoice_number, d.vehicle_number, d.quantity_kg, d.material,
                  d.raw_text, d.ocr_content, COALESCE(d.marketplace_file_url, d.s3_url) AS file_url,
                  e.created_at
             FROM wa_event_documents d JOIN wa_events e ON e.id = d.event_id
            WHERE d.transaction_id = %s""",
        (transaction_id,),
    )
    docs = await cur.fetchall()
    from marketplace_doc_sync import recommended_ids
    cluster = {"transaction_id": transaction_id, "channel_id": txn["channel_id"], "docs": docs,
               "prev": (recommended_ids(txn["suggested_shipment_id"], txn["suggestion_signals"]),
                        txn["suggestion_confidence"]),
               "slug": txn["slug"]}
    profile = _PROFILES.get(txn["slug"])
    if not docs or profile is None:
        return "out_of_scope", cluster
    await cur.execute(
        """SELECT p.party_id, p.business_name FROM channel_parties cp JOIN parties p ON p.id = cp.party_ref
            WHERE cp.channel_id = %s AND p.party_type = %s AND p.source = %s""",
        (txn["channel_id"], profile["party_type"], _source()),
    )
    party_rows = await cur.fetchall()
    party_ids = [str(r["party_id"]) for r in party_rows]
    if not party_ids:
        return "out_of_scope", cluster

    plates = {canonical_plate(d["vehicle_number"]) for d in docs} | {canonical_plate(txn["vehicle_number"])}
    try:
        plates |= {canonical_plate(v) for v in json.loads(txn["vehicle_numbers"] or "[]")}
    except (TypeError, ValueError):
        pass
    plates.discard(None)
    load_docs = [d for d in docs
                 if re.sub(r"[^a-z0-9]+", "_", (d["doc_type"] or "").lower()).strip("_") not in _NON_LOAD_DOC_TYPES]
    from marketplace_doc_sync import _mp_doc_type
    cluster.update({
        "doc_keys": {(_mp_doc_type(d["doc_type"]), _doc_number(d["invoice_number"])) for d in docs},
        "profile": profile,
        "name_field": profile["name_field"],
        "party_ids": party_ids,
        "party_names": [r["business_name"] for r in party_rows if r["business_name"]],
        "first_doc_at": min(d["created_at"] for d in docs),
        "plates": plates,
        "qtys": [float(d["quantity_kg"]) for d in load_docs if d["quantity_kg"]],
        "text_words": _words(" ".join(f"{d['raw_text'] or ''} {d['ocr_content'] or ''}" for d in docs)),
        "materials": set().union(*(_material_words(d["material"]) for d in docs)),
    })
    return "ok", cluster


async def _candidate_shipments(cur, cluster: dict) -> list[dict]:
    """Open shipments of the cluster's parties received in the profile's window."""
    profile, parties, first_doc_at = cluster["profile"], cluster["party_ids"], cluster["first_doc_at"]
    lo = first_doc_at + _IST - profile["before"]
    hi = first_doc_at + _IST + profile["after"]
    col = profile["party_col"]  # fixed column name from _PROFILES
    ph = ", ".join(["%s"] * len(parties))
    fallback = f" OR (({col} IS NULL OR {col} = '') AND seller_name IS NOT NULL)" if profile["name_fallback"] else ""
    await cur.execute(
        f"""SELECT shipment_id, seller_name, buyer_name, buyer_id_mp, seller_id_mp, vehicle_number,
                   material, quantity_kg, status, received_at
              FROM marketplace_shipments
             WHERE ({col} IN ({ph}){fallback}) AND received_at BETWEEN %s AND %s""",
        (*parties, lo, hi),
    )
    rows = await cur.fetchall()
    if profile["name_fallback"]:  # no party id on the shipment: keep it only when the name matches
        rows = [s for s in rows if (s[col] or "").strip() in parties
                or any(_same_company(s["seller_name"], n) for n in cluster["party_names"])]
    rows = [s for s in rows if (s["status"] or "").strip().lower() not in _CLOSED_STATUSES]
    closed = await _closed_on_marketplace([s["shipment_id"] for s in rows])
    return [s for s in rows if s["shipment_id"] not in closed]


async def _closed_on_marketplace(shipment_ids: list[str]) -> set[str]:
    """Shipments the marketplace itself marks completed / cancelled (marketplace.mp_shipment)."""
    if not shipment_ids or not cfg.MARKETPLACE_DB_HOST:
        return set()
    from marketplace_doc_sync import _get_mp_pool
    pool = await _get_mp_pool()
    async with pool.acquire() as conn, conn.cursor() as cur:
        await cur.execute(
            f"SELECT id, status FROM mp_shipment WHERE id IN ({', '.join(['%s'] * len(shipment_ids))})",
            tuple(shipment_ids),
        )
        return {sid for sid, status in await cur.fetchall()
                if (status or "").strip().lower() in _CLOSED_STATUSES}


async def _fully_tagged(shipment_ids: list[str], own_urls: set[str], required: set = _REQUIRED_TAGS) -> set[str]:
    """Shipments with every `required` type tagged by people, unless one of the
    cluster's own documents is tagged to it (then it is still this cluster's shipment)."""
    if not shipment_ids or not cfg.MARKETPLACE_DB_HOST:
        return set()
    from marketplace_doc_sync import _TABLE, _get_mp_pool
    pool = await _get_mp_pool()
    async with pool.acquire() as conn, conn.cursor() as cur:
        await cur.execute(
            f"""SELECT confirmed_shipment_id, COALESCE(confirmed_doc_type, doc_type), file_url FROM {_TABLE}
                 WHERE confirmed_shipment_id IN ({', '.join(['%s'] * len(shipment_ids))})""",
            tuple(shipment_ids),
        )
        rows = await cur.fetchall()
    types: dict = {}
    for sid, doc_type, _ in rows:
        types.setdefault(sid, set()).add(doc_type)
    own = {sid for sid, _, url in rows if url in own_urls}
    return {sid for sid, t in types.items() if required <= t and sid not in own}


async def _confirmed_tags(shipment_ids: list[str]) -> dict:
    """{shipment_id: [(marketplace doc type, document number), ...]} that people confirmed."""
    if not shipment_ids or not cfg.MARKETPLACE_DB_HOST:
        return {}
    from marketplace_doc_sync import _TABLE, _get_mp_pool
    pool = await _get_mp_pool()
    async with pool.acquire() as conn, conn.cursor() as cur:
        await cur.execute(
            f"""SELECT confirmed_shipment_id, doc_type, ocr_fields FROM {_TABLE}
                 WHERE confirmed_shipment_id IN ({', '.join(['%s'] * len(shipment_ids))})""",
            tuple(shipment_ids),
        )
        rows = await cur.fetchall()
    tags: dict = {}
    for sid, doc_type, ocr_fields in rows:
        try:
            number = _doc_number((json.loads(ocr_fields or "{}") or {}).get("invoice_number"))
        except (TypeError, ValueError):
            number = None
        tags.setdefault(sid, []).append((doc_type, number))
    return tags


async def _write_marketplace(docs: list[dict], shipment_ids: list[str], confidence: Optional[float],
                             only_if: Optional[tuple] = None) -> int:
    """Set the recommendation (JSON list of shipments) on the cluster's marketplace rows.
    Skips rows a person confirmed. only_if=(shipment_ids, confidence): change only rows
    still holding that value."""
    urls = [d["file_url"] for d in docs if d["file_url"]]
    if not urls or not cfg.MARKETPLACE_DB_HOST:
        return 0
    from marketplace_doc_sync import _TABLE, _get_mp_pool
    value = json.dumps(shipment_ids) if shipment_ids else None
    guard, guard_args = "", ()
    if only_if is not None:
        guard = " AND recommended_shipment_id <=> CAST(%s AS JSON) AND recommendation_confidence <=> %s"
        guard_args = (json.dumps(only_if[0]) if only_if[0] else None, only_if[1])
    pool = await _get_mp_pool()
    async with pool.acquire() as conn, conn.cursor() as cur:
        await cur.execute(
            f"""UPDATE {_TABLE} SET recommended_shipment_id = %s, recommendation_confidence = %s
                 WHERE file_url IN ({', '.join(['%s'] * len(urls))})
                   AND confirmed_shipment_id IS NULL
                   AND NOT (recommended_shipment_id <=> CAST(%s AS JSON)
                            AND recommendation_confidence <=> %s){guard}""",
            (value, confidence, *urls, value, confidence, *guard_args),
        )
        return cur.rowcount


async def refresh_cluster(transaction_id: str, dry_run: bool = False) -> Optional[dict]:
    """Score one cluster and record the result. Returns the decision, or None when the
    cluster is out of scope (an earlier suggestion is then withdrawn)."""
    if not transaction_id:
        return None
    lock = _cluster_locks.setdefault(transaction_id, asyncio.Lock())
    async with lock:
        pool = await get_pool()
        withdraw = None
        so_withdraw = None  # seller clusters only: any SO suggestion on their marketplace rows is cleared
        so = None           # seller clusters only: the SO decision
        async with pool.acquire() as conn, conn.cursor(aiomysql.DictCursor) as cur:
            status, cluster = await _load_cluster(cur, transaction_id)
            if status != "ok":
                is_seller = bool(cluster) and cluster["slug"] == "marketplace-seller"
                if dry_run or not cluster or not (cluster["prev"][0] or is_seller):
                    return None
                if cluster["prev"][0]:
                    await cur.execute(
                        """UPDATE transactions SET suggested_shipment_id = NULL, suggestion_confidence = NULL,
                                  suggestion_signals = %s, suggested_at = UTC_TIMESTAMP()
                            WHERE transaction_id = %s""",
                        (json.dumps({"result": status}), transaction_id),
                    )
                    await conn.commit()
                    withdraw = cluster
                if is_seller:
                    so_withdraw = cluster
            else:
                shipments = await _candidate_shipments(cur, cluster)
                done = await _fully_tagged([sh["shipment_id"] for sh in shipments],
                                           {d["file_url"] for d in cluster["docs"] if d["file_url"]},
                                           cluster["profile"]["required_tags"])
                shipments = [sh for sh in shipments if sh["shipment_id"] not in done]
                tags = await _confirmed_tags([sh["shipment_id"] for sh in shipments])
                decision = score_cluster(cluster, shipments, tags)
                decision["transaction_id"] = transaction_id
                decision["channel_id"] = cluster["channel_id"]
                if cluster["profile"]["sales_orders"]:
                    so = await _decide_sales_order(cur, cluster, decision["shipment_ids"])
                    if so is not None:
                        decision["sales_order"] = so
                        # Kept with the shipment signals for debugging; seller clusters only.
                        decision["signals"]["sales_order"] = {**so["signals"], "confidence": so["confidence"]}
                if dry_run:
                    return decision
                await cur.execute(
                    """UPDATE transactions SET suggested_shipment_id = %s, suggestion_confidence = %s,
                              suggestion_signals = %s, suggested_at = UTC_TIMESTAMP()
                        WHERE transaction_id = %s""",
                    (decision["shipment_id"], decision["confidence"],
                     json.dumps(decision["signals"], default=str), transaction_id),
                )
                await conn.commit()
        if withdraw or so_withdraw:
            if so_withdraw:  # seller cluster: clear shipment, confidence (possibly the SO's) and SO
                await _write_marketplace(so_withdraw["docs"], [], None)
                await _write_marketplace_so(so_withdraw["docs"], [])
            else:
                prev_ids, prev_conf = withdraw["prev"]
                await _write_marketplace(withdraw["docs"], [], None,
                                         only_if=(prev_ids, float(prev_conf) if prev_conf is not None else None))
            return None
        decision["marketplace_rows_updated"] = await _write_marketplace(
            cluster["docs"], decision["shipment_ids"], _shown_confidence(decision, so))
        if so is not None:
            decision["sales_order_rows_updated"] = await _write_marketplace_so(
                cluster["docs"], so["sales_order_ids"])
        return decision


def _shown_confidence(decision: dict, so: Optional[dict]) -> Optional[float]:
    """recommendation_confidence in the marketplace table: the shipment's when a shipment is
    suggested, else the SO's when only a sales order is (seller groups), else None.
    Buyer groups have no SO, so this is the shipment confidence as before."""
    if decision["shipment_ids"]:
        return decision["confidence"]
    if so and so.get("sales_order_ids"):
        return so["confidence"]
    return None


async def _decide_sales_order(cur, cluster: dict, shipment_ids: list[str]) -> Optional[dict]:
    """Seller clusters: the SO decision, or None if it can't be made (e.g. no access to the
    SO tables). Never raises, so a problem here can't affect the shipment suggestion."""
    try:
        from sales_order_matcher import decide
        return await decide(cur, cluster, cluster["party_ids"], _source(), shipment_ids)
    except Exception as e:
        print(f"[shipment-matcher] cluster={cluster['transaction_id']} sales order suggestion failed: {e}")
        return None


async def _write_marketplace_so(docs: list[dict], so_ids: list[str]) -> Optional[int]:
    try:
        from sales_order_matcher import write_marketplace
        return await write_marketplace(docs, so_ids)
    except Exception as e:
        print(f"[shipment-matcher] writing sales order suggestion failed: {e}")
        return None


async def refresh_for_doc(doc_id: int) -> Optional[dict]:
    pool = await get_pool()
    async with pool.acquire() as conn, conn.cursor() as cur:
        await cur.execute("SELECT transaction_id FROM wa_event_documents WHERE id = %s", (doc_id,))
        row = await cur.fetchone()
    return await refresh_cluster(row[0]) if row and row[0] else None


async def refresh_for_shipment(shipment_id: str) -> list[dict]:
    """A shipment arrived or changed: re-score the buyer group's clusters whose first
    document falls in the window around it, and every cluster that suggests it today."""
    pool = await get_pool()
    async with pool.acquire() as conn, conn.cursor() as cur:
        await cur.execute("SELECT transaction_id FROM transactions WHERE suggested_shipment_id = %s", (shipment_id,))
        txns = [r[0] for r in await cur.fetchall()]
        await cur.execute(
            "SELECT buyer_id_mp, received_at FROM marketplace_shipments WHERE shipment_id = %s", (shipment_id,))
        row = await cur.fetchone()
        if row and str(row[0] or "").strip().isdigit():
            received_utc = row[1] - _IST
            await cur.execute(
                """SELECT t.transaction_id, MIN(e.created_at) AS first_doc
                     FROM channel_parties cp
                     JOIN parties p ON p.id = cp.party_ref AND p.party_type = 'buyer' AND p.source = %s
                     JOIN transactions t ON t.seller_id = cp.channel_id
                     JOIN wa_event_documents d ON d.transaction_id = t.transaction_id
                     JOIN wa_events e ON e.id = d.event_id
                    WHERE p.party_id = %s
                    GROUP BY t.transaction_id
                   HAVING first_doc BETWEEN %s AND %s""",
                (_source(), int(str(row[0]).strip()), received_utc - _WINDOW_AFTER, received_utc + _WINDOW_BEFORE),
            )
            txns += [r[0] for r in await cur.fetchall() if r[0] not in txns]
        # Seller groups: the shipment's seller's clusters whose first document falls in the seller window.
        await cur.execute(
            "SELECT seller_id_mp, received_at FROM marketplace_shipments WHERE shipment_id = %s", (shipment_id,))
        srow = await cur.fetchone()
        if srow and str(srow[0] or "").strip().isdigit():
            prof = _PROFILES["marketplace-seller"]
            received_utc = srow[1] - _IST
            await cur.execute(
                """SELECT t.transaction_id, MIN(e.created_at) AS first_doc
                     FROM channel_parties cp
                     JOIN parties p ON p.id = cp.party_ref AND p.party_type = 'seller' AND p.source = %s
                     JOIN channels c ON c.id = cp.channel_id
                     JOIN entity_types et ON et.id = c.entity_type_id AND et.slug = 'marketplace-seller'
                     JOIN transactions t ON t.seller_id = cp.channel_id
                     JOIN wa_event_documents d ON d.transaction_id = t.transaction_id
                     JOIN wa_events e ON e.id = d.event_id
                    WHERE p.party_id = %s
                    GROUP BY t.transaction_id
                   HAVING first_doc BETWEEN %s AND %s""",
                (_source(), int(str(srow[0]).strip()), received_utc - prof["after"], received_utc + prof["before"]),
            )
            txns += [r[0] for r in await cur.fetchall() if r[0] not in txns]
    out = []
    for t in txns:
        try:
            d = await refresh_cluster(t)
        except Exception as e:
            print(f"[shipment-matcher] shipment={shipment_id} cluster={t} failed: {e}")
            continue
        if d:
            out.append(d)
    return out


def _schedule(make_coro, label: str) -> None:
    async def run():
        async with _background:  # timeout starts once it is this task's turn
            try:
                await asyncio.wait_for(make_coro(), timeout=60)
            except Exception as e:
                print(f"[shipment-matcher] {label} failed: {e}")
    task = asyncio.create_task(run())
    _pending.add(task)
    task.add_done_callback(_pending.discard)


def schedule_refresh_for_shipment(shipment_id: str) -> None:
    """Fire-and-forget from the shipment API."""
    _schedule(lambda: refresh_for_shipment(shipment_id), f"shipment={shipment_id}")


def schedule_refresh_after_move(doc_id: int, *transaction_ids: str) -> None:
    """Fire-and-forget after a document was moved between clusters in the UI."""
    async def run():
        from marketplace_doc_sync import update_cluster
        await update_cluster(int(doc_id))   # cluster id + recommendation of the moved doc
        for t in transaction_ids:           # sequential: the per-cluster lock is not re-entrant
            await refresh_cluster(t)
    _schedule(run, f"move doc={doc_id}")


async def backfill(dry_run: bool, channel_id: Optional[int], group: str = "buyer") -> None:
    slugs = {"buyer": ["marketplace-buyer"], "seller": ["marketplace-seller"],
             "all": ["marketplace-buyer", "marketplace-seller"]}[group]
    txns = []
    pool = await get_pool()
    async with pool.acquire() as conn, conn.cursor() as cur:
        for slug in slugs:
            await cur.execute(
                """SELECT DISTINCT t.transaction_id, t.seller_id
                     FROM transactions t
                     JOIN channel_parties cp ON cp.channel_id = t.seller_id
                     JOIN parties p ON p.id = cp.party_ref AND p.party_type = %s AND p.source = %s
                     JOIN channels c ON c.id = t.seller_id
                     JOIN entity_types et ON et.id = c.entity_type_id AND et.slug = %s
                    WHERE %s IS NULL OR t.seller_id = %s
                    ORDER BY t.seller_id, t.transaction_id""",
                (_PROFILES[slug]["party_type"], _source(), slug, channel_id, channel_id),
            )
            txns += await cur.fetchall()
    print(f"env={cfg.MARKETPLACE_ENV} ({_source()}): {len(txns)} {group}-group clusters")
    summary: dict[str, int] = {}
    for txn_id, ch in txns:
        try:
            d = await refresh_cluster(txn_id, dry_run=dry_run)
        except Exception as e:
            summary["error"] = summary.get("error", 0) + 1
            print(f"  channel {ch} cluster {txn_id}: ERROR {e}")
            continue
        if d is None:
            summary["skipped (out of scope)"] = summary.get("skipped (out of scope)", 0) + 1
            continue
        res = d["signals"]["result"]
        summary[res] = summary.get(res, 0) + 1
        print(f"  channel {ch} cluster {txn_id}: {res} -> {d['shipment_ids']} ({d['confidence']})"
              f"{'' if dry_run else ', mp rows updated ' + str(d.get('marketplace_rows_updated'))}")
        for c in d["signals"]["candidates"][:3]:
            name_key = "seller_name" if "seller_name" in c else "buyer_name"
            print(f"      cand {c['shipment_id']} score={c['score']} vehicle={c['vehicle']} qty={c['quantity']}"
                  f"({c['quantity_diff_pct']}%) {name_key.split('_')[0]}={c[name_key]} material={c['material']}"
                  f" hours={c['hours_from_first_doc']}")
        so = d.get("sales_order")
        if so is not None:
            print(f"    sales order: {so['signals']['result']} -> {so['sales_order_ids']} ({so['confidence']})"
                  f"{'' if dry_run else ', mp rows updated ' + str(d.get('sales_order_rows_updated'))}")
            for c in so["signals"]["candidates"][:3]:
                print(f"      cand {c['sales_order_id']} score={c['score']} buyer={c['buyer']} ({c['buyer_name']})"
                      f" material={c['material']} qty={c['quantity']} location={c['location']}"
                      f" hours={c['hours_from_first_doc']}")
    print("summary:", summary, "(dry run, nothing written)" if dry_run else "")


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description="Backfill shipment (and, for seller groups, sales order) suggestions.")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--channel", type=int, default=None)
    ap.add_argument("--group", choices=["buyer", "seller", "all"], default="buyer",
                    help="which group type to backfill (default: buyer, as before)")
    a = ap.parse_args()

    async def _main():
        from mysql_storage import init_mysql_pool
        await init_mysql_pool()
        try:
            await backfill(a.dry_run, a.channel, a.group)
        finally:
            main_pool = await get_pool()
            main_pool.close()
            await main_pool.wait_closed()
            import marketplace_doc_sync as mds
            if mds._mp_pool is not None:
                mds._mp_pool.close()
                await mds._mp_pool.wait_closed()

    asyncio.run(_main())
