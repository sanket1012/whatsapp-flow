import { NextRequest, NextResponse } from "next/server";
import type mysql from "mysql2/promise";
import { getPool } from "@/lib/db";
import { getSessionUser } from "@/lib/session";

/** Return the Gmail-connect status of each of the caller's entities. */
export async function GET(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "not authenticated" }, { status: 401 });

  const pool = await getPool();
  // Show all rows for admin, only own for a normal user.
  const where = user.isAdmin ? "" : " WHERE user_id = ?";
  const params: string[] = user.isAdmin ? [] : [user.id];
  const [rows] = await pool.execute<mysql.RowDataPacket[]>(
    `SELECT entity_type_id, user_id, email, updated_at FROM user_gmail_tokens${where}`,
    params
  );
  return NextResponse.json({
    connections: rows.map((r) => ({
      entity_type_id: Number(r.entity_type_id),
      user_id: String(r.user_id),
      email: String(r.email),
      updated_at: r.updated_at ? String(r.updated_at) : null,
    })),
  });
}
