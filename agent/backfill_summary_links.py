"""Backfill summary_action_links from historical summary JSON.

For every existing row in `summaries`:
  1. Read the JSON blob (summary_bullets[] + new_actions[] + resolved_action_ids[]).
  2. Skip if the summary declared no new_actions and no resolved_action_ids.
  3. Ask Gemini to map each action id → the bullet id inside that summary that
     best explains it. This is a scoped, small-context call (a few dozen items).
  4. Insert one row per link into summary_action_links.

Run once per seller, or with --all to iterate every seller. Idempotent —
existing rows are updated on primary key conflict.

Usage:
  # Just one seller
  python backfill_summary_links.py --seller 69

  # All sellers, resuming any that already have links
  python backfill_summary_links.py --all

  # Dry-run (print what would be inserted, don't write)
  python backfill_summary_links.py --seller 69 --dry-run
"""
from __future__ import annotations
import argparse
import asyncio
import json
import re
import sys
from pathlib import Path

# Allow importing agent modules when run from the agent/ directory
sys.path.insert(0, str(Path(__file__).parent))
from mysql_storage import get_pool, init_mysql_pool
from json_repair import repair_json

# Same Gemini client document_extractor uses (Vertex AI or API key per config).
from google.genai import types as gen_types
from document_extractor import get_client


PROMPT_TEMPLATE = """You are labeling structured business data.

INPUT: a set of SUMMARY BULLETS and a set of ACTIONS. All items already have stable IDs.
The bullets were generated together as one summary. The actions were also emitted
by the same summary. Your job: for each action, name the SINGLE bullet id that
best matches its intent (either creating or resolving it).

SUMMARY BULLETS (id + text):
{BULLETS}

NEW ACTIONS (these were created by this summary):
{NEW_ACTIONS}

RESOLVED ACTIONS (these were closed by this summary; each has a resolved_reason):
{RESOLVED_ACTIONS}

Output ONLY a JSON object with this exact shape (no markdown, no commentary):
{{
  "created": [
    {{ "action_id": "<uuid>", "bullet_id": "<uuid of the bullet that generated this action>", "confidence": 0.0-1.0 }}
  ],
  "resolved": [
    {{ "action_id": "<uuid>", "bullet_id": "<uuid of the bullet whose content resolves this action>", "confidence": 0.0-1.0 }}
  ]
}}

RULES:
- Only use bullet ids that appear in the SUMMARY BULLETS list above.
- If nothing matches an action, omit that action entirely — DO NOT invent.
- One action → one bullet. Pick the closest single match.
- Confidence: 1.0 = obvious match, 0.5 = plausible, < 0.5 = shaky (still valid to emit if you must).
"""


def _extract_json(text: str) -> dict:
    """Best-effort JSON extraction that tolerates fences + trailing commas."""
    raw = text.strip()
    raw = re.sub(r"^```(?:json)?\s*", "", raw)
    raw = re.sub(r"\s*```$", "", raw)
    m = re.search(r"\{.*\}", raw, re.DOTALL)
    candidate = m.group(0) if m else raw
    try:
        return json.loads(candidate)
    except Exception:
        repaired = repair_json(candidate)
        return json.loads(repaired) if isinstance(repaired, str) else repaired


async def _map_summary(client, seller_id: int, date: str, summary_json: dict) -> dict:
    """Call Gemini to produce {created:[], resolved:[]} for one summary. Returns
    an empty dict on any failure so we skip that row."""
    bullets = summary_json.get("summary_bullets") or []
    new_actions = summary_json.get("new_actions") or []
    resolved = summary_json.get("resolved_action_ids") or []
    if not bullets or (not new_actions and not resolved):
        return {"created": [], "resolved": []}

    bullets_str = "\n".join(
        f"- id={b.get('id')}  ({b.get('type','?')})  {b.get('text','')[:200]}"
        for b in bullets if b.get("id")
    )
    new_str = "\n".join(
        f"- id={a.get('id')}  type={a.get('type','')}  desc={a.get('description','')[:200]}"
        for a in new_actions if isinstance(a, dict) and a.get("id")
    ) or "(none)"
    resolved_str = "\n".join(
        f"- id={r.get('id') if isinstance(r, dict) else r}"
        f"  reason={(r.get('resolved_reason') if isinstance(r, dict) else '')[:200]}"
        for r in resolved
    ) or "(none)"

    prompt = PROMPT_TEMPLATE.format(
        BULLETS=bullets_str, NEW_ACTIONS=new_str, RESOLVED_ACTIONS=resolved_str,
    )

    try:
        resp = await asyncio.wait_for(
            client.aio.models.generate_content(
                model="gemini-2.5-flash",
                contents=prompt,
                config=gen_types.GenerateContentConfig(
                    response_mime_type="application/json",
                    temperature=0,
                    max_output_tokens=8192,
                    thinking_config=gen_types.ThinkingConfig(thinking_budget=0),
                ),
            ),
            timeout=90,
        )
    except Exception as e:
        print(f"  ! LLM failed for seller={seller_id} date={date}: {e}")
        return {"created": [], "resolved": []}

    try:
        parsed = _extract_json(resp.text or "")
    except Exception as e:
        print(f"  ! JSON parse failed for seller={seller_id} date={date}: {e}")
        return {"created": [], "resolved": []}
    return parsed


async def backfill_seller(seller_id: int, dry_run: bool = False) -> None:
    pool = await get_pool()
    async with pool.acquire() as conn:
        import aiomysql
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute(
                "SELECT window_date, data FROM summaries WHERE seller_id=%s ORDER BY window_date",
                (seller_id,),
            )
            rows = await cur.fetchall()
    if not rows:
        print(f"[seller {seller_id}] no summaries")
        return

    client = get_client()
    print(f"[seller {seller_id}] {len(rows)} summaries to backfill")

    total_created = total_resolved = 0
    for r in rows:
        date = str(r["window_date"])[:10]
        try:
            sd = json.loads(r["data"])
        except Exception:
            continue

        mapping = await _map_summary(client, seller_id, date, sd)
        created_links = mapping.get("created") or []
        resolved_links = mapping.get("resolved") or []
        if not created_links and not resolved_links:
            continue

        # Keep only valid bullet ids that actually appear in the summary
        valid_bullet_ids = {b.get("id") for b in (sd.get("summary_bullets") or []) if b.get("id")}
        created_links = [x for x in created_links
                         if x.get("action_id") and x.get("bullet_id") in valid_bullet_ids]
        resolved_links = [x for x in resolved_links
                          if x.get("action_id") and x.get("bullet_id") in valid_bullet_ids]

        # Enrich resolved links with the resolved_reason from the summary
        reason_by_action = {}
        for r_i in (sd.get("resolved_action_ids") or []):
            if isinstance(r_i, dict) and r_i.get("id"):
                reason_by_action[r_i["id"]] = r_i.get("resolved_reason") or ""

        if dry_run:
            for x in created_links:
                print(f"  DRY {date} CREATED  bullet={x['bullet_id'][:8]} action={x['action_id'][:8]}")
            for x in resolved_links:
                print(f"  DRY {date} RESOLVED bullet={x['bullet_id'][:8]} action={x['action_id'][:8]}")
        else:
            async with pool.acquire() as conn:
                async with conn.cursor() as cur:
                    for x in created_links:
                        await cur.execute(
                            """INSERT INTO summary_action_links
                                 (seller_id, summary_date, bullet_id, action_id, relation, confidence)
                               VALUES (%s, %s, %s, %s, 'created', %s)
                               ON DUPLICATE KEY UPDATE confidence = VALUES(confidence)""",
                            (seller_id, date, x["bullet_id"], x["action_id"],
                             float(x.get("confidence", 0.8))),
                        )
                    for x in resolved_links:
                        await cur.execute(
                            """INSERT INTO summary_action_links
                                 (seller_id, summary_date, bullet_id, action_id, relation, confidence, reason)
                               VALUES (%s, %s, %s, %s, 'resolved', %s, %s)
                               ON DUPLICATE KEY UPDATE
                                 confidence = VALUES(confidence),
                                 reason = VALUES(reason)""",
                            (seller_id, date, x["bullet_id"], x["action_id"],
                             float(x.get("confidence", 0.8)),
                             reason_by_action.get(x["action_id"])),
                        )
        total_created += len(created_links)
        total_resolved += len(resolved_links)
        print(f"  {date}: +{len(created_links)} created, +{len(resolved_links)} resolved")

    print(f"[seller {seller_id}] DONE — {total_created} created, {total_resolved} resolved links")


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--seller", type=int, help="Seller id to backfill (or use --all)")
    ap.add_argument("--all", action="store_true", help="Backfill every seller")
    ap.add_argument("--dry-run", action="store_true", help="Print plan; don't write DB")
    args = ap.parse_args()

    if not args.seller and not args.all:
        print("Usage: backfill_summary_links.py --seller <id> | --all  [--dry-run]")
        sys.exit(1)

    await init_mysql_pool()

    if args.seller:
        await backfill_seller(args.seller, dry_run=args.dry_run)
    else:
        pool = await get_pool()
        async with pool.acquire() as conn:
            async with conn.cursor() as cur:
                await cur.execute(
                    "SELECT DISTINCT seller_id FROM summaries ORDER BY seller_id"
                )
                sids = [r[0] for r in await cur.fetchall()]
        print(f"backfilling {len(sids)} sellers")
        for sid in sids:
            try:
                await backfill_seller(sid, dry_run=args.dry_run)
            except Exception as e:
                print(f"[seller {sid}] failed: {e}")


if __name__ == "__main__":
    asyncio.run(main())
