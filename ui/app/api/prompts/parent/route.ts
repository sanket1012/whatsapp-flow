import { NextRequest, NextResponse } from "next/server";
import type mysql from "mysql2/promise";
import { getPool } from "@/lib/db";
import { getSessionUser } from "@/lib/session";

/**
 * GET /api/prompts/parent?template=<slug>&scope=<group|entity>&resource_id=<id>
 *
 * Returns the "parent" prompt text used as fallback for the given scope:
 *   scope=group  → the caller's active ENTITY prompt for that group's entity, if any,
 *                  otherwise the built-in prompt_templates.base_template
 *   scope=entity → always the built-in prompt_templates.base_template
 *
 * Used by the editor's "Reset to entity prompt" button so it can populate the
 * textarea with the fallback text (without saving anything).
 */
export async function GET(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "not authenticated" }, { status: 401 });

  const templateSlug = req.nextUrl.searchParams.get("template") ?? "";
  const scope = req.nextUrl.searchParams.get("scope") ?? "";
  const resourceId = req.nextUrl.searchParams.get("resource_id") ?? "";
  if (!templateSlug || !scope || !resourceId) {
    return NextResponse.json({ error: "template, scope, resource_id required" }, { status: 400 });
  }

  const pool = await getPool();
  const [tRows] = await pool.execute<mysql.RowDataPacket[]>(
    "SELECT id, base_template FROM prompt_templates WHERE slug = ? LIMIT 1", [templateSlug]
  );
  const template = tRows[0];
  if (!template) return NextResponse.json({ error: "template not found" }, { status: 404 });
  const templateId = Number(template.id);
  const systemDefault = String(template.base_template);

  if (scope === "entity") {
    // Parent of an entity-level prompt = the built-in template default.
    return NextResponse.json({ text: systemDefault, source: "system_default" });
  }

  if (scope === "group") {
    // Look up the group's entity_type_id, then find the caller's active entity prompt.
    const [sRows] = await pool.execute<mysql.RowDataPacket[]>(
      "SELECT entity_type_id, owner_user_id FROM channels WHERE id = ? LIMIT 1", [resourceId]
    );
    const seller = sRows[0];
    if (!seller) return NextResponse.json({ error: "seller not found" }, { status: 404 });
    if (!user.isAdmin && String(seller.owner_user_id) !== user.id) {
      return NextResponse.json({ error: "forbidden" }, { status: 403 });
    }
    const entityId = seller.entity_type_id ? Number(seller.entity_type_id) : null;
    if (entityId) {
      const [eRows] = await pool.execute<mysql.RowDataPacket[]>(
        `SELECT values_json FROM user_prompts
          WHERE user_id = ? AND template_id = ?
            AND resource_scope = 'entity' AND resource_id = ?
            AND is_active = 1 AND enabled = 1
          ORDER BY version DESC LIMIT 1`,
        [user.id, templateId, String(entityId)]
      );
      const row = eRows[0];
      if (row) {
        const v = typeof row.values_json === "string" ? JSON.parse(row.values_json) : row.values_json;
        const raw = typeof v?.raw === "string" ? String(v.raw) : "";
        if (raw.trim()) return NextResponse.json({ text: raw, source: "entity" });
      }
    }
    return NextResponse.json({ text: systemDefault, source: "system_default" });
  }

  return NextResponse.json({ error: "unsupported scope" }, { status: 400 });
}
