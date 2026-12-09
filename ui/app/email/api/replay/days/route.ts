import { NextRequest, NextResponse } from "next/server";

const AGENT_URL = process.env.AGENT_URL ?? "http://localhost:8000";

export async function GET(req: NextRequest) {
  const seller = req.nextUrl.searchParams.get("seller");
  const shipmentId = req.nextUrl.searchParams.get("shipment_id");
  if (!seller) return NextResponse.json({ error: "seller required" }, { status: 400 });
  try {
    const params = new URLSearchParams({ seller });
    if (shipmentId) params.set("shipment_id", shipmentId);
    const res  = await fetch(`${AGENT_URL}/api/replay/days?${params}`);
    const data = await res.json() as { days?: { date: string; processed: boolean }[]; error?: string };
    // FastAPI returns {days: [{date, processed}]}
    // Simulate page reads days as string[] — extract just the date strings
    const days = (data.days ?? []).map((d) => d.date);
    return NextResponse.json({ days, raw: data.days ?? [] }, { status: res.status });
  } catch (e) {
    return NextResponse.json({ error: `Agent unreachable: ${e}` }, { status: 502 });
  }
}
