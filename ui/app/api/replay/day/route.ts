import { NextRequest, NextResponse } from "next/server";

const AGENT_URL = process.env.AGENT_URL ?? "http://localhost:8000";

export async function POST(req: NextRequest) {
  const seller = req.nextUrl.searchParams.get("seller");
  const body   = await req.json().catch(() => ({}));
  const payload = seller ? { ...body, seller } : body;
  if (!payload.seller) return NextResponse.json({ error: "seller required" }, { status: 400 });
  try {
    const res  = await fetch(`${AGENT_URL}/api/replay/day`, {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify(payload),
    });
    return NextResponse.json(await res.json(), { status: res.status });
  } catch (e) {
    return NextResponse.json({ error: `Agent unreachable: ${e}` }, { status: 502 });
  }
}
