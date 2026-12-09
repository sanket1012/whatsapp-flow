import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { getPool } from "@/lib/db";
import { getSessionUser } from "@/lib/session";

const COOKIE = "wa_auth";

/** GET /api/auth — return the current session user (or null). Used by the UI to branch on admin vs user. */
export async function GET(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ user: null });
  return NextResponse.json({ user: { id: user.id, role: user.role, isAdmin: user.isAdmin } });
}

const FALLBACK_USERNAME = process.env.AUTH_USERNAME ?? "admin";
const FALLBACK_PASSWORD = process.env.AUTH_PASSWORD ?? "changeme123";
const FALLBACK_UUID = "00000000-0000-0000-0000-000000000001";

export async function POST(req: NextRequest) {
  const { username, password } = await req.json();
  if (!username || !password) {
    return NextResponse.json({ error: "Missing credentials" }, { status: 400 });
  }

  try {
    const pool = await getPool();
    const [rows] = await pool.query<any[]>(
      "SELECT id, password_hash FROM auth_users WHERE username = ? LIMIT 1",
      [username]
    );

    const user = rows[0];
    if (user) {
      const valid = await bcrypt.compare(password, user.password_hash);
      if (!valid) {
        return NextResponse.json({ error: "Invalid username or password" }, { status: 401 });
      }
      pool.query("UPDATE auth_users SET last_login_at = NOW() WHERE id = ?", [user.id]).catch(() => {});
      const res = NextResponse.json({ ok: true });
      res.cookies.set(COOKIE, user.id, { httpOnly: true, sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 7 });
      return res;
    }

    if (username === FALLBACK_USERNAME && password === FALLBACK_PASSWORD) {
      const res = NextResponse.json({ ok: true });
      res.cookies.set(COOKIE, FALLBACK_UUID, { httpOnly: true, sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 7 });
      return res;
    }

    return NextResponse.json({ error: "Invalid username or password" }, { status: 401 });
  } catch {
    if (username === FALLBACK_USERNAME && password === FALLBACK_PASSWORD) {
      const res = NextResponse.json({ ok: true });
      res.cookies.set(COOKIE, FALLBACK_UUID, { httpOnly: true, sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 7 });
      return res;
    }
    return NextResponse.json({ error: "Invalid username or password" }, { status: 401 });
  }
}

export async function DELETE() {
  const res = NextResponse.json({ ok: true });
  res.cookies.set(COOKIE, "", { path: "/", maxAge: 0 });
  return res;
}
