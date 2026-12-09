import { NextResponse } from "next/server";

const BOT_URL = "http://localhost:3001";

export async function GET() {
  try {
    const res = await fetch(`${BOT_URL}/groups`, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: "bot not connected" }));
      return NextResponse.json(err, { status: res.status });
    }
    return NextResponse.json(await res.json());
  } catch {
    return NextResponse.json({ error: "bot not reachable" }, { status: 503 });
  }
}
