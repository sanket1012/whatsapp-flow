"""Populate parties / channel_parties (migrations 006, 007; 008 copied sellers into channels).

  channels  is the source of truth since migration 008 (`sellers` is a view over it).
  parties   <- stakeholders.vendor_details (seller) + customer_details (buyer),
               only _VERTICALS x _STATUSES; parties outside that set are removed
               together with their links. --env prod (default) syncs the production
               replica as source 'stakeholders'; --env stage syncs the stage DB as
               source 'stakeholders_stage'. Each run only touches its own source.
  --relink  one-off: move each channel's existing link to the Open Marketplace
            party with the same business name, and drop links that have none.
  --link-marketplace  live channels still unlinked get the Marketplace party
            their old sellers.seller_id + seller_name point to.

Production is read through an SSH tunnel that must already be open:
  ssh -i <STAKEHOLDERS_SSH_KEY> -N -L 13306:<DB_HOST>:<DB_PORT> <SSH_USER>@<SSH_HOST>
or, where STAKEHOLDERS_DB_HOST is reachable (the production server), directly with --tunnel-port 0.
Stage (STAKEHOLDERS_STAGE_DB_*) is reached directly.

Idempotent. Usage (from agent/):
  python migrate_channels_parties.py [--env prod|stage] [--tunnel-port 13306] [--relink] [--dry-run]
"""
from __future__ import annotations
import argparse
import asyncio
import re
import sys
from pathlib import Path

import aiomysql

sys.path.insert(0, str(Path(__file__).parent))
import config as cfg
from mysql_storage import get_pool, init_mysql_pool

_VERTICALS = ("Open Marketplace", "Marketplace")
_STATUSES = ("COMPLETED", "DRAFT", "IN_REVIEW")
_TARGET_VERTICAL = "Open Marketplace"
_SOURCES = {"prod": "stakeholders", "stage": "stakeholders_stage"}

_NAME_STOPWORDS = {"PRIVATE", "PVT", "LIMITED", "LTD", "LLP", "CO", "COMPANY",
                   "THE", "AND", "M/S", "MS", "INDIA", "ENTERPRISES"}


def _norm(name) -> str:
    s = re.sub(r"[^A-Z0-9 ]", " ", str(name or "").upper())
    return " ".join(w for w in s.split() if w not in _NAME_STOPWORDS)


async def fetch_stakeholder_parties(env: str, tunnel_port: int) -> list[dict]:
    if env == "stage":
        conn = await aiomysql.connect(
            host=cfg.STAKEHOLDERS_STAGE_DB_HOST, port=cfg.STAKEHOLDERS_STAGE_DB_PORT,
            user=cfg.STAKEHOLDERS_STAGE_DB_USER, password=cfg.STAKEHOLDERS_STAGE_DB_PASSWORD,
            db=cfg.STAKEHOLDERS_STAGE_DB_NAME, charset="utf8mb4",
        )
    else:
        # --tunnel-port 0: STAKEHOLDERS_DB_HOST is reachable directly (production server)
        host, port = ("127.0.0.1", tunnel_port) if tunnel_port else (cfg.STAKEHOLDERS_DB_HOST, cfg.STAKEHOLDERS_DB_PORT)
        conn = await aiomysql.connect(
            host=host, port=port,
            user=cfg.STAKEHOLDERS_DB_USER, password=cfg.STAKEHOLDERS_DB_PASSWORD,
            db=cfg.STAKEHOLDERS_DB_NAME, charset="utf8mb4",
        )
    rows: list[dict] = []
    v_ph = ", ".join(["%s"] * len(_VERTICALS))
    s_ph = ", ".join(["%s"] * len(_STATUSES))
    try:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            for table, ptype, type_col in (("vendor_details", "seller", "vendor_type"),
                                           ("customer_details", "buyer", "customer_type")):
                await cur.execute(
                    f"""SELECT id, business_name, business_vertical, business_category,
                               {type_col} AS vc_type, global_party_id, status, mobile, email
                          FROM {table}
                         WHERE business_vertical IN ({v_ph}) AND status IN ({s_ph})""",
                    (*_VERTICALS, *_STATUSES),
                )
                for r in await cur.fetchall():
                    rows.append({**r, "party_type": ptype})
    finally:
        conn.close()
    return rows


async def sync_parties(cur, parties: list[dict], source: str) -> int:
    """Upsert parties of one source and remove that source's parties (and their links) no longer in scope."""
    await cur.executemany(
        """INSERT INTO parties (source, party_type, party_id, business_name, business_vertical,
                                business_category, vendor_or_customer_type, global_party_id,
                                status, mobile, email, synced_at)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, NOW()) AS new
           ON DUPLICATE KEY UPDATE business_name = new.business_name,
             business_vertical = new.business_vertical, business_category = new.business_category,
             vendor_or_customer_type = new.vendor_or_customer_type,
             global_party_id = new.global_party_id, status = new.status,
             mobile = new.mobile, email = new.email, synced_at = NOW()""",
        [(source, p["party_type"], p["id"], p["business_name"], p["business_vertical"],
          p["business_category"], p["vc_type"], p["global_party_id"], p["status"],
          p["mobile"], p["email"]) for p in parties],
    )
    keep = {(p["party_type"], p["id"]) for p in parties}
    await cur.execute("SELECT id, party_type, party_id FROM parties WHERE source = %s", (source,))
    stale = [rid for rid, t, pid in await cur.fetchall() if (t, pid) not in keep]
    for i in range(0, len(stale), 1000):
        chunk = stale[i:i + 1000]
        ph = ", ".join(["%s"] * len(chunk))
        await cur.execute(f"DELETE FROM channel_parties WHERE party_ref IN ({ph})", chunk)
        await cur.execute(f"DELETE FROM parties WHERE id IN ({ph})", chunk)
    return len(stale)


async def relink_to_open_marketplace(cur, dry_run: bool) -> None:
    """Move links that point outside _TARGET_VERTICAL to the same-named party inside it."""
    await cur.execute(
        """SELECT id, party_type, party_id, business_name FROM parties
            WHERE source = 'stakeholders' AND business_vertical = %s""",
        (_TARGET_VERTICAL,),
    )
    target_by_name: dict[str, list] = {}
    for rid, t, pid, name in await cur.fetchall():
        target_by_name.setdefault(_norm(name), []).append((rid, t, pid, name))

    await cur.execute(
        """SELECT cp.channel_id, cp.party_ref, cp.role, c.name AS channel_name, c.status,
                  c.external_ref, p.party_type, p.party_id, p.business_name, et.slug
             FROM channel_parties cp
             JOIN parties p ON p.id = cp.party_ref
             LEFT JOIN channels c ON c.id = cp.channel_id
             LEFT JOIN entity_types et ON et.id = c.entity_type_id
            WHERE p.business_vertical <> %s OR p.business_vertical IS NULL""",
        (_TARGET_VERTICAL,),
    )
    old_links = await cur.fetchall()
    moved = dropped = 0
    for (ch_id, old_ref, _role, ch_name, ch_status, ext, old_t, old_pid, old_name, slug) in old_links:
        live = ch_status == "live" and ext
        matches = target_by_name.get(_norm(old_name)) or []
        if len(matches) > 1:
            # Same business is both a seller and a buyer: pick the side the channel is for.
            want = "buyer" if slug == "marketplace-buyer" else "seller"
            matches = [m for m in matches if m[1] == want]
        if len(matches) == 1:
            new_ref, new_t, new_pid, _ = matches[0]
            moved += 1
            if live:
                flip = " (TYPE CHANGE)" if new_t != old_t else ""
                print(f"  MOVE  channel {ch_id} {ch_name!r}: {old_t} {old_pid} -> {new_t} {new_pid}{flip}")
            if not dry_run:
                await cur.execute(
                    """INSERT IGNORE INTO channel_parties (channel_id, party_ref, role, match_method,
                                                           confidence, linked_by)
                       VALUES (%s, %s, %s, 'relink_open_marketplace', 1.00, 'migration_007')""",
                    (ch_id, new_ref, new_t),
                )
        else:
            dropped += 1
            if live:
                why = "ambiguous name" if matches else "no Open Marketplace party"
                print(f"  DROP  channel {ch_id} {ch_name!r}: {old_t} {old_pid} {old_name!r} ({why})")
        if not dry_run:
            await cur.execute(
                "DELETE FROM channel_parties WHERE channel_id = %s AND party_ref = %s",
                (ch_id, old_ref),
            )
    print(f"relink: {moved} moved, {dropped} dropped (live channels listed above)")


async def link_live_to_marketplace(cur, dry_run: bool) -> None:
    """Fallback for live channels left without a link: link them to the
    Marketplace party their old sellers.seller_id + seller_name point to."""
    await cur.execute(
        """SELECT s.id, s.name, s.seller_name, s.seller_id, p.id, p.party_type, p.business_name
             FROM channels s
             JOIN parties p ON p.source = 'stakeholders' AND p.business_vertical = 'Marketplace'
                           AND p.party_id = s.seller_id
            WHERE s.status = 'live' AND s.external_ref IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM channel_parties cp WHERE cp.channel_id = s.id)"""
    )
    picked: dict[int, tuple] = {}
    for sid, name, seller_name, old_id, ref, ptype, bname in await cur.fetchall():
        if _norm(seller_name or name) != _norm(bname):
            continue
        # vendor and customer ids overlap; prefer the seller side on a tie
        if sid not in picked or ptype == "seller":
            picked[sid] = (name, old_id, ref, ptype, bname)
    for sid, (name, old_id, ref, ptype, bname) in picked.items():
        print(f"  LINK  channel {sid} {name!r} -> Marketplace {ptype} {old_id} {bname!r}")
        if not dry_run:
            await cur.execute(
                """INSERT IGNORE INTO channel_parties (channel_id, party_ref, role, match_method,
                                                       confidence, linked_by)
                   VALUES (%s, %s, %s, 'marketplace_fallback', 1.00, 'migration_007')""",
                (sid, ref, ptype),
            )
    print(f"marketplace fallback: {len(picked)} live channels linked")


async def main(env: str, tunnel_port: int, relink: bool, link_marketplace: bool, dry_run: bool) -> None:
    if env != "prod" and (relink or link_marketplace):
        raise SystemExit("--relink / --link-marketplace are production-only")
    await init_mysql_pool()
    pool = await get_pool()
    try:
        parties = await fetch_stakeholder_parties(env, tunnel_port)
        print(f"{env} stakeholders in scope: {sum(p['party_type']=='seller' for p in parties)} sellers, "
              f"{sum(p['party_type']=='buyer' for p in parties)} buyers")
        async with pool.acquire() as conn, conn.cursor() as cur:
            if dry_run:
                if relink:
                    await relink_to_open_marketplace(cur, dry_run=True)
                if link_marketplace:
                    await link_live_to_marketplace(cur, dry_run=True)
                print("dry run — nothing written")
                return
            print(f"parties removed (out of scope): {await sync_parties(cur, parties, _SOURCES[env])}")
            await conn.commit()
            if relink:
                await relink_to_open_marketplace(cur, dry_run=False)
                await conn.commit()
            if link_marketplace:
                await link_live_to_marketplace(cur, dry_run=False)
                await conn.commit()
    finally:
        pool.close()
        await pool.wait_closed()


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--env", choices=sorted(_SOURCES), default="prod")
    ap.add_argument("--tunnel-port", type=int, default=13306)
    ap.add_argument("--relink", action="store_true")
    ap.add_argument("--link-marketplace", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()
    asyncio.run(main(a.env, a.tunnel_port, a.relink, a.link_marketplace, a.dry_run))
