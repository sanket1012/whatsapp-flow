import { NextRequest, NextResponse } from "next/server";
import type mysql from "mysql2/promise";
import { getPool } from "@/lib/db";
import { getSessionUser } from "@/lib/session";

/**
 * GET /whatsapp/api/parties?q=&vertical=&type=
 * Search external parties by name, party id or mobile. Only this deployment's environment:
 * APP_ENV=prod -> production stakeholders, otherwise stage stakeholders.
 */
export async function GET(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "not authenticated" }, { status: 401 });

  const q = (req.nextUrl.searchParams.get("q") ?? "").trim();
  const vertical = req.nextUrl.searchParams.get("vertical") ?? "Open Marketplace";
  const type = req.nextUrl.searchParams.get("type");
  const source = process.env.APP_ENV === "prod" ? "stakeholders" : "stakeholders_stage";

  const where: string[] = ["source = ?", "business_vertical = ?"];
  const args: (string | number)[] = [source, vertical];
  if (type === "seller" || type === "buyer") {
    where.push("party_type = ?");
    args.push(type);
  }
  if (q) {
    where.push("(business_name LIKE ? OR CAST(party_id AS CHAR) = ? OR mobile LIKE ?)");
    args.push(`%${q}%`, q, `%${q}%`);
  }

  const pool = await getPool();
  const [rows] = await pool.execute<mysql.RowDataPacket[]>(
    `SELECT id, source, party_type, party_id, business_name, business_vertical, status
       FROM parties
      WHERE ${where.join(" AND ")}
      ORDER BY (status = 'COMPLETED') DESC, business_name
      LIMIT 20`,
    args
  );
  return NextResponse.json(rows);
}
