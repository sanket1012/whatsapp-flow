import { NextRequest, NextResponse } from "next/server";

const AGENT_URL = process.env.AGENT_URL ?? "http://localhost:8000";

export async function GET(req: NextRequest) {
  const seller = req.nextUrl.searchParams.get("seller");
  const date   = req.nextUrl.searchParams.get("date");
  const limit  = req.nextUrl.searchParams.get("limit") ?? "200";
  if (!seller) return NextResponse.json({ messages: [] });
  const params = new URLSearchParams({ seller, limit });
  if (date) params.set("date", date);
  try {
    const res = await fetch(`${AGENT_URL}/api/messages?${params}`);
    return NextResponse.json(await res.json(), { status: res.status });
  } catch (e) {
    return NextResponse.json({ messages: [], error: `Agent unreachable: ${e}` });
  }
}
