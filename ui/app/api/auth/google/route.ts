import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { buildGoogleAuthUrl, loadGoogleAuthConfig } from "@/lib/google-auth";

function resolveOrigin(req: NextRequest): string {
  // Behind a reverse proxy Next.js may see http://, but the browser used https://.
  // Prefer forwarded headers so the redirect_uri matches what's registered in GCP.
  const proto = req.headers.get("x-forwarded-proto") ?? req.nextUrl.protocol.replace(":", "");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? req.nextUrl.host;
  return `${proto}://${host}`;
}

export async function GET(req: NextRequest) {
  try {
    const origin = resolveOrigin(req);
    const cfg = await loadGoogleAuthConfig(origin);
    const state = crypto.randomBytes(16).toString("hex");
    const url = buildGoogleAuthUrl(cfg, state);
    const res = NextResponse.redirect(url);
    // stash state in a short-lived cookie to validate on callback
    res.cookies.set("g_oauth_state", state, {
      httpOnly: true, sameSite: "lax", path: "/", maxAge: 600,
    });
    return res;
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
