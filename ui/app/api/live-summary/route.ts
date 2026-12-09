import { NextRequest, NextResponse } from "next/server";
import { getLatestSummaryForSeller, getSellerById, getSellerByChatId } from "@/lib/db-utils";

const AGENT_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

async function resolveSellerId(req: NextRequest): Promise<string | null> {
  const seller = req.nextUrl.searchParams.get("seller");
  if (seller) {
    const row = await getSellerById(seller);
    return row ? row.id : null;
  }
  const chatId = req.nextUrl.searchParams.get("chat_id");
  if (chatId) {
    const row = await getSellerByChatId(chatId);
    return row ? row.id : null;
  }
  return null;
}

export async function GET(req: NextRequest) {
  const sellerId = await resolveSellerId(req);
  if (!sellerId) return NextResponse.json({ error: "seller or chat_id required" }, { status: 400 });

  const latest = await getLatestSummaryForSeller(sellerId);
  return NextResponse.json({
    running: false,
    summary_bullets: latest.summary_bullets,
    pending_actions: latest.pending_actions,
    stats: latest.stats,
  });
}

export async function POST(req: NextRequest) {
  const sellerId = await resolveSellerId(req);
  if (!sellerId) return NextResponse.json({ error: "seller or chat_id required" }, { status: 400 });

  // Trigger summary via the agent API
  const agentRes = await fetch(`${AGENT_URL}/api/summary`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ seller: sellerId }),
  });
  if (!agentRes.ok) {
    const err = await agentRes.text();
    return NextResponse.json({ error: err }, { status: agentRes.status });
  }
  return NextResponse.json({ ok: true, seller: sellerId });
}
