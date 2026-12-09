import { NextRequest, NextResponse } from "next/server";

const AGENT_URL = process.env.AGENT_URL ?? "http://localhost:8000";

export async function GET(req: NextRequest) {
  const shipmentId = req.nextUrl.searchParams.get("shipment_id");
  const date = req.nextUrl.searchParams.get("date");
  if (!shipmentId) return NextResponse.json({});
  const params = new URLSearchParams({ shipment_id: shipmentId });
  if (date) params.set("date", date);
  try {
    const res = await fetch(`${AGENT_URL}/api/shipment-summary?${params}`);
    if (res.status === 404) return NextResponse.json({});
    return NextResponse.json(await res.json(), { status: res.status });
  } catch (e) {
    return NextResponse.json({ error: `Agent unreachable: ${e}` });
  }
}
