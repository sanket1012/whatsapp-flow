import { NextRequest, NextResponse } from "next/server";

const AGENT_URL = process.env.AGENT_URL ?? "http://localhost:8000";

export async function GET(req: NextRequest) {
  const seller = req.nextUrl.searchParams.get("seller");
  if (!seller) return NextResponse.json({ error: "seller required" }, { status: 400 });
  try {
    const res = await fetch(`${AGENT_URL}/api/sellers/${encodeURIComponent(seller)}/preview-members`);
    const data = await res.json();
    return NextResponse.json(data, { status: res.status });
  } catch (e) {
    return NextResponse.json({ members: [], error: `Agent unreachable: ${e}` }, { status: 502 });
  }
}
