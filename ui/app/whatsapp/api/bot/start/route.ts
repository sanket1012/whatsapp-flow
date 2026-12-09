import { NextRequest, NextResponse } from "next/server";
import { spawn, execSync } from "child_process";
import { readdir, rm } from "fs/promises";
import path from "path";
import { getPool } from "@/lib/db";
import { getSessionUser } from "@/lib/session";

const AGENT_DIR = path.resolve(process.cwd(), "..");
const BOT_URL = "http://localhost:3001";
const AUTH_STORE = path.join(AGENT_DIR, "auth_store");

let spawning = false; // prevent duplicate spawns from concurrent calls

async function isBotRunning(): Promise<boolean> {
  try {
    const res = await fetch(`${BOT_URL}/status`, { signal: AbortSignal.timeout(1000) });
    return res.ok;
  } catch {
    return false;
  }
}

export async function POST(req: NextRequest) {
  const user = await getSessionUser(req);

  // Non-admin: start THEIR isolated Baileys socket (never spawn or touch admin's).
  // The bot process must already be running (admin brings it up). We just POST /mt/start.
  if (user && !user.isAdmin) {
    if (!(await isBotRunning())) {
      return NextResponse.json({ error: "bot server not running (contact admin)" }, { status: 503 });
    }
    try {
      const res = await fetch(`${BOT_URL}/mt/start?user=${encodeURIComponent(user.id)}`, { method: "POST" });
      const data = await res.json();
      return NextResponse.json(data);
    } catch (e) {
      return NextResponse.json({ error: String(e) }, { status: 502 });
    }
  }

  // Admin path (unchanged): if the bot process isn't running, respawn it and clear auth_store.
  if (await isBotRunning()) {
    return NextResponse.json({ status: "already_running" });
  }
  if (spawning) return NextResponse.json({ status: "starting" });
  spawning = true;
  try {
    try { execSync("pkill -f 'node src/index.js'", { stdio: "ignore" }); } catch { /* not running */ }
    try { execSync("fuser -k 3001/tcp", { stdio: "ignore" }); } catch { /* port not in use */ }
    await new Promise((r) => setTimeout(r, 500));
    // auth_store can be a Docker volume mount point: empty it instead of removing the folder.
    for (const f of await readdir(AUTH_STORE).catch(() => [] as string[])) {
      await rm(path.join(AUTH_STORE, f), { recursive: true, force: true });
    }

    const child = spawn("node", ["src/index.js"], {
      cwd: AGENT_DIR,
      detached: true,
      stdio: "ignore",
      env: { ...process.env },
    });
    child.unref();

    const now = new Date().toISOString().slice(0, 19).replace("T", " ");
    const pool = await getPool();
    await pool.execute(
      `INSERT INTO bot_instances (id, status, auth_dir, created_at)
       VALUES ('default', 'connecting', ?, ?)
       ON DUPLICATE KEY UPDATE status = 'connecting', auth_dir = VALUES(auth_dir), error = NULL`,
      [AUTH_STORE, now]
    ).catch(() => {});
    return NextResponse.json({ status: "started" });
  } finally {
    setTimeout(() => { spawning = false; }, 10_000);
  }
}
