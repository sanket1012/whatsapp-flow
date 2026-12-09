import { NextRequest, NextResponse } from "next/server";
import type mysql from "mysql2/promise";
import { getPool } from "@/lib/db";
import { getSessionUser } from "@/lib/session";

export async function POST(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "not authenticated" }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const entityTypeId = Number(body.entity_type_id);
  if (!entityTypeId) return NextResponse.json({ error: "entity_type_id required" }, { status: 400 });

  const pool = await getPool();
  // Non-admins can only disconnect their own connections.
  const [existing] = await pool.execute<mysql.RowDataPacket[]>(
    "SELECT user_id FROM user_gmail_tokens WHERE entity_type_id = ?",
    [entityTypeId]
  );
  const row = (existing as mysql.RowDataPacket[])[0];
  if (!row) return NextResponse.json({ ok: true });
  if (!user.isAdmin && String(row.user_id) !== user.id) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  await pool.execute("DELETE FROM user_gmail_tokens WHERE entity_type_id = ?", [entityTypeId]);
  return NextResponse.json({ ok: true });
}
