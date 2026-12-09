import { NextRequest, NextResponse } from "next/server";
import { execSync } from "child_process";
import { readdir, rm } from "fs/promises";
import path from "path";
import { getPool } from "@/lib/db";
import { getSessionUser } from "@/lib/session";

const AGENT_DIR = path.resolve(process.cwd(), "..");
const AUTH_STORE = path.join(AGENT_DIR, "auth_store");
const BOT_URL = "http://localhost:3001";

export async function POST(req: NextRequest) {
  const user = await getSessionUser(req);

  // Non-admin: log out ONLY their own session — never touch the bot process or admin's auth.
  if (user && !user.isAdmin) {
    try {
      const res = await fetch(`${BOT_URL}/mt/logout?user=${encodeURIComponent(user.id)}`, { method: "POST" });
      const data = await res.json();
      return NextResponse.json(data);
    } catch (e) {
      return NextResponse.json({ error: String(e) }, { status: 502 });
    }
  }

  // Admin path (unchanged): stop the whole bot process, clear singleton auth_store.
  try { execSync("pkill -f 'node src/index.js'", { stdio: "ignore" }); } catch { /* not running */ }
  try { execSync("fuser -k 3001/tcp", { stdio: "ignore" }); } catch { /* not running */ }
  // auth_store can be a Docker volume mount point: empty it instead of removing the folder.
  for (const f of await readdir(AUTH_STORE).catch(() => [] as string[])) {
    await rm(path.join(AUTH_STORE, f), { recursive: true, force: true });
  }

  const pool = await getPool();
  await pool.execute(
    `UPDATE bot_instances SET status = 'offline', last_seen_at = NULL WHERE id = 'default'`
  ).catch(() => {});

  return NextResponse.json({ ok: true });
}
