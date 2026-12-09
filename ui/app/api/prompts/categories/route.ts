import { NextRequest, NextResponse } from "next/server";
import type mysql from "mysql2/promise";
import { getPool } from "@/lib/db";
import { getSessionUser } from "@/lib/session";
import { defaultsFromVars, FillableVar } from "@/lib/prompt-render";

/**
 * GET /api/prompts/categories?seller=<sellerId>
 *   Returns the list of category NAMES that the classifier will use for this seller.
 *   Resolution order matches the Python resolver: group → entity → user_default → template default.
 *
 *   Used by the simulate page to render "expected tags" chips so a user can see
 *   what tags their config produces without opening the editor.
 */
export async function GET(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "not authenticated" }, { status: 401 });
  const sellerParam = req.nextUrl.searchParams.get("seller");
  if (!sellerParam) return NextResponse.json({ categories: [] });

  const pool = await getPool();
  // Get owner + entity_type_id for the seller (needed for the resolution walk).
  const [sellerRows] = await pool.execute<mysql.RowDataPacket[]>(
    "SELECT owner_user_id, entity_type_id FROM channels WHERE id = ? LIMIT 1",
    [sellerParam]
  );
  const seller = sellerRows[0];
  if (!seller) return NextResponse.json({ categories: [] });

  const ownerUserId = seller.owner_user_id ? String(seller.owner_user_id) : null;
  const entityTypeId = seller.entity_type_id ? Number(seller.entity_type_id) : null;

  // Ownership check
  if (!user.isAdmin && ownerUserId && ownerUserId !== user.id) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  // Load the classifier template (defaults live here)
  const [tRows] = await pool.execute<mysql.RowDataPacket[]>(
    "SELECT id, fillable_vars FROM prompt_templates WHERE slug = 'classifier' LIMIT 1"
  );
  const template = tRows[0];
  if (!template) return NextResponse.json({ categories: [] });
  const vars: FillableVar[] = typeof template.fillable_vars === "string"
    ? JSON.parse(template.fillable_vars) : template.fillable_vars;
  const templateId = Number(template.id);
  const templateDefaults = defaultsFromVars(vars);

  // Walk group → entity → user_default for the classifier template
  const walkUser = ownerUserId && ownerUserId !== "00000000-0000-0000-0000-000000000001" ? ownerUserId : null;
  let effectiveValues: Record<string, unknown> = templateDefaults;
  let source = "system_default";

  if (walkUser) {
    // group scope
    const [gRows] = await pool.execute<mysql.RowDataPacket[]>(
      `SELECT values_json FROM user_prompts
        WHERE user_id = ? AND template_id = ?
          AND resource_scope = 'group' AND resource_id = ?
          AND is_active = 1 AND enabled = 1
        ORDER BY version DESC LIMIT 1`,
      [walkUser, templateId, sellerParam]
    );
    if (gRows.length) {
      const v = gRows[0].values_json;
      effectiveValues = { ...effectiveValues, ...(typeof v === "string" ? JSON.parse(v) : v) };
      source = "group";
    } else if (entityTypeId) {
      const [eRows] = await pool.execute<mysql.RowDataPacket[]>(
        `SELECT values_json FROM user_prompts
          WHERE user_id = ? AND template_id = ?
            AND resource_scope = 'entity' AND resource_id = ?
            AND is_active = 1 AND enabled = 1
          ORDER BY version DESC LIMIT 1`,
        [walkUser, templateId, String(entityTypeId)]
      );
      if (eRows.length) {
        const v = eRows[0].values_json;
        effectiveValues = { ...effectiveValues, ...(typeof v === "string" ? JSON.parse(v) : v) };
        source = "entity";
      }
    }
    if (source === "system_default") {
      const [uRows] = await pool.execute<mysql.RowDataPacket[]>(
        `SELECT values_json FROM user_prompts
          WHERE user_id = ? AND template_id = ?
            AND resource_scope = 'user_default'
            AND is_active = 1 AND enabled = 1
          ORDER BY version DESC LIMIT 1`,
        [walkUser, templateId]
      );
      if (uRows.length) {
        const v = uRows[0].values_json;
        effectiveValues = { ...effectiveValues, ...(typeof v === "string" ? JSON.parse(v) : v) };
        source = "user_default";
      }
    }
  }

  // Parse categories var — the template stores it as "NAME | description" per line.
  const categoriesRaw = String(effectiveValues.categories ?? "");
  const categories = categoriesRaw
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [name, ...rest] = line.split("|");
      return { name: name.trim(), description: rest.join("|").trim() };
    })
    .filter((c) => c.name.length > 0);

  return NextResponse.json({ categories, source });
}
