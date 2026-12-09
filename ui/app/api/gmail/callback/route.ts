import { NextRequest, NextResponse } from "next/server";
import type mysql from "mysql2/promise";
import { exchangeCodeForGmailTokens, loadGoogleAuthConfig } from "@/lib/google-auth";
import { getSessionUser } from "@/lib/session";
import { getPool } from "@/lib/db";

interface Payload {
  slug: string;
  label: string;
  entityType: string;
  entityId?: string;
}

export async function GET(req: NextRequest) {
  const origin = req.nextUrl.origin;
  const user = await getSessionUser(req);
  if (!user) return NextResponse.redirect(new URL("/login?error=not_authenticated", origin));

  const code = req.nextUrl.searchParams.get("code");
  const state = req.nextUrl.searchParams.get("state");
  const cookieState = req.cookies.get("gmail_oauth_state")?.value;
  const rawPayload = req.cookies.get("gmail_oauth_payload")?.value;

  const dest = new URL("/email/entities", origin);
  const clearCookies = (res: NextResponse) => {
    res.cookies.set("gmail_oauth_state", "", { path: "/", maxAge: 0 });
    res.cookies.set("gmail_oauth_payload", "", { path: "/", maxAge: 0 });
    return res;
  };

  if (!code) {
    dest.searchParams.set("gmail_error", "missing_code");
    return clearCookies(NextResponse.redirect(dest));
  }
  if (!state || !cookieState || state !== cookieState) {
    dest.searchParams.set("gmail_error", "bad_state");
    return clearCookies(NextResponse.redirect(dest));
  }
  if (!rawPayload) {
    dest.searchParams.set("gmail_error", "missing_payload");
    return clearCookies(NextResponse.redirect(dest));
  }

  let payload: Payload;
  try {
    payload = JSON.parse(rawPayload);
  } catch {
    dest.searchParams.set("gmail_error", "bad_payload");
    return clearCookies(NextResponse.redirect(dest));
  }

  try {
    const cfg = await loadGoogleAuthConfig(origin);
    const redirectUri = cfg.redirectUri.replace("/auth/google/callback", "/gmail/callback");
    const { tokens, user: gUser } = await exchangeCodeForGmailTokens(cfg, code, redirectUri);
    if (!gUser.email) throw new Error("Google account did not return an email");

    const pool = await getPool();

    // Resolve entity_type_id: either use existing entity (attach flow) or create one for this user.
    let entityTypeId: number;
    if (payload.entityId) {
      // Existing entity — must belong to this user (or user is admin).
      const [rows] = await pool.execute<mysql.RowDataPacket[]>(
        "SELECT id, owner_user_id FROM entity_types WHERE id = ? LIMIT 1",
        [payload.entityId]
      );
      const r = rows[0];
      if (!r) throw new Error("entity not found");
      if (!user.isAdmin && String(r.owner_user_id) !== user.id) {
        throw new Error("forbidden");
      }
      entityTypeId = Number(r.id);
    } else {
      const slug = payload.slug || `mailbox-${gUser.email.split("@")[0]}`;
      const label = payload.label || gUser.email;
      const entityType = payload.entityType || "EMAIL";
      const [existing] = await pool.execute<mysql.RowDataPacket[]>(
        "SELECT id FROM entity_types WHERE slug = ? AND owner_user_id = ? LIMIT 1",
        [slug, user.id]
      );
      if ((existing as mysql.RowDataPacket[]).length > 0) {
        entityTypeId = Number(existing[0].id);
      } else {
        const [insert] = await pool.execute<mysql.ResultSetHeader>(
          "INSERT INTO entity_types (slug, label, created_at, entity_type, owner_user_id) VALUES (?, ?, CURDATE(), ?, ?)",
          [slug, label, entityType, user.id]
        );
        entityTypeId = Number(insert.insertId);
      }
    }

    const tokenExpiry = Math.floor(Date.now() / 1000) + Number(tokens.expires_in ?? 3600);
    await pool.query(
      `INSERT INTO user_gmail_tokens
         (entity_type_id, user_id, email, access_token, refresh_token, token_expiry, scope)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         user_id = VALUES(user_id),
         email = VALUES(email),
         access_token = VALUES(access_token),
         refresh_token = COALESCE(VALUES(refresh_token), refresh_token),
         token_expiry = VALUES(token_expiry),
         scope = VALUES(scope)`,
      [entityTypeId, user.id, gUser.email, tokens.access_token, tokens.refresh_token ?? null, tokenExpiry, tokens.scope ?? null]
    );

    dest.searchParams.set("gmail_connected", gUser.email);
    return clearCookies(NextResponse.redirect(dest));
  } catch (e) {
    console.error("[gmail-oauth-callback]", e);
    dest.searchParams.set("gmail_error", String(e).slice(0, 120));
    return clearCookies(NextResponse.redirect(dest));
  }
}
