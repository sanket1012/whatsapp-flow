import { NextRequest, NextResponse } from "next/server";
import type mysql from "mysql2/promise";
import { getPool } from "@/lib/db";
import { getSessionUser } from "@/lib/session";

async function loadOwned(pool: mysql.Pool, id: number, userId: string, isAdmin: boolean): Promise<mysql.RowDataPacket | null> {
  const [rows] = await pool.execute<mysql.RowDataPacket[]>(
    "SELECT * FROM user_prompts WHERE id = ? LIMIT 1", [id]
  );
  const r = rows[0];
  if (!r) return null;
  if (!isAdmin && String(r.user_id) !== userId) return null;
  return r;
}

/** GET /api/prompts/:id — single prompt (owner or admin). */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "not authenticated" }, { status: 401 });
  const { id: idStr } = await ctx.params;
  const id = Number(idStr);
  const pool = await getPool();
  const row = await loadOwned(pool, id, user.id, user.isAdmin);
  if (!row) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({
    prompt: {
      id: Number(row.id),
      user_id: String(row.user_id),
      resource_type: String(row.resource_type),
      resource_id: row.resource_id ? String(row.resource_id) : null,
      resource_scope: String(row.resource_scope),
      template_id: Number(row.template_id),
      name: String(row.name),
      values: typeof row.values_json === "string" ? JSON.parse(row.values_json) : row.values_json,
      version: Number(row.version),
      is_active: !!row.is_active,
      enabled: !!row.enabled,
    },
  });
}

/** PATCH /api/prompts/:id — update the row in place, no history rows. */
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "not authenticated" }, { status: 401 });
  const { id: idStr } = await ctx.params;
  const id = Number(idStr);
  const body = await req.json().catch(() => ({}));

  const pool = await getPool();
  const existing = await loadOwned(pool, id, user.id, user.isAdmin);
  if (!existing) return NextResponse.json({ error: "not found" }, { status: 404 });

  const name = body.name != null ? String(body.name) : String(existing.name);
  const values = body.values ?? (typeof existing.values_json === "string"
    ? JSON.parse(existing.values_json) : existing.values_json);
  const nextV = Number(existing.version) + 1;

  await pool.execute(
    `UPDATE user_prompts
        SET name = ?, values_json = ?, version = ?, is_active = 1, enabled = 1,
            created_by = ?, created_at = CURRENT_TIMESTAMP
      WHERE id = ?`,
    [name, JSON.stringify(values), nextV, user.id, id]
  );
  return NextResponse.json({ id, version: nextV, is_active: true, enabled: true });
}

/** DELETE /api/prompts/:id — hard-delete the row so the slot goes back to fallback. */
export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "not authenticated" }, { status: 401 });
  const { id: idStr } = await ctx.params;
  const id = Number(idStr);
  const pool = await getPool();
  const row = await loadOwned(pool, id, user.id, user.isAdmin);
  if (!row) return NextResponse.json({ error: "not found" }, { status: 404 });
  await pool.execute("DELETE FROM user_prompts WHERE id = ?", [id]);
  return NextResponse.json({ ok: true });
}
