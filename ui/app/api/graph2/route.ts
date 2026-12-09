import { NextRequest, NextResponse } from "next/server";
import type mysql from "mysql2/promise";
import { getPool } from "@/lib/db";
import { getSessionUser } from "@/lib/session";

const AGENT_URL = process.env.AGENT_URL ?? "http://localhost:8000";

async function authorize(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return { error: NextResponse.json({ error: "not authenticated" }, { status: 401 }) };
  const sellerParam = req.nextUrl.searchParams.get("seller");
  if (!sellerParam) return { error: NextResponse.json({ error: "seller required" }, { status: 400 }) };
  const pool = await getPool();
  const [rows] = await pool.execute<mysql.RowDataPacket[]>(
    "SELECT id, name, owner_user_id FROM channels WHERE id = ? LIMIT 1", [sellerParam]
  );
  const seller = rows[0];
  if (!seller) return { error: NextResponse.json({ error: "seller not found" }, { status: 404 }) };
  if (!user.isAdmin && String(seller.owner_user_id ?? "") !== user.id) {
    return { error: NextResponse.json({ error: "forbidden" }, { status: 403 }) };
  }
  return { seller, sellerParam };
}

export async function GET(req: NextRequest) {
  const auth = await authorize(req);
  if ("error" in auth) return auth.error;
  try {
    const res = await fetch(`${AGENT_URL}/api/graph2/status?seller=${encodeURIComponent(auth.sellerParam)}`);
    const data = await res.json();
    return NextResponse.json({
      seller: { id: Number(auth.seller.id), name: String(auth.seller.name) },
      status: data.status,
      generated_at: data.generated_at ?? null,
      graph: data.graph ?? null,
      error: data.error ?? null,
    });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 502 });
  }
}

export async function POST(req: NextRequest) {
  const auth = await authorize(req);
  if ("error" in auth) return auth.error;
  try {
    const res = await fetch(`${AGENT_URL}/api/graph2/generate?seller=${encodeURIComponent(auth.sellerParam)}`, { method: "POST" });
    const data = await res.json();
    return NextResponse.json(data);
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 502 });
  }
}
