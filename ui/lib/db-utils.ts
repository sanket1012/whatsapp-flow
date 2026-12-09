import type mysql from "mysql2/promise";
import { getPool } from "./db";
import { Results, Message as ResultsMessage } from "./types";

function parseJson(value: any): any {
  if (value == null) return {};
  if (typeof value === "string") {
    try { return JSON.parse(value); } catch { return {}; }
  }
  return value;
}

function formatTimestamp(value: string | Date | null): string | null {
  if (!value) return null;
  // MySQL DATETIME has no timezone. When mysql2 returns a Date object it reflects
  // the server's local timezone, so use UTC getters to read the stored value as-is.
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    const y  = value.getUTCFullYear();
    const mo = String(value.getUTCMonth() + 1).padStart(2, "0");
    const d  = String(value.getUTCDate()).padStart(2, "0");
    const h  = String(value.getUTCHours()).padStart(2, "0");
    const mi = String(value.getUTCMinutes()).padStart(2, "0");
    const s  = String(value.getUTCSeconds()).padStart(2, "0");
    return `${y}-${mo}-${d}T${h}:${mi}:${s}Z`;
  }
  // String path: if no T separator, treat as naive UTC
  const str = value.includes("T") ? value : value.replace(" ", "T") + "Z";
  const date = new Date(str);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

export interface MemberRow {
  name: string;
  role: string;
}

export interface SellerRow {
  id: string;
  name: string;
  chat_id: string | null;
  source: string | null;
}

export interface ActionRow {
  id: string;
  seller: string;
  type: string;
  description: string;
  material: string | null;
  reference: string | null;
  status: string;
  since: string;
  resolved_at: string | null;
  resolved_reason: string | null;
  resolved_by: string | null;
  updated_at: string | null;
}

export async function getSellerById(sellerId: string): Promise<SellerRow | null> {
  const pool = await getPool();
  const [rows] = await pool.execute<mysql.RowDataPacket[]>(
    "SELECT id, name, external_ref AS chat_id, status AS source FROM channels WHERE id = ? LIMIT 1",
    [sellerId]
  );
  if (!rows[0]) return null;
  return {
    id: String(rows[0].id),
    name: String(rows[0].name),
    chat_id: rows[0].chat_id ? String(rows[0].chat_id) : null,
    source: rows[0].source ? String(rows[0].source) : null,
  };
}

export async function getSellerByChatId(chatId: string): Promise<SellerRow | null> {
  const pool = await getPool();
  const [rows] = await pool.execute<mysql.RowDataPacket[]>(
    "SELECT id, name, external_ref AS chat_id, status AS source FROM channels WHERE external_ref = ? LIMIT 1",
    [chatId]
  );
  if (!rows[0]) return null;
  return {
    id: String(rows[0].id),
    name: String(rows[0].name),
    chat_id: rows[0].chat_id ? String(rows[0].chat_id) : null,
    source: rows[0].source ? String(rows[0].source) : null,
  };
}

export async function insertLiveSeller(sellerId: string, name: string, chatId: string): Promise<void> {
  const pool = await getPool();
  const createdAt = new Date().toISOString().slice(0, 10);
  await pool.execute(
    `INSERT INTO channels (id, name, external_ref, status, created_at)
     VALUES (?, ?, ?, 'live', ?)
     ON DUPLICATE KEY UPDATE name = VALUES(name), external_ref = VALUES(external_ref), status = 'live'`,
    [sellerId, name, chatId, createdAt]
  );
}

export async function getSavedMembers(sellerId: string): Promise<MemberRow[]> {
  const pool = await getPool();
  const [rows] = await pool.execute<mysql.RowDataPacket[]>(
    `SELECT u.display_name AS name, gm.role
     FROM group_members gm
     JOIN users u ON u.id = gm.user_id
     WHERE gm.seller_id = ?
     ORDER BY u.display_name ASC`,
    [sellerId]
  );
  return rows.map((row) => ({ name: String(row.name), role: String(row.role) }));
}

export async function saveMembers(sellerId: string, members: MemberRow[]): Promise<void> {
  const pool = await getPool();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.execute("DELETE FROM group_members WHERE seller_id = ?", [sellerId]);
    for (const member of members) {
      if (!member.name.trim()) continue;
      await conn.execute(
        "INSERT IGNORE INTO users (display_name, role) VALUES (?, 'other')",
        [member.name]
      );
      const [rows] = await conn.execute<mysql.RowDataPacket[]>(
        "SELECT id FROM users WHERE display_name = ? LIMIT 1",
        [member.name]
      );
      const userId = rows[0]?.id;
      if (userId) {
        await conn.execute(
          "INSERT INTO group_members (seller_id, user_id, role) VALUES (?, ?, ?)",
          [sellerId, userId, member.role ?? "other"]
        );
      }
    }
    await conn.commit();
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

export async function getSenderNamesForSeller(sellerId: string): Promise<string[]> {
  const pool = await getPool();
  const [rows] = await pool.execute<mysql.RowDataPacket[]>(
    `SELECT DISTINCT actor_name AS sender
     FROM wa_events
     WHERE seller_id = ? AND actor_name IS NOT NULL AND actor_name != ''
     ORDER BY actor_name ASC`,
    [sellerId]
  );
  return rows.map((row) => String(row.sender));
}

export async function buildResultsForSeller(sellerId: string): Promise<Results> {
  const seller = await getSellerById(sellerId);
  const pool = await getPool();
  const [rows] = await pool.execute<mysql.RowDataPacket[]>(
    `SELECT id, created_at, actor_name, message_text, category, sub_category, metadata, message_type
     FROM wa_events
     WHERE seller_id = ?
     ORDER BY created_at ASC`,
    [sellerId]
  );

  const eventIds = rows.map((row) => row.id).filter(Boolean);
  const attachmentMap = new Map<number, string[]>();
  if (eventIds.length > 0) {
    const [attachments] = await pool.execute<mysql.RowDataPacket[]>(
      `SELECT event_id, filename
       FROM wa_event_documents
       WHERE event_id IN (?)
       ORDER BY event_id ASC`,
      [eventIds]
    );
    for (const att of attachments) {
      const eventId = Number(att.event_id);
      if (!attachmentMap.has(eventId)) attachmentMap.set(eventId, []);
      attachmentMap.get(eventId)!.push(String(att.filename));
    }
  }

  const messages: ResultsMessage[] = rows.map((row) => {
    const metadata = parseJson(row.metadata);
    const attachments = attachmentMap.get(Number(row.id)) ?? [];
    return {
      id: Number(row.id),
      timestamp: formatTimestamp(row.created_at),
      sender: String(row.actor_name ?? "Unknown"),
      text: String(row.message_text ?? ""),
      attachments,
      is_system: String(row.message_type ?? "conversation") !== "conversation",
      is_deleted: false,
      category: String(row.category ?? "OTHER") as any,
      sub_category: row.sub_category ? String(row.sub_category) : null,
      confidence: "medium",
      extracted_data: metadata,
    };
  });

  const category_counts: Record<string, number> = {};
  const sub_category_counts: Record<string, number> = {};
  for (const msg of messages) {
    category_counts[msg.category] = (category_counts[msg.category] ?? 0) + 1;
    const sub = msg.sub_category ?? "unknown";
    sub_category_counts[sub] = (sub_category_counts[sub] ?? 0) + 1;
  }

  const dateValues = messages
    .map((m) => m.timestamp)
    .filter((d): d is string => Boolean(d));
  const dateRange = {
    from: dateValues.length ? dateValues[0].slice(0, 10) : null,
    to: dateValues.length ? dateValues[dateValues.length - 1].slice(0, 10) : null,
  };

  return {
    metadata: {
      source_file: seller?.name ?? "",
      group_name: seller?.name ?? "",
      total_messages: messages.length,
      date_range: dateRange,
      category_counts,
      sub_category_counts,
      generated_at: new Date().toISOString(),
    },
    messages,
  };
}

export async function getLiveMessagesForSeller(sellerId: string, limit: number): Promise<ResultsMessage[]> {
  const pool = await getPool();
  const [rows] = await pool.execute<mysql.RowDataPacket[]>(
    `SELECT id, created_at, actor_name, message_text, category, sub_category, metadata, message_type
     FROM wa_events
     WHERE seller_id = ?
     ORDER BY created_at ASC
     LIMIT ?`,
    [sellerId, limit]
  );

  const eventIds = rows.map((row) => row.id).filter(Boolean);
  const attachmentMap = new Map<number, string[]>();
  if (eventIds.length > 0) {
    const [attachments] = await pool.execute<mysql.RowDataPacket[]>(
      `SELECT event_id, filename
       FROM wa_event_documents
       WHERE event_id IN (?)`,
      [eventIds]
    );
    for (const att of attachments) {
      const eventId = Number(att.event_id);
      if (!attachmentMap.has(eventId)) attachmentMap.set(eventId, []);
      attachmentMap.get(eventId)!.push(String(att.filename));
    }
  }

  return rows.map((row) => {
    const metadata = parseJson(row.metadata);
    const attachments = attachmentMap.get(Number(row.id)) ?? [];
    return {
      id: Number(row.id),
      timestamp: formatTimestamp(row.created_at),
      sender: String(row.actor_name ?? "Unknown"),
      text: String(row.message_text ?? ""),
      attachments,
      is_system: String(row.message_type ?? "conversation") !== "conversation",
      is_deleted: false,
      category: String(row.category ?? "OTHER") as any,
      sub_category: row.sub_category ? String(row.sub_category) : null,
      confidence: "medium",
      extracted_data: metadata,
    };
  });
}

export async function getLatestSummaryForSeller(sellerId: string): Promise<{ summary_bullets: unknown[]; pending_actions: unknown[]; stats: unknown | null; generated_at: string | null }> {
  const pool = await getPool();
  const [rows] = await pool.execute<mysql.RowDataPacket[]>(
    `SELECT data, generated_at
     FROM summaries
     WHERE seller_id = ?
     ORDER BY generated_at DESC
     LIMIT 1`,
    [sellerId]
  );
  if (!rows[0]) {
    return { summary_bullets: [], pending_actions: [], stats: null, generated_at: null };
  }
  const blob = parseJson(rows[0].data) ?? {};
  const [actions] = await pool.execute<mysql.RowDataPacket[]>(
    `SELECT id, seller_id, type, description, material, reference,
            status, since, resolved_at, resolved_reason, resolved_by, updated_at
     FROM pending_actions
     WHERE seller_id = ? AND since <= ?
     ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END, since ASC`,
    [sellerId, String((blob as Record<string, unknown>).window ?? "")]
  );
  return {
    summary_bullets: (blob as Record<string, unknown[]>).summary_bullets ?? [],
    pending_actions: actions,
    stats: (blob as Record<string, unknown>).stats ?? null,
    generated_at: formatTimestamp(rows[0].generated_at),
  };
}

export async function getActionHistory(actionId: string): Promise<any[]> {
  const pool = await getPool();
  const [rows] = await pool.execute<mysql.RowDataPacket[]>(
    `SELECT id, action_id, event, description, material, reference, reason, timestamp
     FROM action_history
     WHERE action_id = ?
     ORDER BY timestamp ASC`,
    [actionId]
  );
  return rows.map((row) => ({
    id: Number(row.id),
    action_id: String(row.action_id),
    event: String(row.event),
    description: row.description ? String(row.description) : null,
    material: row.material ? String(row.material) : null,
    reference: row.reference ? String(row.reference) : null,
    reason: row.reason ? String(row.reason) : null,
    timestamp: formatTimestamp(row.timestamp),
  }));
}

export async function getActionsForSeller(sellerId: string, limit: number = 50, shipmentId?: string, source?: string): Promise<ActionRow[]> {
  const pool = await getPool();
  const params: (string | number)[] = [sellerId];
  let whereExtra = "";
  if (shipmentId) {
    whereExtra += " AND (reference = ? OR description LIKE ?)";
    params.push(shipmentId, `%${shipmentId}%`);
  }
  if (source) {
    whereExtra += " AND source = ?";
    params.push(source);
  }
  // Panel visibility window:
  //   - Open actions: shown if created OR touched within the last 10 days.
  //   - Resolved actions: shown only if resolved within the last 3 days;
  //     older resolutions are considered archive noise.
  // updated_at / resolved_at / since are stored as varchar, so we parse the
  // first 10 chars (YYYY-MM-DD prefix) into DATE for comparison.
  const [rows] = await pool.execute<mysql.RowDataPacket[]>(
    `SELECT id, seller_id, type, description, material, reference, status, since, resolved_at, resolved_reason, resolved_by, updated_at
     FROM pending_actions
     WHERE seller_id = ?${whereExtra}
       AND (
         (status = 'open'
          AND (
            STR_TO_DATE(LEFT(updated_at, 10), '%Y-%m-%d') >= DATE_SUB(CURDATE(), INTERVAL 15 DAY)
            OR STR_TO_DATE(LEFT(since, 10), '%Y-%m-%d')   >= DATE_SUB(CURDATE(), INTERVAL 15 DAY)
          ))
         OR
         (status = 'resolved'
          AND STR_TO_DATE(LEFT(resolved_at, 10), '%Y-%m-%d')
              >= DATE_SUB(CURDATE(), INTERVAL 3 DAY))
       )
     ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END, since DESC
     LIMIT ${Number(limit)}`,
    params
  );
  return rows.map((row) => ({
    id: String(row.id),
    seller: String(row.seller_id),
    type: String(row.type),
    description: String(row.description),
    material: row.material ? String(row.material) : null,
    reference: row.reference ? String(row.reference) : null,
    status: String(row.status),
    since: String(row.since),
    resolved_at: row.resolved_at ? String(row.resolved_at) : null,
    resolved_reason: row.resolved_reason ? String(row.resolved_reason) : null,
    resolved_by: row.resolved_by ? String(row.resolved_by) : null,
    updated_at: row.updated_at ? String(row.updated_at) : null,
  }));
}

export async function createAction(
  sellerId: string,
  type: string,
  description: string,
  since: string,
  material?: string | null,
  reference?: string | null
): Promise<string> {
  const pool = await getPool();
  const actionId = crypto.randomUUID();
  await pool.execute(
    `INSERT INTO pending_actions (id, seller_id, type, description, material, reference, status, since)
     VALUES (?, ?, ?, ?, ?, ?, 'open', ?)`,
    [actionId, sellerId, type, description, material || null, reference || null, since]
  );
  return actionId;
}

export async function resolveAction(
  actionId: string,
  resolvedAt: string,
  resolvedReason: string,
  resolvedBy: string
): Promise<boolean> {
  const pool = await getPool();
  const [result] = await pool.execute(
    `UPDATE pending_actions
     SET status = 'resolved', resolved_at = ?, resolved_reason = ?, resolved_by = ?
     WHERE id = ? AND status = 'open'`,
    [resolvedAt, resolvedReason, resolvedBy, actionId]
  );
  return (result as any).affectedRows > 0;
}
