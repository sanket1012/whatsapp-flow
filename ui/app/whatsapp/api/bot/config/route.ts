import { NextRequest, NextResponse } from "next/server";

const BOT_URL = "http://localhost:3001";

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const { sellerId, sellerName, groups, members } = body as {
    sellerId: number;
    sellerName: string;
    groups: Array<{ id: string; alias: string; subject: string }>;
    members: Array<{ id: string; name?: string; role: string }>;
  };

  if (!sellerName || !groups?.length) {
    return NextResponse.json({ error: "sellerName and groups required" }, { status: 400 });
  }

  // Proxy config write to bot — seller DB updates are handled by connect page (PATCH /api/sellers)
  try {
    const botRes = await fetch(`${BOT_URL}/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sellerId: sellerId || sellerName, groups, members }),
      signal: AbortSignal.timeout(5000),
    });
    if (!botRes.ok) {
      const err = await botRes.json().catch(() => ({ error: "bot config write failed" }));
      return NextResponse.json(err, { status: botRes.status });
    }
  } catch {
    return NextResponse.json({ error: "bot not reachable" }, { status: 503 });
  }

  return NextResponse.json({ ok: true, sellerId });
}
