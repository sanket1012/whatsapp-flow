import { NextRequest, NextResponse } from "next/server";
import type mysql from "mysql2/promise";
import { getPool } from "@/lib/db";
import { getSessionUser } from "@/lib/session";
import { renderPrompt, defaultsFromVars, FillableVar } from "@/lib/prompt-render";

/**
 * POST /api/prompts/preview
 *   body: { template_slug, values }
 *
 * Renders the final prompt string (template + values, missing keys filled from defaults).
 * Used by the editor UI live-preview pane; no DB writes.
 */
export async function POST(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "not authenticated" }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const templateSlug = String(body.template_slug ?? "").trim();
  const values = body.values ?? {};
  if (!templateSlug) return NextResponse.json({ error: "template_slug required" }, { status: 400 });

  // Shortcut: if the caller sends a raw prompt string, return it verbatim.
  // Used by the new "edit as plaintext" UI.
  const raw = typeof (values as Record<string, unknown>).raw === "string"
    ? String((values as Record<string, unknown>).raw)
    : null;
  if (raw !== null) return NextResponse.json({ rendered: raw });

  const pool = await getPool();
  const [rows] = await pool.execute<mysql.RowDataPacket[]>(
    "SELECT base_template, fillable_vars FROM prompt_templates WHERE slug = ? LIMIT 1",
    [templateSlug]
  );
  const r = rows[0];
  if (!r) return NextResponse.json({ error: "template not found" }, { status: 404 });

  const vars: FillableVar[] = typeof r.fillable_vars === "string"
    ? JSON.parse(r.fillable_vars) : (r.fillable_vars ?? []);
  const merged = { ...defaultsFromVars(vars), ...(values as Record<string, unknown>) };
  const rendered = renderPrompt(String(r.base_template), merged);

  return NextResponse.json({ rendered });
}
