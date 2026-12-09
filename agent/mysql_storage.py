"""
mysql_storage.py — All database operations via MySQL.

Tables: sellers, users, group_members, wa_events, wa_event_documents,
        summaries, processed_days, pending_actions, action_history, transactions
"""

import json
import uuid
import warnings
from datetime import datetime, timezone
from pathlib import Path

import aiomysql

import config as cfg
from models import ProcessedMessage, Summary


# ── Module-level connection pool (singleton) ──────────────────────────────────

_pool: aiomysql.Pool | None = None


async def get_pool() -> aiomysql.Pool:
    """Return the pool, raising if not initialised."""
    if _pool is None:
        raise RuntimeError("MySQL pool not initialised — call init_mysql_pool() first")
    return _pool


async def init_mysql_pool() -> None:
    """Create the connection pool (idempotent)."""
    global _pool
    if _pool is not None:
        return
    _pool = await aiomysql.create_pool(
        host=cfg.MYSQL_HOST,
        port=cfg.MYSQL_PORT,
        user=cfg.MYSQL_USER,
        password=cfg.MYSQL_PASSWORD,
        db=cfg.MYSQL_DB,
        minsize=5,
        maxsize=20,
        autocommit=True,
        charset="utf8mb4",
        init_command="SET time_zone = '+05:30'",  # NOW()/defaults in IST, as on stage
    )
    print(f"[mysql] pool created → {cfg.MYSQL_HOST}:{cfg.MYSQL_PORT}/{cfg.MYSQL_DB}")


async def close_mysql_pool() -> None:
    """Close the pool on app shutdown."""
    global _pool
    if _pool:
        _pool.close()
        await _pool.wait_closed()
        _pool = None
        print("[mysql] pool closed")




# ── processing_jobs ───────────────────────────────────────────────────────────

async def create_job(seller_id: str, job_type: str) -> str:
    """Insert a new processing_jobs row and return the job id."""
    job_id = str(uuid.uuid4())
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """
                INSERT INTO processing_jobs (id, seller_id, type, status, started_at)
                VALUES (%s, %s, %s, 'running', %s)
                """,
                (job_id, seller_id, job_type, datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")),
            )
    return job_id


async def update_job(job_id: str, **fields) -> None:
    """Update arbitrary columns on a processing_jobs row."""
    if not fields:
        return
    allowed = {
        "status", "phase", "total_messages", "total_batches",
        "completed_batches", "classified_messages", "ocr_total",
        "ocr_done", "error", "current_batch_preview", "completed_at",
    }
    clean = {k: v for k, v in fields.items() if k in allowed}
    if not clean:
        return
    # Serialise JSON field
    if "current_batch_preview" in clean and clean["current_batch_preview"] is not None:
        clean["current_batch_preview"] = json.dumps(clean["current_batch_preview"])
    set_clause = ", ".join(f"`{k}` = %s" for k in clean)
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                f"UPDATE processing_jobs SET {set_clause} WHERE id = %s",
                (*clean.values(), job_id),
            )


async def get_latest_job(seller_id: str) -> dict | None:
    """Return the most recently started job for a seller, or None."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """
                SELECT id, seller_id, type, status, phase,
                       total_messages, total_batches, completed_batches,
                       classified_messages, ocr_total, ocr_done,
                       error, current_batch_preview, started_at, completed_at
                FROM processing_jobs
                WHERE seller_id = %s
                ORDER BY started_at DESC
                LIMIT 1
                """,
                (seller_id,),
            )
            row = await cur.fetchone()
    if not row:
        return None
    keys = ["id", "seller_id", "type", "status", "phase",
            "total_messages", "total_batches", "completed_batches",
            "classified_messages", "ocr_total", "ocr_done",
            "error", "current_batch_preview", "started_at", "completed_at"]
    d = dict(zip(keys, row))
    if d["current_batch_preview"] and isinstance(d["current_batch_preview"], str):
        d["current_batch_preview"] = json.loads(d["current_batch_preview"])
    return d


async def get_job(job_id: str) -> dict | None:
    """Return a single processing_jobs row by id, or None."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "SELECT * FROM processing_jobs WHERE id = %s", (job_id,)
            )
            row = await cur.fetchone()
            if not row:
                return None
            cols = [d[0] for d in cur.description]
    return dict(zip(cols, row))


# ── auth_users ────────────────────────────────────────────────────────────────

async def get_auth_user(username: str) -> dict | None:
    """Return an auth_users row by username, or None."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "SELECT id, username, password_hash, role, last_login_at FROM auth_users WHERE username = %s",
                (username,),
            )
            row = await cur.fetchone()
    if not row:
        return None
    return dict(zip(["id", "username", "password_hash", "role", "last_login_at"], row))


async def create_auth_user(username: str, password_hash: str, role: str = "admin") -> str:
    """Insert a new auth_users row and return the user id."""
    user_id = str(uuid.uuid4())
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "INSERT INTO auth_users (id, username, password_hash, role) VALUES (%s, %s, %s, %s)",
                (user_id, username, password_hash, role),
            )
    return user_id


async def get_auth_user_by_id(user_id: str) -> dict | None:
    """Return an auth_users row by id, or None."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "SELECT id, username, role FROM auth_users WHERE id = %s",
                (user_id,),
            )
            row = await cur.fetchone()
    if not row:
        return None
    return dict(zip(["id", "username", "role"], row))


async def update_last_login(user_id: str) -> None:
    """Stamp last_login_at for an auth_users row."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "UPDATE auth_users SET last_login_at = %s WHERE id = %s",
                (datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"), user_id),
            )


async def count_auth_users() -> int:
    """Return the number of rows in auth_users (used for seeding)."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute("SELECT COUNT(*) FROM auth_users")
            row = await cur.fetchone()
    return row[0] if row else 0


# ── bot_instances ─────────────────────────────────────────────────────────────

async def upsert_bot_instance(instance_id: str, auth_dir: str, seller_id: str | None = None) -> None:
    """Insert or update a bot_instances row."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """
                INSERT INTO bot_instances (id, seller_id, status, auth_dir, created_at)
                VALUES (%s, %s, 'offline', %s, %s)
                ON DUPLICATE KEY UPDATE
                    seller_id = VALUES(seller_id),
                    auth_dir  = VALUES(auth_dir)
                """,
                (instance_id, seller_id, auth_dir,
                 datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")),
            )


async def update_bot_instance(instance_id: str, **fields) -> None:
    """Update status, last_seen_at, error, or seller_id for a bot_instances row."""
    allowed = {"status", "last_seen_at", "error", "seller_id"}
    clean = {k: v for k, v in fields.items() if k in allowed}
    if not clean:
        return
    set_clause = ", ".join(f"`{k}` = %s" for k in clean)
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                f"UPDATE bot_instances SET {set_clause} WHERE id = %s",
                (*clean.values(), instance_id),
            )


async def get_bot_instance(instance_id: str) -> dict | None:
    """Return a bot_instances row by id, or None."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "SELECT id, seller_id, status, auth_dir, last_seen_at, error, created_at "
                "FROM bot_instances WHERE id = %s",
                (instance_id,),
            )
            row = await cur.fetchone()
    if not row:
        return None
    return dict(zip(["id", "seller_id", "status", "auth_dir", "last_seen_at", "error", "created_at"], row))


async def get_active_bot_instance() -> dict | None:
    """Return the most recently seen non-offline bot instance, or None."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """
                SELECT id, seller_id, status, auth_dir, last_seen_at, error, created_at
                FROM bot_instances
                WHERE status != 'offline'
                ORDER BY last_seen_at DESC LIMIT 1
                """
            )
            row = await cur.fetchone()
    if not row:
        return None
    return dict(zip(["id", "seller_id", "status", "auth_dir", "last_seen_at", "error", "created_at"], row))


# ── entity_types ─────────────────────────────────────────────────────────────

async def get_all_entity_types() -> list[dict]:
    """Return all entity types with seller counts."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute(
                """SELECT et.id, et.slug, et.label, et.created_at,
                          COUNT(s.id) AS seller_count
                   FROM entity_types et
                   LEFT JOIN channels s ON s.entity_type_id = et.id
                   GROUP BY et.id
                   ORDER BY et.id ASC"""
            )
            rows = await cur.fetchall()
            return [dict(r) for r in rows]


async def get_entity_type_by_slug(slug: str) -> dict | None:
    """Return a single entity_type row by slug, or None."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute(
                "SELECT id, slug, label, created_at FROM entity_types WHERE slug = %s LIMIT 1",
                (slug,),
            )
            row = await cur.fetchone()
            return dict(row) if row else None


async def get_entity_type_by_id(entity_type_id: int) -> dict | None:
    """Return a single entity_type row by id, or None."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute(
                "SELECT id, slug, label, created_at FROM entity_types WHERE id = %s LIMIT 1",
                (entity_type_id,),
            )
            row = await cur.fetchone()
            return dict(row) if row else None


async def create_entity_type(slug: str, label: str) -> int:
    """Insert a new entity_type and return its id."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "INSERT INTO entity_types (slug, label, created_at) VALUES (%s, %s, CURDATE())",
                (slug, label),
            )
            return cur.lastrowid


async def get_sellers_by_entity(entity_slug: str) -> list[dict]:
    """Return all sellers belonging to an entity type (by slug)."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute(
                """SELECT s.id, s.name, s.external_ref AS chat_id, s.status AS source, s.created_at, s.input_dir,
                          s.seller_name, s.seller_id, s.entity_type_id
                   FROM channels s
                   JOIN entity_types et ON et.id = s.entity_type_id
                   WHERE et.slug = %s
                   ORDER BY s.name""",
                (entity_slug,),
            )
            rows = await cur.fetchall()
            return [dict(r) for r in rows]


# ── Seed sellers & users from flat files ──────────────────────────────────────

async def seed_sellers_and_users(sellers_dir: str) -> None:
    """
    Populate users and group_members from members.json files on disk.
    Sellers are already in the DB. Safe to call on every startup (all INSERTs use IGNORE).
    """
    pool = await get_pool()

    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute("SELECT id, name FROM channels")
            sellers = [{"id": r[0], "name": r[1]} for r in await cur.fetchall()]

            with warnings.catch_warnings():
                warnings.simplefilter("ignore", category=Warning)
                for s in sellers:
                    members_path = Path(sellers_dir) / s["name"] / "members.json"
                    if not members_path.exists():
                        continue
                    try:
                        members = json.loads(members_path.read_text(encoding="utf-8"))
                    except Exception:
                        continue

                    for m in members:
                        name = m.get("name", "").strip()
                        role = m.get("role", "other")
                        if not name:
                            continue

                        await cur.execute(
                            "INSERT IGNORE INTO users (display_name, role) VALUES (%s, %s)",
                            (name, role),
                        )
                        await cur.execute(
                            "SELECT id FROM users WHERE display_name = %s LIMIT 1",
                            (name,),
                        )
                        row = await cur.fetchone()
                        if not row:
                            continue
                        user_id = row[0]

                        await cur.execute(
                            """INSERT IGNORE INTO group_members (seller_id, user_id, role)
                               VALUES (%s, %s, %s)""",
                            (s["id"], user_id, role),
                        )

    print(f"[mysql] seeded {len(sellers)} sellers + members")


# ── Actor resolution ──────────────────────────────────────────────────────────

async def _resolve_actor(
    display_name: str, seller_id: str
) -> tuple[int | None, str]:
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """SELECT u.id, gm.role
                   FROM users u
                   JOIN group_members gm ON gm.user_id = u.id
                   WHERE u.display_name = %s AND gm.seller_id = %s
                   LIMIT 1""",
                (display_name, seller_id),
            )
            row = await cur.fetchone()
            if row:
                return row[0], row[1]
    return None, "other"


# ── Ensure seller exists (FK safety) ─────────────────────────────────────────

async def ensure_seller(seller_id: str) -> None:
    """Ensure a seller row exists so FKs don't block inserts."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute("SELECT 1 FROM channels WHERE id = %s LIMIT 1", (seller_id,))
            if not await cur.fetchone():
                raise ValueError(f"Seller {seller_id} not found in database")


# ── Save message ─────────────────────────────────────────────────────────────

async def save_message(msg: ProcessedMessage, seller_id: str, sync_marketplace: bool = False) -> None:
    """
    Write one message to wa_events + wa_event_documents.
    Idempotent via ON DUPLICATE KEY UPDATE on entity_id.
    """
    pool = await get_pool()

    await ensure_seller(seller_id)

    actor_id, actor_role = await _resolve_actor(msg.sender, seller_id)

    client_name = ""
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute("SELECT name FROM channels WHERE id = %s LIMIT 1", (seller_id,))
            row = await cur.fetchone()
            if row:
                client_name = row[0]

    try:
        created_at = datetime.fromisoformat(msg.timestamp.replace("Z", "+00:00"))
    except Exception:
        created_at = datetime.now(timezone.utc)

    updated_at_dt = datetime.now(timezone.utc)
    if msg.updated_at:
        try:
            updated_at_dt = datetime.fromisoformat(msg.updated_at + "T00:00:00+00:00")
        except Exception:
            pass

    metadata = json.dumps(msg.extracted_data) if msg.extracted_data else None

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
                       created_at = VALUES(created_at),
                       client_name = VALUES(client_name),
                       actor_id = VALUES(actor_id),
                       actor_name = VALUES(actor_name),
                       actor_role = VALUES(actor_role),
                       message_text = VALUES(message_text),
                       category = VALUES(category),
                       sub_category = VALUES(sub_category),
                       metadata = VALUES(metadata),
                       updated_at = VALUES(updated_at)""",
                (
                    created_at,
                    "Seller",
                    seller_id,
                    seller_id,
                    client_name,
                    "WHATSAPP_MESSAGE",
                    msg.message_id,
                    "",
                    "Marketplace",
                    "",
                    "WhatsApp",
                    "Message Sent",
                    "",
                    "Message Sent",
                    actor_id,
                    msg.sender,
                    actor_role,
                    msg.text,
                    msg.message_type,
                    msg.category,
                    msg.sub_category,
                    metadata,
                    None,
                    updated_at_dt,
                    msg.group_id,
                    seller_id,
                ),
            )

            await cur.execute(
                "SELECT id FROM wa_events WHERE entity_id = %s LIMIT 1",
                (msg.message_id,),
            )
            event_row = await cur.fetchone()
            if not event_row:
                return
            event_id = event_row[0]

            await cur.execute(
                "DELETE FROM wa_event_documents WHERE event_id = %s",
                (event_id,),
            )

            _doc_ids_to_link: list[tuple[int, object, object]] = []
            for att in msg.attachments:
                ext = att.extraction
                file_size = None
                if att.local_path:
                    try:
                        import os as _os
                        file_size = _os.path.getsize(att.local_path)
                    except OSError:
                        file_size = None
                await cur.execute(
                    """INSERT INTO wa_event_documents
                       (event_id, filename, local_path, mimetype, file_size, caption,
                        doc_type, invoice_number, ewb_number, vehicle_number,
                        material, quantity_kg, rate_per_kg, total_amount,
                        sh_id, doc_date, raw_text, ocr_content,
                        s3_key, s3_url, marketplace_file_url)
                       VALUES (%s, %s, %s, %s, %s, %s,
                               %s, %s, %s, %s,
                               %s, %s, %s, %s,
                               %s, %s, %s, %s,
                               %s, %s, %s)""",
                    (
                        event_id,
                        att.filename,
                        att.local_path,
                        att.mimetype,
                        file_size,
                        att.caption or None,
                        ext.doc_type if ext else None,
                        ext.invoice_number if ext else None,
                        ext.ewb_number if ext else None,
                        ext.vehicle_number if ext else None,
                        ext.material if ext else None,
                        ext.quantity_kg if ext else None,
                        ext.rate_per_kg if ext else None,
                        ext.total_amount if ext else None,
                        ext.sh_id if ext else None,
                        ext.date if ext else None,
                        ext.raw_text if ext else None,
                        ext.ocr_content if ext else None,
                        att.s3_key if hasattr(att, 's3_key') else None,
                        att.s3_url if hasattr(att, 's3_url') else None,
                        getattr(att, 'marketplace_file_url', None),
                    ),
                )
                _doc_ids_to_link.append((cur.lastrowid, att, ext))
        await conn.commit()

    # Link each doc to a transaction (outside the write conn to avoid nested
    # locks; link_document acquires its own conn and per-seller asyncio lock).
    if _doc_ids_to_link:
        try:
            from link_document import link_document
            for doc_id, att, ext in _doc_ids_to_link:
                extracted = {
                    "invoice_number": ext.invoice_number if ext else None,
                    "vehicle_number": ext.vehicle_number if ext else None,
                    "ewb_number":     ext.ewb_number     if ext else None,
                    "sh_id":          ext.sh_id          if ext else None,
                    "material":       ext.material       if ext else None,
                }
                action = None
                if any(extracted.values()):
                    try:
                        _, action = await link_document(
                            seller_id=int(seller_id),
                            event_id=int(event_id),
                            doc_id=int(doc_id),
                            extracted=extracted,
                            received_at=created_at,
                        )
                    except Exception as e:
                        print(f"[link_document] failed doc={doc_id}: {e}")
                if sync_marketplace:
                    from marketplace_doc_sync import schedule_document_sync
                    schedule_document_sync(
                        int(doc_id), link_action=action,
                        ocr_fields=ext.ocr_fields if ext else None,
                        sender_phone=msg.sender_phone,
                    )
        except ImportError as e:
            print(f"[link_document] import failed: {e}")


async def update_message_category(event_id: int, category: str, sub_category: str | None) -> None:
    """Update only category and sub_category for a single wa_events row by id."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "UPDATE wa_events SET category = %s, sub_category = %s WHERE id = %s",
                (category, sub_category, event_id),
            )


async def get_all_messages_for_seller(seller_id: str) -> list[dict]:
    """Return all messages for a seller ordered by created_at ASC, no limit."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                f"""SELECT {', '.join(_EVENT_COLUMNS)} FROM wa_events
                    WHERE client_id = %s
                    ORDER BY created_at ASC""",
                (seller_id,),
            )
            rows = await cur.fetchall()
    return [_event_row_to_dict(r, _EVENT_COLUMNS) for r in rows]


# ── Message reads ────────────────────────────────────────────────────────────

def _event_row_to_dict(row: tuple, columns: list[str]) -> dict:
    """Convert a wa_events row tuple to a dict matching the old SQLite shape."""
    d = dict(zip(columns, row))
    return {
        "message_id": d["entity_id"],
        "timestamp": d["created_at"].isoformat() if isinstance(d["created_at"], datetime) else str(d["created_at"]),
        "updated_at": d["updated_at"].strftime("%Y-%m-%d") if isinstance(d["updated_at"], datetime) else str(d.get("updated_at", "")),
        "group_id": d["group_id"],
        "sender": d["actor_name"],
        "sender_phone": "",
        "text": d["message_text"] or "",
        "message_type": d["message_type"],
        "category": d["category"],
        "sub_category": d["sub_category"],
        "extracted_data": d["metadata"] if d["metadata"] else "{}",
        "attachments": "[]",  # filled separately by _enrich_messages
        "documents": d.get("documents"),  # email-path: JSON stored in wa_events.documents column
        "created_at": d["created_at"].isoformat() if isinstance(d["created_at"], datetime) else str(d["created_at"]),
        "_event_id": d["id"],  # internal, for attachment loading
    }


_EVENT_COLUMNS = [
    "id", "created_at", "client_type", "client_id", "client_name",
    "entity_type", "entity_id", "entity_label", "business_line", "module",
    "event_source", "event_type", "`trigger`", "event_label",
    "actor_id", "actor_name", "actor_role",
    "message_text", "message_type", "category", "sub_category",
    "metadata", "group_id", "parent_event_id", "documents", "updated_at",
]


async def _load_attachments_for_events(event_ids: list[int]) -> dict[int, str]:
    """Load attachments JSON for a list of event IDs. Returns {event_id: json_string}."""
    if not event_ids:
        return {}
    pool = await get_pool()
    result: dict[int, list] = {eid: [] for eid in event_ids}
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            placeholders = ",".join(["%s"] * len(event_ids))
            await cur.execute(
                f"""SELECT event_id, filename, local_path, mimetype, caption,
                           doc_type, invoice_number, ewb_number, vehicle_number,
                           material, quantity_kg, rate_per_kg, total_amount,
                           sh_id, doc_date, raw_text, ocr_content,
                           s3_key, s3_url
                    FROM wa_event_documents WHERE event_id IN ({placeholders})
                    ORDER BY id ASC""",
                tuple(event_ids),
            )
            rows = await cur.fetchall()
            for r in rows:
                eid = r[0]
                ext_fields = {
                    "doc_type": r[5], "invoice_number": r[6], "ewb_number": r[7],
                    "vehicle_number": r[8], "material": r[9],
                    "quantity_kg": float(r[10]) if r[10] is not None else None,
                    "rate_per_kg": float(r[11]) if r[11] is not None else None,
                    "total_amount": float(r[12]) if r[12] is not None else None,
                    "sh_id": r[13], "date": r[14], "raw_text": r[15], "ocr_content": r[16],
                }
                has_ext = any(v is not None for v in ext_fields.values())
                filename = r[1]
                mimetype = r[3]
                # Override wrong mimetype from file extension (Gmail sometimes returns image/gif for PDFs)
                _ext_mime = {".pdf": "application/pdf", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ".xls": "application/vnd.ms-excel", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg"}
                _ext = Path(filename).suffix.lower() if filename else ""
                if _ext in _ext_mime:
                    mimetype = _ext_mime[_ext]
                result[eid].append({
                    "filename": filename,
                    "local_path": r[2],
                    "mimetype": mimetype,
                    "caption": r[4] or "",
                    "extraction": ext_fields if has_ext else None,
                    "s3_key": r[17],
                    "s3_url": r[18],
                })
    return {eid: json.dumps(atts) for eid, atts in result.items()}


async def _enrich_messages(messages: list[dict]) -> list[dict]:
    """Attach documents to message dicts and remove internal fields."""
    event_ids = [m["_event_id"] for m in messages if m.get("_event_id")]
    att_map = await _load_attachments_for_events(event_ids)
    for m in messages:
        eid = m.pop("_event_id", None)
        if eid and att_map.get(eid) and json.loads(att_map[eid]):
            # WhatsApp path: documents from wa_event_documents table
            m["attachments"] = att_map[eid]
        elif m.get("documents"):
            # Email path: documents stored in wa_events.documents column
            m["attachments"] = m["documents"]
        else:
            m["attachments"] = "[]"
        m.pop("documents", None)
    return messages


async def get_messages_for_date(group_id: str, date: str, seller_id: str) -> list[dict]:
    """Return all messages for a specific date (YYYY-MM-DD)."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                f"""SELECT {', '.join(_EVENT_COLUMNS)} FROM wa_events
                    WHERE client_id = %s AND DATE(created_at) = %s
                    ORDER BY created_at ASC""",
                (seller_id, date),
            )
            rows = await cur.fetchall()
    messages = [_event_row_to_dict(r, _EVENT_COLUMNS) for r in rows]
    return await _enrich_messages(messages)


async def get_messages_window(group_id: str, hours: int = 24, max_messages: int = 200) -> list[dict]:
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                f"""SELECT {', '.join(_EVENT_COLUMNS)} FROM wa_events
                    WHERE group_id = %s
                      AND created_at >= DATE_SUB(NOW(), INTERVAL %s HOUR)
                    ORDER BY created_at DESC
                    LIMIT %s""",
                (group_id, hours, max_messages),
            )
            rows = await cur.fetchall()
    messages = [_event_row_to_dict(r, _EVENT_COLUMNS) for r in reversed(rows)]
    return await _enrich_messages(messages)


async def get_messages_today(group_id: str, seller_id: str) -> list[dict]:
    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    return await get_messages_for_date(group_id, today, seller_id)


async def get_recent_messages_all(limit: int = 50, date: str | None = None, seller_id: str = 0) -> list[dict]:
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            if date:
                await cur.execute(
                    f"""SELECT {', '.join(_EVENT_COLUMNS)} FROM wa_events
                        WHERE client_id = %s AND DATE(created_at) = %s
                        ORDER BY created_at ASC LIMIT %s""",
                    (seller_id, date, limit),
                )
            else:
                await cur.execute(
                    f"""SELECT {', '.join(_EVENT_COLUMNS)} FROM wa_events
                        WHERE client_id = %s
                        ORDER BY created_at DESC LIMIT %s""",
                    (seller_id, limit),
                )
            rows = await cur.fetchall()
    messages = [_event_row_to_dict(r, _EVENT_COLUMNS) for r in rows]
    return await _enrich_messages(messages)


async def get_messages_with_documents(date: str | None = None, seller_id: str = 0) -> list[dict]:
    """Return messages that have at least one attachment with extraction data."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            if date:
                await cur.execute(
                    f"""SELECT DISTINCT e.{', e.'.join(_EVENT_COLUMNS)} FROM wa_events e
                        JOIN wa_event_documents d ON d.event_id = e.id
                        WHERE e.client_id = %s AND DATE(e.created_at) = %s
                          AND d.doc_type IS NOT NULL AND d.doc_type NOT IN ('other', 'Unreadable')
                        ORDER BY e.created_at ASC""",
                    (seller_id, date),
                )
            else:
                await cur.execute(
                    f"""SELECT DISTINCT e.{', e.'.join(_EVENT_COLUMNS)} FROM wa_events e
                        JOIN wa_event_documents d ON d.event_id = e.id
                        WHERE e.client_id = %s
                          AND d.doc_type IS NOT NULL AND d.doc_type NOT IN ('other', 'Unreadable')
                        ORDER BY e.created_at ASC""",
                    (seller_id,),
                )
            rows = await cur.fetchall()
    messages = [_event_row_to_dict(r, _EVENT_COLUMNS) for r in rows]
    return await _enrich_messages(messages)


async def get_stats_for_date(group_id: str, date: str, seller_id: str) -> dict:
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """SELECT
                    COUNT(*) as messages_today,
                    SUM(CASE WHEN category = 'LISTING_CREATION' THEN 1 ELSE 0 END),
                    SUM(CASE WHEN category = 'DEAL_FINALIZATION' THEN 1 ELSE 0 END),
                    SUM(CASE WHEN category = 'DOCUMENT_SHARING' THEN 1 ELSE 0 END),
                    SUM(CASE WHEN category = 'PAYMENT_CLAIMS' THEN 1 ELSE 0 END)
                FROM wa_events
                WHERE client_id = %s AND DATE(created_at) = %s""",
                (seller_id, date),
            )
            row = await cur.fetchone()
    return {
        "messages_today": row[0] or 0,
        "listings_created_today": row[1] or 0,
        "deals_finalized_today": row[2] or 0,
        "documents_received_today": row[3] or 0,
        "payment_claims_today": row[4] or 0,
    }


async def get_stats_today(group_id: str, seller_id: str) -> dict:
    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    return await get_stats_for_date(group_id, today, seller_id)


# ── Summaries ────────────────────────────────────────────────────────────────

async def save_summary(summary: Summary) -> None:
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """INSERT INTO summaries (generated_at, window_date, seller_id, data)
                   VALUES (%s, %s, %s, %s)
                   ON DUPLICATE KEY UPDATE
                     generated_at = VALUES(generated_at),
                     data = VALUES(data)""",
                (summary.generated_at, summary.window, summary.seller_id,
                 summary.model_dump_json(exclude={"pending_actions"})),
            )


async def get_latest_summary(seller_id: str) -> dict | None:
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """SELECT data FROM summaries
                   WHERE seller_id = %s ORDER BY generated_at DESC LIMIT 1""",
                (seller_id,),
            )
            row = await cur.fetchone()
    return json.loads(row[0]) if row else None


async def get_summary_for_date(seller_id: str, date: str) -> dict | None:
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """SELECT data FROM summaries
                   WHERE seller_id = %s AND window_date = %s
                   ORDER BY generated_at DESC LIMIT 1""",
                (seller_id, date),
            )
            row = await cur.fetchone()
    return json.loads(row[0]) if row else None


async def get_previous_summary(seller_id: str, before_date: str) -> dict | None:
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """SELECT data FROM summaries
                   WHERE seller_id = %s AND window_date < %s
                   ORDER BY window_date DESC, generated_at DESC LIMIT 1""",
                (seller_id, before_date),
            )
            row = await cur.fetchone()
    return json.loads(row[0]) if row else None


async def get_recent_summaries(seller_id: str, before_date: str,
                               days: int = 15) -> list[dict]:
    """Return up to `days` prior daily summaries for this seller, strictly
    before `before_date`, ordered oldest→newest. Used as read-only context
    for the summariser prompt (does NOT seed today's bullets)."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """SELECT window_date, data FROM summaries
                   WHERE seller_id = %s AND window_date < %s
                   ORDER BY window_date DESC LIMIT %s""",
                (seller_id, before_date, int(days)),
            )
            rows = await cur.fetchall()
    out: list[dict] = []
    for wd, blob in rows:
        try:
            d = json.loads(blob)
            d["window"] = str(wd)
            out.append(d)
        except Exception:
            continue
    out.reverse()  # oldest first
    return out


# ── Shipment summaries ───────────────────────────────────────────────────────

async def save_shipment_summary(shipment_id: str, date: str, data: dict) -> None:
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """INSERT INTO shipment_summaries (shipment_id, window_date, generated_at, data)
                   VALUES (%s, %s, %s, %s)
                   ON DUPLICATE KEY UPDATE
                     generated_at = VALUES(generated_at),
                     data = VALUES(data)""",
                (shipment_id, date, data.get("generated_at", datetime.now(timezone.utc).isoformat()), json.dumps(data)),
            )


async def delete_shipment_summary(shipment_id: str, date: str) -> None:
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "DELETE FROM shipment_summaries WHERE shipment_id = %s AND window_date = %s",
                (shipment_id, date),
            )


async def get_shipment_summary_for_date(shipment_id: str, date: str) -> dict | None:
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """SELECT data FROM shipment_summaries
                   WHERE shipment_id = %s AND window_date = %s
                   ORDER BY generated_at DESC LIMIT 1""",
                (shipment_id, date),
            )
            row = await cur.fetchone()
    return json.loads(row[0]) if row else None


async def get_previous_shipment_summary(shipment_id: str, before_date: str) -> dict | None:
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """SELECT data FROM shipment_summaries
                   WHERE shipment_id = %s AND window_date < %s
                   ORDER BY window_date DESC, generated_at DESC LIMIT 1""",
                (shipment_id, before_date),
            )
            row = await cur.fetchone()
    return json.loads(row[0]) if row else None


# ── Processed days ───────────────────────────────────────────────────────────

async def is_day_processed(date: str, group_id: str, seller_id: str) -> bool:
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "SELECT 1 FROM processed_days WHERE date_val = %s AND group_id = %s",
                (date, group_id),
            )
            row = await cur.fetchone()
    return row is not None


async def mark_day_processed(date: str, group_id: str, message_count: int, seller_id: str) -> None:
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """INSERT INTO processed_days (date_val, group_id, processed_at, message_count, seller_id)
                   VALUES (%s, %s, %s, %s, %s)
                   ON DUPLICATE KEY UPDATE processed_at = VALUES(processed_at), message_count = VALUES(message_count)""",
                (date, group_id, datetime.now(timezone.utc).isoformat(), message_count, seller_id),
            )


async def unmark_day_processed(date: str, group_id: str, seller_id: str) -> None:
    """Remove processed flag AND delete messages/summaries/actions seeded for that date."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute("DELETE FROM processed_days WHERE date_val = %s AND group_id = %s", (date, group_id))
            # Delete documents first (FK), then events
            await cur.execute(
                """DELETE d FROM wa_event_documents d
                   JOIN wa_events e ON d.event_id = e.id
                   WHERE DATE(e.created_at) = %s AND e.group_id = %s""",
                (date, group_id),
            )
            await cur.execute("DELETE FROM wa_events WHERE DATE(created_at) = %s AND group_id = %s", (date, group_id))
            await cur.execute("DELETE FROM summaries WHERE window_date = %s AND seller_id = %s", (date, seller_id))
            await cur.execute("DELETE FROM pending_actions WHERE since = %s AND seller_id = %s", (date, seller_id))


async def get_processed_days(group_id: str, seller_id: str) -> list[dict]:
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "SELECT date_val, message_count, processed_at FROM processed_days WHERE group_id = %s ORDER BY date_val",
                (group_id,),
            )
            rows = await cur.fetchall()
    return [{"date": r[0], "message_count": r[1], "processed_at": r[2]} for r in rows]


async def get_distinct_dates_for_seller(seller_id: str, shipment_id: str | None = None) -> list[str]:
    """Return sorted distinct message dates from wa_events for a seller.
    If shipment_id is given, only dates with messages referencing that shipment are returned.
    """
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            if shipment_id:
                await cur.execute(
                    """SELECT DISTINCT DATE(created_at) AS d FROM wa_events
                       WHERE client_id = %s
                         AND (
                           JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.shipment_id')) = %s
                           OR JSON_CONTAINS(JSON_EXTRACT(metadata, '$.shipment_ids'), JSON_QUOTE(%s))
                         )
                       ORDER BY d""",
                    (seller_id, shipment_id, shipment_id),
                )
            else:
                await cur.execute(
                    "SELECT DISTINCT DATE(created_at) AS d FROM wa_events WHERE client_id = %s ORDER BY d",
                    (seller_id,),
                )
            rows = await cur.fetchall()
    return [str(r[0]) for r in rows if r[0] is not None]


# ── Seller lookups ───────────────────────────────────────────────────────────

async def get_seller_ids_for_shipment(shipment_id: str) -> list[str]:
    """Return all distinct seller IDs that have messages referencing shipment_id."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """SELECT DISTINCT client_id FROM wa_events
                   WHERE JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.shipment_id')) = %s
                      OR JSON_CONTAINS(JSON_EXTRACT(metadata, '$.shipment_ids'), JSON_QUOTE(%s))""",
                (shipment_id, shipment_id),
            )
            rows = await cur.fetchall()
    return [str(r[0]) for r in rows if r[0] is not None]


async def get_all_sellers() -> list[dict]:
    """Return all sellers ordered by name."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute("SELECT id, name, external_ref AS chat_id, status AS source, created_at, input_dir FROM channels ORDER BY name")
            rows = await cur.fetchall()
            return [dict(r) for r in rows]


async def get_seller_by_id(seller_id: str) -> dict | None:
    """Return a single seller row by primary key, or None."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            await cur.execute(
                """SELECT s.id, s.name, s.external_ref AS chat_id, s.status AS source, s.created_at, s.input_dir,
                          et.slug AS entity_type_slug
                   FROM channels s
                   LEFT JOIN entity_types et ON et.id = s.entity_type_id
                   WHERE s.id = %s LIMIT 1""",
                (seller_id,),
            )
            row = await cur.fetchone()
            return dict(row) if row else None


async def get_seller_by_chat_id(chat_id: str, owner_user_id: str | None = None) -> dict | None:
    """Return a single seller row by WhatsApp group chat_id, optionally scoped to owner."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            if owner_user_id:
                await cur.execute(
                    "SELECT id, name, external_ref AS chat_id, status AS source, created_at, input_dir, owner_user_id FROM channels WHERE external_ref = %s AND owner_user_id = %s LIMIT 1",
                    (chat_id, owner_user_id),
                )
            else:
                await cur.execute(
                    "SELECT id, name, external_ref AS chat_id, status AS source, created_at, input_dir, owner_user_id FROM channels WHERE external_ref = %s LIMIT 1",
                    (chat_id,),
                )
            row = await cur.fetchone()
            return dict(row) if row else None


async def create_live_seller_for_owner(chat_id: str, owner_user_id: str, name: str | None = None) -> int:
    """Create a fresh 'live' seller row owned by `owner_user_id` for a new WhatsApp group.
    Returns the new seller.id. Called by /ingest when a non-admin's Baileys session sees
    a group we've never mapped before."""
    pool = await get_pool()
    display = (name or chat_id).strip() or chat_id
    created_at = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            # Make the name unique per-owner by appending the chat_id if a collision would occur.
            await cur.execute(
                "SELECT id FROM channels WHERE name = %s AND owner_user_id = %s LIMIT 1",
                (display, owner_user_id),
            )
            existing = await cur.fetchone()
            if existing:
                # Same name already exists for this owner but different chat_id — disambiguate.
                display = f"{display} ({chat_id[:8]})"
            await cur.execute(
                """INSERT INTO channels (name, external_ref, status, created_at, owner_user_id)
                   VALUES (%s, %s, 'live', %s, %s)""",
                (display, chat_id, created_at, owner_user_id),
            )
            return cur.lastrowid


async def get_id_by_seller(seller_name: str) -> str | None:
    """Return the integer id for a seller by display name, or None."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "SELECT id FROM channels WHERE name = %s LIMIT 1",
                (seller_name,),
            )
            row = await cur.fetchone()
            return row[0] if row else None


# ── Clear data ───────────────────────────────────────────────────────────────

async def clear_all_data(seller_id: str) -> None:
    """Wipe everything for a seller — used for hard reset only."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "DELETE d FROM wa_event_documents d JOIN wa_events e ON d.event_id = e.id WHERE e.client_id = %s",
                (seller_id,),
            )
            await cur.execute("DELETE FROM wa_events WHERE client_id = %s", (seller_id,))
            await cur.execute("DELETE FROM summaries WHERE seller_id = %s", (seller_id,))
            await cur.execute("DELETE FROM processed_days WHERE seller_id = %s", (seller_id,))
            await cur.execute("DELETE FROM pending_actions WHERE seller_id = %s", (seller_id,))


async def clear_seller_data(group_id: str, seller_id: str) -> None:
    """Wipe all simulation data for a single seller."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute("DELETE FROM summaries WHERE seller_id = %s", (seller_id,))
            await cur.execute("DELETE FROM processed_days WHERE group_id = %s", (group_id,))
            await cur.execute("DELETE FROM pending_actions WHERE seller_id = %s", (seller_id,))
            await cur.execute("DELETE FROM transactions WHERE seller_id = %s", (seller_id,))
      


# ── Transactions ─────────────────────────────────────────────────────────────

_TXN_JSON_FIELDS = ("sh_ids", "vehicle_numbers", "grouping_signals", "timeline", "documents", "claims", "message_ids")


def _parse_txn_row(d: dict) -> dict:
    for f in _TXN_JSON_FIELDS:
        val = d.get(f)
        if isinstance(val, str):
            try:
                d[f] = json.loads(val)
            except Exception:
                d[f] = [] if f != "grouping_signals" else {}
        elif val is None:
            d[f] = [] if f != "grouping_signals" else {}
    # Convert Decimal to float for JSON serialization
    for f in ("quantity_mt", "quantity_actual_mt", "agreed_rate_inr", "invoice_amount_inr",
              "total_deductions_inr", "net_payable_inr", "total_value_inr"):
        if d.get(f) is not None:
            d[f] = float(d[f])
    return d


_TXN_COLUMNS = [
    "transaction_id", "seller_id", "transaction_category",
    "invoice_number", "invoice_date", "sh_id", "sh_ids", "listing_id",
    "vehicle_number", "vehicle_numbers", "material", "material_normalized",
    "quantity_mt", "quantity_actual_mt", "agreed_rate_inr",
    "invoice_amount_inr", "total_deductions_inr", "net_payable_inr",
    "total_value_inr", "status", "lifecycle_stage", "llm_summary",
    "grouping_signals", "timeline", "documents", "claims", "message_ids",
    "created_at",
]


async def save_transactions(seller_id: str, transactions: list[dict]) -> None:
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute("DELETE FROM transactions WHERE seller_id = %s", (seller_id,))
            for t in transactions:
                await cur.execute(
                    """INSERT INTO transactions (
                        transaction_id, seller_id, transaction_category,
                        invoice_number, invoice_date, sh_id, sh_ids, listing_id,
                        vehicle_number, vehicle_numbers, material, material_normalized,
                        quantity_mt, quantity_actual_mt, agreed_rate_inr,
                        invoice_amount_inr, total_deductions_inr, net_payable_inr,
                        total_value_inr, status, lifecycle_stage, llm_summary,
                        grouping_signals, timeline, claims, message_ids, created_at
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
                    (
                        t["transaction_id"], seller_id, t.get("transaction_category", "scrap"),
                        t.get("invoice_number"), t.get("invoice_date"),
                        t.get("sh_id"), json.dumps(t.get("sh_ids", [])),
                        t.get("listing_id"), t.get("vehicle_number"),
                        json.dumps(t.get("vehicle_numbers", [])),
                        t.get("material"), t.get("material_normalized"),
                        t.get("quantity_mt"), t.get("quantity_actual_mt"),
                        t.get("agreed_rate_inr"), t.get("invoice_amount_inr"),
                        t.get("total_deductions_inr"), t.get("net_payable_inr"),
                        t.get("total_value_inr"), t.get("status", "active"),
                        t.get("lifecycle_stage", "negotiating"), t.get("llm_summary"),
                        json.dumps(t.get("grouping_signals", {})),
                        json.dumps(t.get("timeline", [])),
                        json.dumps(t.get("claims", [])),
                        json.dumps(t.get("message_ids", [])),
                        datetime.now(timezone.utc).isoformat(),
                    ),
                )


async def get_transactions(seller_id: str) -> list[dict]:
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                f"SELECT {', '.join(_TXN_COLUMNS)} FROM transactions WHERE seller_id = %s ORDER BY created_at ASC",
                (seller_id,),
            )
            rows = await cur.fetchall()
        # Hydrate documents from wa_event_documents (source of truth).
        # transactions.documents JSON is legacy; the incremental linker only
        # writes bare doc-ids there. UI expects rich objects, so we join.
        txn_ids = [r[0] for r in rows]
        docs_by_txn: dict[str, list[dict]] = {}
        if txn_ids:
            async with conn.cursor() as cur:
                placeholders = ",".join(["%s"] * len(txn_ids))
                await cur.execute(
                    f"""SELECT id, transaction_id, filename, doc_type, sh_id,
                              invoice_number, vehicle_number, material,
                              quantity_kg, rate_per_kg, total_amount,
                              raw_text, s3_url, file_size
                         FROM wa_event_documents
                        WHERE transaction_id IN ({placeholders})
                        ORDER BY id ASC""",
                    txn_ids,
                )
                for d in await cur.fetchall():
                    (did, tid, fn, dt, sh, inv, veh, mat, qkg, rpk, tot,
                     rtxt, s3u, fsz) = d
                    docs_by_txn.setdefault(str(tid), []).append({
                        "id": int(did),
                        "filename": fn,
                        "document_type": dt,
                        "shipment_id": sh,
                        "invoice_number": inv,
                        "vehicle_number": veh,
                        "material": mat,
                        "quantity_kg": float(qkg) if qkg is not None else None,
                        "rate_per_kg": float(rpk) if rpk is not None else None,
                        "total_amount": float(tot) if tot is not None else None,
                        "s3_url": s3u,
                        "file_size": int(fsz) if fsz is not None else None,
                        "document_extraction": {"summary": rtxt},
                    })
    out = [_parse_txn_row(dict(zip(_TXN_COLUMNS, r))) for r in rows]
    for t in out:
        t["documents"] = docs_by_txn.get(str(t["transaction_id"]), [])
    return out


async def delete_transactions(seller_id: str) -> None:
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute("DELETE FROM transactions WHERE seller_id = %s", (seller_id,))


async def reassign_txn_document(
    seller_id: str, from_txn_id: str, to_txn_id: str, doc_id: int,
) -> bool:
    """Move a wa_event_documents row from one of the seller's transactions to another."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """UPDATE wa_event_documents SET transaction_id = %s
                    WHERE id = %s AND transaction_id = %s
                      AND (SELECT COUNT(*) FROM transactions
                            WHERE seller_id = %s AND transaction_id IN (%s, %s)) = 2""",
                (to_txn_id, doc_id, from_txn_id, seller_id, from_txn_id, to_txn_id),
            )
            return cur.rowcount > 0


# ── Pending actions CRUD ────────────────────────────────────────────────────

async def get_open_actions(seller_id: str, source: str | None = None,
                           recent_days: int | None = None) -> list[dict]:
    """Return open pending_actions for a seller.

    recent_days: if given, only include actions where updated_at is within the
    last N days. Used by the summarizer to keep the prompt focused on
    currently-relevant items (old dormant actions add noise without value).
    """
    pool = await get_pool()
    clauses = ["seller_id = %s", "status = 'open'"]
    params: list = [seller_id]
    if source:
        clauses.append("source = %s")
        params.append(source)
    if recent_days is not None:
        # Keep if updated OR created within the window. updated_at is often
        # NULL (only update_action writes it); since is always set.
        clauses.append(
            "(STR_TO_DATE(LEFT(updated_at, 10), '%%Y-%%m-%%d') "
            f"     >= DATE_SUB(CURDATE(), INTERVAL {int(recent_days)} DAY)"
            " OR STR_TO_DATE(LEFT(since, 10), '%%Y-%%m-%%d') "
            f"     >= DATE_SUB(CURDATE(), INTERVAL {int(recent_days)} DAY))"
        )
    where = " AND ".join(clauses)
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                f"""SELECT id, seller_id, source, type, description, material, reference,
                          status, since, resolved_at, resolved_reason, resolved_by, updated_at
                   FROM pending_actions
                   WHERE {where} ORDER BY since ASC""",
                params,
            )
            rows = await cur.fetchall()
    cols = ["id", "seller_id", "source", "type", "description", "material", "reference",
            "status", "since", "resolved_at", "resolved_reason", "resolved_by", "updated_at"]
    return [dict(zip(cols, r)) for r in rows]


async def get_actions_as_of_date(seller_id: str, date: str) -> list[dict]:
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """SELECT id, seller_id, type, description, material, reference,
                          status, since, resolved_at, resolved_reason, resolved_by, updated_at
                   FROM pending_actions
                   WHERE seller_id = %s AND since <= %s
                   ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END, since ASC""",
                (seller_id, date),
            )
            rows = await cur.fetchall()
    cols = ["id", "seller_id", "type", "description", "material", "reference",
            "status", "since", "resolved_at", "resolved_reason", "resolved_by", "updated_at"]
    return [dict(zip(cols, r)) for r in rows]


async def get_actions_for_seller(seller_id: str, limit: int = 50) -> list[dict]:
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """SELECT id, seller_id, type, description, material, reference,
                          status, since, resolved_at, resolved_reason, resolved_by, updated_at
                   FROM pending_actions
                   WHERE seller_id = %s
                   ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END, since DESC
                   LIMIT %s""",
                (seller_id, limit),
            )
            rows = await cur.fetchall()
    cols = ["id", "seller_id", "type", "description", "material", "reference",
            "status", "since", "resolved_at", "resolved_reason", "resolved_by", "updated_at"]
    return [dict(zip(cols, r)) for r in rows]


async def _log_action_event(
    cur, action_id: str, event: str, timestamp: str,
    description: str | None = None, material: str | None = None,
    reference: str | None = None, reason: str | None = None,
) -> None:
    await cur.execute(
        """INSERT INTO action_history (action_id, event, description, material, reference, reason, timestamp)
           VALUES (%s, %s, %s, %s, %s, %s, %s)""",
        (action_id, event, description, material, reference, reason, timestamp),
    )


async def create_action(
    seller_id: str,
    action_type: str,
    description: str,
    since: str,
    material: str | None = None,
    reference: str | None = None,
    action_id: str | None = None,
    source: str = "whatsapp",
) -> str:
    action_id = action_id or str(uuid.uuid4())
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """INSERT IGNORE INTO pending_actions (id, seller_id, source, type, description, material, reference, status, since)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, 'open', %s)""",
                (action_id, seller_id, source, action_type, description, material, reference, since),
            )
            if cur.rowcount > 0:
                await _log_action_event(cur, action_id, "created", since,
                                        description=description, material=material, reference=reference)
    return action_id


async def resolve_action(
    action_id: str,
    resolved_at: str,
    resolved_reason: str,
    resolved_by: str,
) -> bool:
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """UPDATE pending_actions
                   SET status = 'resolved', resolved_at = %s, resolved_reason = %s, resolved_by = %s
                   WHERE id = %s AND status = 'open'""",
                (resolved_at, resolved_reason, resolved_by, action_id),
            )
            if cur.rowcount > 0:
                await _log_action_event(cur, action_id, "resolved", resolved_at, reason=resolved_reason)
            return cur.rowcount > 0


async def delete_actions_for_shipment(seller_id: str, shipment_id: str) -> int:
    """Hard-delete all open pending_actions for seller_id that reference shipment_id."""
    pool = await get_pool()
    sh_upper = shipment_id.upper()
    pattern = f"%{sh_upper}%"
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """DELETE FROM pending_actions
                   WHERE seller_id = %s AND status = 'open'
                     AND (UPPER(reference) LIKE %s OR UPPER(description) LIKE %s)""",
                (seller_id, pattern, pattern),
            )
            return cur.rowcount


async def delete_actions_for_date(seller_id: str, since_date: str, source: str) -> int:
    """Hard-delete all LLM-created pending_actions for seller_id with since = since_date and source.
    Used by force-replay to start fresh without accumulating duplicates across runs."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """DELETE FROM pending_actions
                   WHERE seller_id = %s AND since = %s AND source = %s AND resolved_by = 'llm'""",
                (seller_id, since_date, source),
            )
            return cur.rowcount


async def update_action(
    action_id: str,
    description: str,
    material: str | None,
    reference: str | None,
    updated_at: str,
) -> bool:
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                "SELECT description, material, reference FROM pending_actions WHERE id = %s AND status = 'open'",
                (action_id,),
            )
            row = await cur.fetchone()
            if not row:
                return False
            if row[0] == description and row[1] == material and row[2] == reference:
                return False
            await cur.execute(
                """UPDATE pending_actions
                   SET description = %s, material = %s, reference = %s, updated_at = %s
                   WHERE id = %s AND status = 'open'""",
                (description, material, reference, updated_at, action_id),
            )
            await _log_action_event(cur, action_id, "updated", updated_at,
                                    description=description, material=material, reference=reference)
    return True


async def get_action_by_id(action_id: str) -> dict | None:
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """SELECT id, seller_id, type, description, material, reference,
                          status, since, resolved_at, resolved_reason, resolved_by, updated_at
                   FROM pending_actions WHERE id = %s""",
                (action_id,),
            )
            row = await cur.fetchone()
    if not row:
        return None
    cols = ["id", "seller_id", "type", "description", "material", "reference",
            "status", "since", "resolved_at", "resolved_reason", "resolved_by", "updated_at"]
    return dict(zip(cols, row))


async def get_action_history(action_id: str) -> list[dict]:
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """SELECT id, action_id, event, description, material, reference, reason, timestamp
                   FROM action_history WHERE action_id = %s ORDER BY timestamp ASC""",
                (action_id,),
            )
            rows = await cur.fetchall()
    cols = ["id", "action_id", "event", "description", "material", "reference", "reason", "timestamp"]
    return [dict(zip(cols, r)) for r in rows]


# ── Extracted filenames (for resume) ─────────────────────────────────────────

async def get_extracted_filenames(seller_id: str) -> dict[str, dict]:
    """Return {filename -> extraction_dict} for all documents already in MySQL for this seller."""
    pool = await get_pool()
    result: dict[str, dict] = {}
    async with pool.acquire() as conn:
        async with conn.cursor() as cur:
            await cur.execute(
                """SELECT wed.filename, wed.doc_type, wed.invoice_number, wed.ewb_number,
                          wed.vehicle_number, wed.material, wed.quantity_kg, wed.rate_per_kg,
                          wed.total_amount, wed.sh_id, wed.doc_date, wed.raw_text, wed.ocr_content
                   FROM wa_event_documents wed
                   JOIN wa_events we ON we.id = wed.event_id
                   WHERE we.seller_id = %s AND wed.filename IS NOT NULL AND wed.filename <> ''""",
                (seller_id,),
            )
            rows = await cur.fetchall()
            for row in rows:
                (filename, doc_type, invoice_number, ewb_number, vehicle_number,
                 material, quantity_kg, rate_per_kg, total_amount, sh_id,
                 doc_date, raw_text, ocr_content) = row
                result[filename] = {
                    "doc_type": doc_type,
                    "invoice_number": invoice_number,
                    "ewb_number": ewb_number,
                    "vehicle_number": vehicle_number,
                    "material": material,
                    "quantity_kg": float(quantity_kg) if quantity_kg is not None else None,
                    "rate_per_kg": float(rate_per_kg) if rate_per_kg is not None else None,
                    "total_amount": float(total_amount) if total_amount is not None else None,
                    "sh_id": sh_id,
                    "date": str(doc_date) if doc_date else None,
                    "raw_text": raw_text,
                    "ocr_content": ocr_content,
                }
    return result
