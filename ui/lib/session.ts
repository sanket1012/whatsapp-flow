import { NextRequest } from "next/server";
import type mysql from "mysql2/promise";
import { getPool } from "@/lib/db";

const AUTH_COOKIE = "wa_auth";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SessionUser {
  id: string;
  role: string;   // "admin" | "user" | ...
  isAdmin: boolean;
}

/**
 * Read the current logged-in user from the wa_auth cookie.
 * Returns null when unauthenticated. Returns { isAdmin: true } for the legacy
 * admin fallback cookie (value "1") and for any auth_users row where role='admin'.
 */
export async function getSessionUser(req: NextRequest): Promise<SessionUser | null> {
  const raw = req.cookies.get(AUTH_COOKIE)?.value;
  if (!raw) return null;

  // Legacy admin fallback: proxy sets cookie value "1" for env-based admin login
  if (raw === "1") {
    return { id: "00000000-0000-0000-0000-000000000001", role: "admin", isAdmin: true };
  }
  if (!UUID_RE.test(raw)) return null;

  try {
    const pool = await getPool();
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      "SELECT id, role FROM auth_users WHERE id = ? LIMIT 1",
      [raw]
    );
    if (!rows.length) return null;
    const role = String(rows[0].role);
    return { id: String(rows[0].id), role, isAdmin: role === "admin" };
  } catch {
    return null;
  }
}
