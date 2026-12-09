import { NextRequest, NextResponse } from "next/server";

const AGENT_URL = process.env.AGENT_URL ?? "http://localhost:8000";

/**
 * POST /api/marketplace/shipment
 *
 * Public inbound endpoint for the marketplace portal — no auth.
 * Forwards the request body to the agent's identical route.
 */
export async function POST(req: NextRequest) {
  let bodyText: string;
  try {
    bodyText = await req.text();
  } catch (e) {
    return NextResponse.json({ error: "unreadable body" }, { status: 400 });
  }

  try {
    const res = await fetch(`${AGENT_URL}/api/marketplace/shipment`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: bodyText,
    });
    const text = await res.text();
    return new NextResponse(text, {
      status: res.status,
      headers: { "Content-Type": res.headers.get("content-type") ?? "application/json" },
    });
  } catch (e) {
    return NextResponse.json({ error: `Agent unreachable: ${e}` }, { status: 502 });
  }
}
