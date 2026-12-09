import { NextRequest, NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import type mysql from "mysql2/promise";

export async function GET() {
  const pool = await getPool();
  const [rows] = await pool.execute<mysql.RowDataPacket[]>(
    `SELECT et.id, et.slug, et.label,
            COUNT(s.id) AS seller_count
     FROM entity_types et
     LEFT JOIN channels s ON s.entity_type_id = et.id
     GROUP BY et.id
     ORDER BY et.id ASC`
  );
  return NextResponse.json(rows.map((r) => ({
    id: Number(r.id),
    slug: String(r.slug),
    label: String(r.label),
    seller_count: Number(r.seller_count),
  })));
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const label = (body.label ?? "").trim();
  if (!label) return NextResponse.json({ error: "label required" }, { status: 400 });

  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const pool = await getPool();

  const [existing] = await pool.execute<mysql.RowDataPacket[]>(
    "SELECT id FROM entity_types WHERE slug = ? LIMIT 1", [slug]
  );
  if ((existing as mysql.RowDataPacket[]).length > 0) {
    return NextResponse.json({ error: "Entity type with this name already exists" }, { status: 409 });
  }

  const [result] = await pool.execute<mysql.ResultSetHeader>(
    "INSERT INTO entity_types (slug, label, created_at) VALUES (?, ?, CURDATE())",
    [slug, label]
  );
  return NextResponse.json({ id: result.insertId, slug, label, seller_count: 0 }, { status: 201 });
}
