import { NextRequest, NextResponse } from "next/server";

const AGENT_URL = process.env.AGENT_URL ?? "http://localhost:8000";

export async function GET(req: NextRequest) {
  const seller     = req.nextUrl.searchParams.get("seller");
  const date       = req.nextUrl.searchParams.get("date");
  const source     = req.nextUrl.searchParams.get("source");
  const shipmentId = req.nextUrl.searchParams.get("shipment_id");
  if (!seller) return NextResponse.json({ documents: [] });
  const params = new URLSearchParams({ seller });
  if (date)       params.set("date", date);
  if (source)     params.set("source", source);
  if (shipmentId) params.set("shipment_id", shipmentId);
  try {
    const res = await fetch(`${AGENT_URL}/api/documents?${params}`);
    return NextResponse.json(await res.json(), { status: res.status });
  } catch (e) {
    return NextResponse.json({ documents: [], error: `Agent unreachable: ${e}` });
  }
}
