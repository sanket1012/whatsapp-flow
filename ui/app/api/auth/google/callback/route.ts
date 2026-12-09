import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import type mysql from "mysql2/promise";
import { getPool } from "@/lib/db";
import { exchangeCodeForUser, loadGoogleAuthConfig } from "@/lib/google-auth";

const COOKIE = "wa_auth";

function resolveOrigin(req: NextRequest): string {
  const proto = req.headers.get("x-forwarded-proto") ?? req.nextUrl.protocol.replace(":", "");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? req.nextUrl.host;
  return `${proto}://${host}`;
}

export async function GET(req: NextRequest) {
  const url = req.nextUrl;
  const origin = resolveOrigin(req);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const cookieState = req.cookies.get("g_oauth_state")?.value;

  if (!code) {
    return NextResponse.redirect(new URL("/login?error=missing_code", origin));
  }
  if (!state || !cookieState || state !== cookieState) {
    return NextResponse.redirect(new URL("/login?error=bad_state", origin));
  }

  try {
    const cfg = await loadGoogleAuthConfig(origin);
    const user = await exchangeCodeForUser(cfg, code);
    if (!user.email || !user.sub) {
      return NextResponse.redirect(new URL("/login?error=no_email", origin));
    }

    const pool = await getPool();
    // Look up by google_sub first (stable), then email (allows linking a legacy account)
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      "SELECT id FROM auth_users WHERE google_sub = ? OR email = ? LIMIT 1",
      [user.sub, user.email]
    );

    let userId: string;
    if (rows.length > 0) {
      userId = String(rows[0].id);
      await pool.query(
        `UPDATE auth_users
         SET google_sub = COALESCE(google_sub, ?),
             email = COALESCE(email, ?),
             display_name = COALESCE(display_name, ?),
             avatar_url = ?,
             last_login_at = NOW()
         WHERE id = ?`,
        [user.sub, user.email, user.name ?? null, user.picture ?? null, userId]
      );
    } else {
      userId = crypto.randomUUID();
      // username must be unique; use email as the username for Google-created accounts
      await pool.query(
        `INSERT INTO auth_users (id, username, email, google_sub, display_name, avatar_url, role, last_login_at)
         VALUES (?, ?, ?, ?, ?, ?, 'user', NOW())`,
        [userId, user.email, user.email, user.sub, user.name ?? null, user.picture ?? null]
      );
    }

    const res = NextResponse.redirect(new URL("/", origin));
    res.cookies.set(COOKIE, userId, {
      httpOnly: true, sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 7,
    });
    res.cookies.set("g_oauth_state", "", { path: "/", maxAge: 0 });
    return res;
  } catch (e) {
    console.error("[google-oauth-callback]", e);
    return NextResponse.redirect(new URL("/login?error=oauth_failed", origin));
  }
}
