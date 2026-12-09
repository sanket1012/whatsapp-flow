import { NextRequest, NextResponse } from "next/server";

const AGENT_URL = process.env.AGENT_URL ?? "http://localhost:8000";

export async function POST(req: NextRequest) {
  const seller = req.nextUrl.searchParams.get("seller");
  const body = await req.json().catch(() => ({}));
  if (!seller) return NextResponse.json({ error: "seller required" }, { status: 400 });
  try {
    const res = await fetch(`${AGENT_URL}/api/run/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ seller, ...body }),
    });
    return NextResponse.json(await res.json(), { status: res.status });
  } catch (e) {
    return NextResponse.json({ error: `Agent unreachable: ${e}` }, { status: 502 });
  }
}

export async function GET(req: NextRequest) {
  const seller = req.nextUrl.searchParams.get("seller");
  if (!seller) return NextResponse.json({ error: "seller required" }, { status: 400 });
  try {
    const res = await fetch(`${AGENT_URL}/api/run/status?seller=${seller}`);
    return NextResponse.json(await res.json(), { status: res.status });
  } catch (e) {
    return NextResponse.json({ error: `Agent unreachable: ${e}` }, { status: 502 });
  }
}

export async function DELETE(req: NextRequest) {
  const seller = req.nextUrl.searchParams.get("seller");
  if (!seller) return NextResponse.json({ error: "seller required" }, { status: 400 });
  try {
    const res = await fetch(`${AGENT_URL}/api/run/stop?seller=${seller}`, {
      method: "DELETE",
    });
    return NextResponse.json(await res.json(), { status: res.status });
  } catch (e) {
    return NextResponse.json({ error: `Agent unreachable: ${e}` }, { status: 502 });
  }
}