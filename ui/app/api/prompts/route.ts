import { NextRequest, NextResponse } from "next/server";
import type mysql from "mysql2/promise";
import { getPool } from "@/lib/db";
import { getSessionUser } from "@/lib/session";

/**
 * GET /api/prompts
 *   ?template=classifier      (optional: filter by template slug)
 *   ?scope=group|entity|user_default   (optional)
 *   ?resource_id=<id>         (optional; required for scope=group|entity)
 *
 * Returns the user's prompts. Admins can query for others via ?user_id= (audit),
 * otherwise callers only see their own.
 */
export async function GET(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "not authenticated" }, { status: 401 });

  const templateSlug = req.nextUrl.searchParams.get("template");
  const scope = req.nextUrl.searchParams.get("scope");
  const resourceId = req.nextUrl.searchParams.get("resource_id");
  const targetUser = user.isAdmin ? (req.nextUrl.searchParams.get("user_id") ?? user.id) : user.id;

  const pool = await getPool();
  const where: string[] = ["up.user_id = ?"];
  const params: (string | number)[] = [targetUser];

  if (templateSlug) {
    where.push("pt.slug = ?");
    params.push(templateSlug);
  }
  if (scope) {
    where.push("up.resource_scope = ?");
    params.push(scope);
    if ((scope === "group" || scope === "entity") && resourceId) {
      where.push("up.resource_id = ?");
      params.push(resourceId);
    }
  }

  const [rows] = await pool.execute<mysql.RowDataPacket[]>(
    `SELECT up.id, up.user_id, up.resource_type, up.resource_id, up.resource_scope,
            up.template_id, pt.slug AS template_slug, pt.label AS template_label,
            up.name, up.values_json, up.version, up.is_active, up.enabled, up.created_at
       FROM user_prompts up
       JOIN prompt_templates pt ON pt.id = up.template_id
      WHERE ${where.join(" AND ")}
      ORDER BY up.template_id, up.version DESC`,
    params
  );

  return NextResponse.json({
    prompts: rows.map((r) => ({
      id: Number(r.id),
      user_id: String(r.user_id),
      resource_type: String(r.resource_type),
      resource_id: r.resource_id ? String(r.resource_id) : null,
      resource_scope: String(r.resource_scope),
      template_id: Number(r.template_id),
      template_slug: String(r.template_slug),
      template_label: String(r.template_label),
      name: String(r.name),
      values: typeof r.values_json === "string" ? JSON.parse(r.values_json) : r.values_json,
      version: Number(r.version),
      is_active: !!r.is_active,
      enabled: !!r.enabled,
      created_at: String(r.created_at),
    })),
  });
}

/**
 * POST /api/prompts
 *   body: { template_slug, resource_type, resource_scope, resource_id, name, values }
 *
 * UPSERT semantics: at most ONE row per (user, template, scope, resource).
 * If a row already exists for this tuple it gets UPDATED in place (same id),
 * otherwise a new row is INSERTed. No version history rows.
 */
export async function POST(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "not authenticated" }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const templateSlug = String(body.template_slug ?? "").trim();
  const resourceType = String(body.resource_type ?? "whatsapp").trim();
  const scope = String(body.resource_scope ?? "user_default").trim();
  const resourceId = body.resource_id != null ? String(body.resource_id) : null;
  const name = String(body.name ?? "Untitled prompt").trim();
  const values = body.values ?? {};

  if (!templateSlug) return NextResponse.json({ error: "template_slug required" }, { status: 400 });
  if ((scope === "group" || scope === "entity") && !resourceId) {
    return NextResponse.json({ error: "resource_id required for scope=" + scope }, { status: 400 });
  }

  const pool = await getPool();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [tRows] = await conn.execute<mysql.RowDataPacket[]>(
      "SELECT id FROM prompt_templates WHERE slug = ? LIMIT 1",
      [templateSlug]
    );
    const templateId = (tRows as mysql.RowDataPacket[])[0]?.id;
    if (!templateId) throw new Error("unknown template_slug");

    // Look up any existing row for this exact slot (active or not).
    const [existing] = await conn.execute<mysql.RowDataPacket[]>(
      `SELECT id, version FROM user_prompts
        WHERE user_id = ? AND template_id = ?
          AND resource_scope = ?
          AND ((resource_id IS NULL AND ? IS NULL) OR resource_id = ?)
        LIMIT 1`,
      [user.id, templateId, scope, resourceId, resourceId]
    );
    const row = (existing as mysql.RowDataPacket[])[0];

    if (row) {
      // Overwrite in place — bump version so consumers can see it changed.
      const nextV = Number(row.version) + 1;
      await conn.execute(
        `UPDATE user_prompts
            SET name = ?, values_json = ?, version = ?, is_active = 1, enabled = 1,
                created_by = ?, created_at = CURRENT_TIMESTAMP
          WHERE id = ?`,
        [name, JSON.stringify(values), nextV, user.id, row.id]
      );
      await conn.commit();
      return NextResponse.json({ id: Number(row.id), version: nextV, is_active: true, enabled: true, updated: true });
    }

    const [ins] = await conn.execute<mysql.ResultSetHeader>(
      `INSERT INTO user_prompts
         (user_id, resource_type, resource_id, resource_scope, template_id, name, values_json,
          version, is_active, enabled, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, 1, ?)`,
      [user.id, resourceType, resourceId, scope, templateId, name, JSON.stringify(values), user.id]
    );
    await conn.commit();
    return NextResponse.json({
      id: ins.insertId, version: 1, is_active: true, enabled: true, created: true,
    }, { status: 201 });
  } catch (e) {
    await conn.rollback();
    return NextResponse.json({ error: String(e) }, { status: 500 });
  } finally {
    conn.release();
  }
}
