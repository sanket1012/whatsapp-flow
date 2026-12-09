import { NextRequest, NextResponse } from "next/server";

const AGENT_URL = process.env.AGENT_URL ?? "http://localhost:8000";

export async function GET(req: NextRequest) {
  const seller = req.nextUrl.searchParams.get("seller");
  if (!seller) return NextResponse.json({ running: false, status: "idle", total: 0, processed: 0, transactions: null });
  try {
    const res = await fetch(`${AGENT_URL}/api/transactions?seller=${seller}`);
    return NextResponse.json(await res.json(), { status: res.status });
  } catch (e) {
    return NextResponse.json({ running: false, status: "error", error: `Agent unreachable: ${e}`, transactions: null });
  }
}

export async function POST(req: NextRequest) {
  const seller = req.nextUrl.searchParams.get("seller");
  if (!seller) return NextResponse.json({ error: "seller required" }, { status: 400 });
  const body = await req.json().catch(() => ({}));
  try {
    const res = await fetch(`${AGENT_URL}/api/transactions?seller=${seller}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return NextResponse.json(await res.json(), { status: res.status });
  } catch (e) {
    return NextResponse.json({ error: `Agent unreachable: ${e}` }, { status: 502 });
  }
}

export async function DELETE(req: NextRequest) {
  const seller = req.nextUrl.searchParams.get("seller");
  if (!seller) return NextResponse.json({ error: "seller required" }, { status: 400 });
  try {
    const res = await fetch(`${AGENT_URL}/api/transactions?seller=${seller}`, { method: "DELETE" });
    return NextResponse.json(await res.json(), { status: res.status });
  } catch (e) {
    return NextResponse.json({ error: `Agent unreachable: ${e}` }, { status: 502 });
  }
}

export async function PATCH(req: NextRequest) {
  const seller = req.nextUrl.searchParams.get("seller");
  if (!seller) return NextResponse.json({ error: "seller required" }, { status: 400 });
  const body = await req.json().catch(() => ({}));
  try {
    const res = await fetch(`${AGENT_URL}/api/transactions?seller=${seller}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return NextResponse.json(await res.json(), { status: res.status });
  } catch (e) {
    return NextResponse.json({ error: `Agent unreachable: ${e}` }, { status: 502 });
  }
}
