"""
server.py — Entry point for email_agent.

Imports the FastAPI app from main.py and registers the email fetch routes
on top of it, then exposes the app for uvicorn.

Run with:  uvicorn server:app --reload
"""

import asyncio
import json
from datetime import datetime, timezone
from fastapi import HTTPException, Query
from main import app, _apply_and_save_summary, get_pool, _replay_states, _default_state, _group_id_for
from email_ingest import register_email_routes
from mysql_storage import (
    get_messages_for_date,
    get_stats_for_date,
    get_open_actions,
    get_previous_summary,
    mark_day_processed,
    ensure_seller,
)
from mysql_storage import create_job, update_job, get_seller_by_id
from summarizer import generate_summary

register_email_routes(app, _apply_and_save_summary)

# Remove routes overridden below so our versions take precedence.
app.router.routes = [
    r for r in app.router.routes
    if not (hasattr(r, "path") and r.path in ("/api/documents", "/api/replay/day"))
]


async def _run_email_replay(seller_id: str, target_date: str, force: bool = False) -> None:
    """Rolling batch summarization for email sellers (no chat dump)."""
    state = _replay_states.setdefault(seller_id, _default_state())
    group_id = await _group_id_for(seller_id)
    rec = await get_seller_by_id(seller_id)
    seller_name = rec["name"] if rec else str(seller_id)

    job_id = await create_job(seller_id, "replay")
    state["_job_id"] = job_id

    try:
        state.update({"running": True, "date": target_date, "progress": 0, "total": 0, "error": None, "skipped": False, "rolling_summary": None})

        all_msgs = await get_messages_for_date(group_id, target_date, seller_id)
        if not all_msgs:
            state.update({"running": False, "skipped": True})
            await update_job(job_id, status="completed", completed_at=datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"))
            return

        state["total"] = len(all_msgs)
        BATCH_SIZE = 3
        from main import summarize_batch, SUMMARY_TAIL_MSGS
        rolling_result = None
        for batch_start in range(0, len(all_msgs), BATCH_SIZE):
            batch_end = min(batch_start + BATCH_SIZE, len(all_msgs))
            new_msgs = all_msgs[batch_start:batch_end]
            tail = all_msgs[max(0, batch_start - SUMMARY_TAIL_MSGS):batch_start]
            try:
                rolling_result = await asyncio.wait_for(
                    summarize_batch(seller_id, group_id, target_date,
                                    batch_msgs=new_msgs, tail_msgs=tail),
                    timeout=120,
                )
                state["progress"] = batch_end
                state["rolling_summary"] = rolling_result
            except Exception as sum_err:
                print(f"[email-replay:{seller_id}:{target_date}] summary error at batch {batch_start}-{batch_end}: {sum_err}")

        await mark_day_processed(target_date, group_id, len(all_msgs), seller_id)
        state.update({"running": False, "skipped": False})
        await update_job(job_id, status="completed", completed_at=datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"))
    except Exception as e:
        state.update({"running": False, "error": str(e)[:300]})
        await update_job(job_id, status="error", completed_at=datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"))
        raise


@app.post("/api/replay/day")
async def replay_day_email(body: dict) -> dict:
    """Rolling batch summary for email sellers."""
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

    await ensure_seller(seller_id)
    state = _replay_states.setdefault(seller_id, _default_state())
    state.update({"running": True, "date": target_date, "progress": 0, "total": 0, "error": None, "skipped": False})
    asyncio.create_task(_run_email_replay(seller_id, target_date, force=bool(body.get("force", False))))
    return {"status": "started", "seller": seller_id, "date": target_date}

_DOC_TYPE_NORM: dict[str, str] = {
    "e-way bill":            "ewb",
    "eway bill":             "ewb",
    "e way bill":            "ewb",
    "waybill":               "ewb",
    "invoice":               "invoice",
    "back purchase invoice": "invoice",
    "seller invoice":        "invoice",
    "aggregator invoice":    "invoice",
    "weighment slip":        "weight_slip",
    "weighbridge slip":      "weight_slip",
    "weight slip":           "weight_slip",
    "credit note":           "credit_note",
    "debit note":            "debit_note",
    "other":                 "other",
    "unreadable":            "other",
    "photo":                 "other",
    "truck photo":           "other",
}


def _norm_doc_type(raw: str) -> str:
    if not raw:
        return "other"
    return _DOC_TYPE_NORM.get(raw.strip().lower(), raw.strip().lower().replace(" ", "_"))


@app.get("/api/documents")
async def get_documents_email(
    seller_id: str = Query(..., alias="seller"),
    date: str = Query(default=None),
) -> dict:
    """Email-aware documents endpoint: reads from wa_events.documents JSON column."""
    docs = []
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            if date:
                await cur.execute(
                    "SELECT created_at, actor_name, documents FROM wa_events "
                    "WHERE client_id = %s AND event_source = 'email' AND DATE(created_at) = %s "
                    "AND documents IS NOT NULL ORDER BY created_at ASC",
                    (seller_id, date),
                )
            else:
                await cur.execute(
                    "SELECT created_at, actor_name, documents FROM wa_events "
                    "WHERE client_id = %s AND event_source = 'email' AND documents IS NOT NULL "
                    "ORDER BY created_at ASC",
                    (seller_id,),
                )
            rows = await cur.fetchall()

    for row in rows:
        ts, sender, docs_json = row
        try:
            atts = json.loads(docs_json) if isinstance(docs_json, str) else (docs_json or [])
        except Exception:
            continue
        for att in atts:
            ext = att.get("extraction") or {}
            raw_doc_type = ext.get("document_type") or ext.get("doc_type", "")
            if not raw_doc_type and not att.get("filename"):
                continue
            doc_type = _norm_doc_type(raw_doc_type)
            fields = ext.get("fields") or {}
            docs.append({
                "timestamp":      ts.isoformat() if hasattr(ts, "isoformat") else str(ts),
                "sender":         sender or "",
                "filename":       att.get("filename", ""),
                "doc_type":       doc_type,
                "summary":        ext.get("summary") or fields.get("summary", ""),
                "invoice_number": fields.get("invoice_number"),
                "material":       fields.get("material_name") or fields.get("material") or fields.get("commodity"),
                "quantity_kg":    fields.get("quantity_kg") or fields.get("net_weight_kg") or fields.get("gross_weight_kg"),
                "rate_per_kg":    fields.get("rate_per_kg"),
                "total_amount":   fields.get("total_amount") or fields.get("total_invoice_amount") or fields.get("invoice_amount") or fields.get("amount_inr"),
                "vehicle_number": fields.get("vehicle_number"),
            })

    return {"documents": docs, "count": len(docs)}
