import { NextRequest, NextResponse } from "next/server";
import type mysql from "mysql2/promise";
import { getPool } from "@/lib/db";
import { getSessionUser } from "@/lib/session";
import { renderPrompt, defaultsFromVars, FillableVar } from "@/lib/prompt-render";

/** GET /api/prompts/templates — list all system prompt templates (classifier, etc.). */
export async function GET(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "not authenticated" }, { status: 401 });

  const pool = await getPool();
  const [rows] = await pool.execute<mysql.RowDataPacket[]>(
    "SELECT id, slug, label, description, fillable_vars, base_template FROM prompt_templates ORDER BY id ASC"
  );
  return NextResponse.json({
    templates: rows.map((r) => {
      const vars: FillableVar[] = typeof r.fillable_vars === "string"
        ? JSON.parse(r.fillable_vars) : (r.fillable_vars ?? []);
      const base = String(r.base_template);
      // Pre-render the template with its defaults so the UI can drop this text
      // straight into a "starter" textarea for the user to edit.
      const default_rendered = renderPrompt(base, defaultsFromVars(vars));
      return {
        id: Number(r.id),
        slug: String(r.slug),
        label: String(r.label),
        description: r.description ? String(r.description) : "",
        fillable_vars: vars,
        base_template: base,
        default_rendered,
      };
    }),
  });
}
