import { NextRequest, NextResponse } from "next/server";
import type mysql from "mysql2/promise";
import { getPool } from "@/lib/db";
import { getSessionUser } from "@/lib/session";

/** POST /api/prompts/:id/toggle — flip `enabled`. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "not authenticated" }, { status: 401 });
  const { id: idStr } = await ctx.params;
  const id = Number(idStr);
  const pool = await getPool();
  const [rows] = await pool.execute<mysql.RowDataPacket[]>(
    "SELECT user_id, enabled FROM user_prompts WHERE id = ? LIMIT 1", [id]
  );
  const r = rows[0];
  if (!r) return NextResponse.json({ error: "not found" }, { status: 404 });
  if (!user.isAdmin && String(r.user_id) !== user.id) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  const newEnabled = !r.enabled;
  await pool.execute("UPDATE user_prompts SET enabled = ? WHERE id = ?", [newEnabled ? 1 : 0, id]);
  return NextResponse.json({ id, enabled: newEnabled });
}
