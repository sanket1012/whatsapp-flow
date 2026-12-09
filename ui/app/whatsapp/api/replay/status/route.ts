import { NextRequest, NextResponse } from "next/server";

const AGENT_URL = process.env.AGENT_URL ?? "http://localhost:8000";

export async function GET(req: NextRequest) {
  const seller = req.nextUrl.searchParams.get("seller");
  if (!seller) return NextResponse.json({ running: false, date: null, progress: 0, total: 0, error: null });
  try {
    const res = await fetch(`${AGENT_URL}/api/replay/status?seller=${encodeURIComponent(seller)}`);
    return NextResponse.json(await res.json(), { status: res.status });
  } catch (e) {
    return NextResponse.json({ running: false, date: null, progress: 0, total: 0, error: `Agent unreachable: ${e}` });
  }
}
