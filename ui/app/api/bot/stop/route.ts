import { NextResponse } from "next/server";
import { execSync } from "child_process";
import { readdir, rm } from "fs/promises";
import path from "path";
import { getPool } from "@/lib/db";

const AGENT_DIR = path.resolve(process.cwd(), "..");
const AUTH_STORE = path.join(AGENT_DIR, "auth_store");

export async function POST() {
  try { execSync("fuser -k 3001/tcp", { stdio: "ignore" }); } catch { /* not running */ }
  // Only clear auth_store on explicit stop — forces fresh QR on next start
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
