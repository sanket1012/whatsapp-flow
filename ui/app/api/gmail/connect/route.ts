import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { buildGmailAuthUrl, loadGoogleAuthConfig } from "@/lib/google-auth";
import { getSessionUser } from "@/lib/session";

/**
 * Start the Gmail-connect OAuth flow.
 *
 * Called by the entity-create wizard (non-admin) with the slug/label the user typed.
 * We *don't* create the entity yet — we stash the create-args in a cookie and let the
 * callback finish both steps atomically (entity insert + token save).
 *
 * Query params:
 *   - slug          (required) — desired entity slug
 *   - label         (optional) — display label; defaults to slug
 *   - entity_type   (optional) — "EMAIL" | "WHATSAPP_MESSAGE"; defaults to EMAIL
 *
 * Existing-entity connect: pass `entity_id` instead of slug/label to attach Gmail to an entity that already exists.
 */
export async function GET(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.redirect(new URL("/login", req.nextUrl.origin));

  const slug = req.nextUrl.searchParams.get("slug")?.trim() ?? "";
  const label = req.nextUrl.searchParams.get("label")?.trim() ?? "";
  const entityType = req.nextUrl.searchParams.get("entity_type")?.trim() ?? "EMAIL";
  const entityId = req.nextUrl.searchParams.get("entity_id")?.trim() ?? "";

  if (!entityId && !slug) {
    return NextResponse.json({ error: "slug or entity_id required" }, { status: 400 });
  }

  try {
    const cfg = await loadGoogleAuthConfig(req.nextUrl.origin);
    const redirectUri = cfg.redirectUri.replace("/auth/google/callback", "/gmail/callback");
    const state = crypto.randomBytes(16).toString("hex");
    const url = buildGmailAuthUrl(cfg, redirectUri, state);

    const res = NextResponse.redirect(url);
    // Short-lived, HttpOnly cookies carry the flow context to the callback.
    const cookieOpts = { httpOnly: true, sameSite: "lax" as const, path: "/", maxAge: 600 };
    res.cookies.set("gmail_oauth_state", state, cookieOpts);
    res.cookies.set("gmail_oauth_payload", JSON.stringify({ slug, label, entityType, entityId }), cookieOpts);
    return res;
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
