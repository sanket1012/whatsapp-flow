import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import type mysql from "mysql2/promise";

export async function GET() {
  const pool = await getPool();
  const [rows] = await pool.execute<mysql.RowDataPacket[]>(
    `SELECT id, seller_id, status, auth_dir, last_seen_at, error, created_at
     FROM bot_instances WHERE id = 'default' LIMIT 1`
  );
  if (!rows[0]) return NextResponse.json({ status: "never_started" });
  return NextResponse.json(rows[0]);
}
