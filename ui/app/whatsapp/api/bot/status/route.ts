import { NextRequest, NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { getSessionUser } from "@/lib/session";

const BOT_URL = "http://localhost:3001";

export async function GET(req: NextRequest) {
  const user = await getSessionUser(req);

  // Non-admin users use their own isolated Baileys socket.
  if (user && !user.isAdmin) {
    try {
      const res = await fetch(`${BOT_URL}/mt/status?user=${encodeURIComponent(user.id)}`, {
        signal: AbortSignal.timeout(2000),
      });
      const data = await res.json();
      return NextResponse.json(data);
    } catch {
      return NextResponse.json({ status: "disconnected", qr: null });
    }
  }

  // Admin: legacy singleton behavior.
  const pool = await getPool();
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");

  try {
    const res = await fetch(`${BOT_URL}/status`, { signal: AbortSignal.timeout(2000) });
    const data = await res.json();
    const dbStatus = data.status === "disconnected" ? "offline" : (data.status ?? "offline");
    await pool.execute(
      `UPDATE bot_instances SET status = ?, last_seen_at = ? WHERE id = 'default'`,
      [dbStatus, now]
    ).catch(() => {});
    return NextResponse.json(data);
  } catch {
    await pool.execute(
      `UPDATE bot_instances SET status = 'offline' WHERE id = 'default'`
    ).catch(() => {});
    return NextResponse.json({ status: "disconnected", qr: null });
  }
}
