import { NextRequest, NextResponse } from "next/server";

const AGENT_URL = process.env.AGENT_URL ?? "http://localhost:8000";

export async function DELETE(req: NextRequest) {
  const seller = req.nextUrl.searchParams.get("seller");
  if (!seller) return NextResponse.json({ error: "seller required" }, { status: 400 });
  try {
    const res = await fetch(`${AGENT_URL}/api/replay/data?seller=${seller}`, { method: "DELETE" });
    return NextResponse.json(await res.json(), { status: res.status });
  } catch (e) {
    return NextResponse.json({ error: `Agent unreachable: ${e}` }, { status: 502 });
  }
}
