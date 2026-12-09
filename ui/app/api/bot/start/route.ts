import { NextResponse } from "next/server";
import { spawn } from "child_process";
import { readdir, rm } from "fs/promises";
import path from "path";
import { getPool } from "@/lib/db";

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

export async function POST() {
  // If bot is already running, don't spawn another
  if (await isBotRunning()) {
    return NextResponse.json({ status: "already_running" });
  }

  // Prevent concurrent spawns (React Strict Mode double-mount, rapid clicks, etc.)
  if (spawning) {
    return NextResponse.json({ status: "starting" });
  }
  spawning = true;

  try {
    // Clear auth_store so Baileys has no saved session -> forces QR
    // auth_store can be a Docker volume mount point: empty it instead of removing the folder.
    for (const f of await readdir(AUTH_STORE).catch(() => [] as string[])) {
      await rm(path.join(AUTH_STORE, f), { recursive: true, force: true });
    }

  const child = spawn("npm", ["run", "dev:once"], {
    cwd: AGENT_DIR,
    detached: true,
    stdio: "ignore",
  });
  child.unref();

  // Record bot instance in DB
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
    // Release lock after a few seconds (enough time for bot to start listening on 3001)
    setTimeout(() => { spawning = false; }, 10_000);
  }
}
