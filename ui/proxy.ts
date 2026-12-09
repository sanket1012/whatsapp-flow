import { NextRequest, NextResponse } from "next/server";

// `/api/auth` matches all /api/auth/* routes (login POST + Google OAuth start/callback) via startsWith below.
// `/api/marketplace` is called by the external marketplace portal (server-to-server, no session).
// The route is open: no token or session required.
const PUBLIC_PATHS = ["/login", "/api/auth", "/api/gmail/pubsub", "/api/marketplace"];

// UUID pattern — real users get their DB UUID; fallback session uses the synthetic UUID
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;

  const isPublic = PUBLIC_PATHS.some((p) => pathname.startsWith(p));
  if (isPublic) return NextResponse.next();

  const auth = req.cookies.get("wa_auth");
  if (auth?.value && (UUID_RE.test(auth.value) || auth.value === "1")) return NextResponse.next();

  const loginUrl = req.nextUrl.clone();
  loginUrl.pathname = "/login";
  return NextResponse.redirect(loginUrl);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
