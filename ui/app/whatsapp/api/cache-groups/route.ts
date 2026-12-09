import { NextRequest, NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { getSessionUser } from "@/lib/session";
import type mysql from "mysql2/promise";

interface GroupEntry {
  chat_id: string;
  name: string;
  message_count: number;
  last_message_at: string | null;
  seller_id: number | null;
  seller_status: string | null;
  last_classified_count: number;
  new_messages: number;
}

export async function GET(req: NextRequest) {
  try {
    const pool = await getPool();
    const entitySlug = req.nextUrl.searchParams.get("entity");
    const user = await getSessionUser(req);
    const ownerClause = user && !user.isAdmin ? " AND s.owner_user_id = ?" : "";
    const ownerParams: string[] = user && !user.isAdmin ? [user.id] : [];

    let query: string;
    let params: string[];

    if (entitySlug) {
      query = `SELECT s.id,
              s.name,
              s.external_ref AS chat_id,
              COALESCE(COUNT(w.id), 0) AS message_count,
              MAX(w.created_at) AS last_message_at,
              pj.status AS job_status,
              COALESCE(pj.classified_messages, 0) AS classified_messages
       FROM channels s
       JOIN entity_types et ON et.id = s.entity_type_id AND et.slug = ?
       LEFT JOIN wa_events w ON w.client_id = s.id
       LEFT JOIN (
         SELECT p.seller_id, p.status, p.classified_messages
         FROM processing_jobs p
         JOIN (
           SELECT seller_id, MAX(started_at) AS started_at
           FROM processing_jobs
           GROUP BY seller_id
         ) latest ON latest.seller_id = p.seller_id AND latest.started_at = p.started_at
       ) pj ON pj.seller_id = s.id
       WHERE s.status = 'live' AND s.external_ref IS NOT NULL${ownerClause}
       GROUP BY s.id, s.name, s.external_ref, pj.status, pj.classified_messages
       ORDER BY s.created_at DESC`;
      params = [entitySlug, ...ownerParams];
    } else {
      query = `SELECT s.id,
              s.name,
              s.external_ref AS chat_id,
              COALESCE(COUNT(w.id), 0) AS message_count,
              MAX(w.created_at) AS last_message_at,
              pj.status AS job_status,
              COALESCE(pj.classified_messages, 0) AS classified_messages
       FROM channels s
       LEFT JOIN wa_events w ON w.client_id = s.id
       LEFT JOIN (
         SELECT p.seller_id, p.status, p.classified_messages
         FROM processing_jobs p
         JOIN (
           SELECT seller_id, MAX(started_at) AS started_at
           FROM processing_jobs
           GROUP BY seller_id
         ) latest ON latest.seller_id = p.seller_id AND latest.started_at = p.started_at
       ) pj ON pj.seller_id = s.id
       WHERE s.status = 'live' AND s.external_ref IS NOT NULL${ownerClause}
       GROUP BY s.id, s.name, s.external_ref, pj.status, pj.classified_messages
       ORDER BY s.created_at DESC`;
      params = ownerParams;
    }

    const [rows] = await pool.execute<mysql.RowDataPacket[]>(query, params);

    const groups: GroupEntry[] = rows.map((row) => {
      const js: string = String(row.job_status ?? "idle");
      const status = js === "completed" ? "done" : js === "running" ? "running" : js === "error" ? "error" : "idle";
      const message_count = Number(row.message_count ?? 0);
      const classified_messages = Number(row.classified_messages ?? 0);
      const last_message_at = row.last_message_at
        ? new Date(row.last_message_at).toISOString()
        : null;

      return {
        chat_id: String(row.chat_id),
        name: String(row.name),
        message_count,
        last_message_at,
        seller_id: Number(row.id),
        seller_status: status,
        last_classified_count: classified_messages,
        new_messages: Math.max(0, message_count - classified_messages),
      };
    });

    return NextResponse.json(groups.sort((a, b) => b.message_count - a.message_count));
  } catch {
    return NextResponse.json([]);
  }
}
