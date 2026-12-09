import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/session";

const BOT_URL = "http://localhost:3001";

export async function GET(req: NextRequest) {
  const user = await getSessionUser(req);
  const path = user && !user.isAdmin
    ? `/mt/groups?user=${encodeURIComponent(user.id)}`
    : `/groups`;
  try {
    const res = await fetch(`${BOT_URL}${path}`, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: "bot not connected" }));
      return NextResponse.json(err, { status: res.status });
    }
    return NextResponse.json(await res.json());
  } catch {
    return NextResponse.json({ error: "bot not reachable" }, { status: 503 });
  }
}
