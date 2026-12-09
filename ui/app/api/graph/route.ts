import { NextRequest, NextResponse } from "next/server";
import type mysql from "mysql2/promise";
import { getPool } from "@/lib/db";
import { getSessionUser } from "@/lib/session";

const AGENT_URL = process.env.AGENT_URL ?? "http://localhost:8000";

/**
 * GET /api/graph?seller=<id>
 *   Proxies the Python agent's LLM-generated graph. Returns:
 *     { seller, status, generated_at, graph|null, error|null }
 *   status is 'empty' | 'generating' | 'ready' | 'error'.
 *
 * The Python side does the LLM call in the background — this endpoint is
 * cheap and can be polled every few seconds by the client.
 */
export async function GET(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "not authenticated" }, { status: 401 });
  const sellerParam = req.nextUrl.searchParams.get("seller");
  if (!sellerParam) return NextResponse.json({ error: "seller required" }, { status: 400 });

  const pool = await getPool();
  const [sRows] = await pool.execute<mysql.RowDataPacket[]>(
    "SELECT id, name, owner_user_id FROM channels WHERE id = ? LIMIT 1", [sellerParam]
  );
  const seller = sRows[0];
  if (!seller) return NextResponse.json({ error: "seller not found" }, { status: 404 });
  if (!user.isAdmin && String(seller.owner_user_id ?? "") !== user.id) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  try {
    const res = await fetch(`${AGENT_URL}/api/graph/status?seller=${encodeURIComponent(sellerParam)}`);
    const data = await res.json();
    return NextResponse.json({
      seller: { id: Number(seller.id), name: String(seller.name) },
      status: data.status,
      generated_at: data.generated_at ?? null,
      graph: data.graph ?? null,
      error: data.error ?? null,
    });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 502 });
  }
}

/**
 * POST /api/graph?seller=<id>  →  triggers a fresh LLM regeneration.
 */
export async function POST(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "not authenticated" }, { status: 401 });
  const sellerParam = req.nextUrl.searchParams.get("seller");
  if (!sellerParam) return NextResponse.json({ error: "seller required" }, { status: 400 });

  const pool = await getPool();
  const [sRows] = await pool.execute<mysql.RowDataPacket[]>(
    "SELECT owner_user_id FROM channels WHERE id = ? LIMIT 1", [sellerParam]
  );
  const s = sRows[0];
  if (!s) return NextResponse.json({ error: "seller not found" }, { status: 404 });
  if (!user.isAdmin && String(s.owner_user_id ?? "") !== user.id) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  try {
    const res = await fetch(`${AGENT_URL}/api/graph/generate?seller=${encodeURIComponent(sellerParam)}`, { method: "POST" });
    const data = await res.json();
    return NextResponse.json(data);
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 502 });
  }
}
