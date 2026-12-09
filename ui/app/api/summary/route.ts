import { NextRequest, NextResponse } from "next/server";

const AGENT_URL = process.env.AGENT_URL ?? "http://localhost:8000";

export async function GET(req: NextRequest) {
  const seller = req.nextUrl.searchParams.get("seller");
  const date   = req.nextUrl.searchParams.get("date");
  if (!seller) return NextResponse.json({});
  const params = new URLSearchParams({ seller });
  if (date) params.set("date", date);
  try {
    const res = await fetch(`${AGENT_URL}/api/summary?${params}`);
    if (res.status === 404) return NextResponse.json({});
    return NextResponse.json(await res.json(), { status: res.status });
  } catch (e) {
    return NextResponse.json({ error: `Agent unreachable: ${e}` });
  }
}
