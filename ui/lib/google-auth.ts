import { readFile } from "fs/promises";
import path from "path";
import { parse as yamlParse } from "yaml";

const g = global as typeof global & { _googleAuthCfg?: GoogleAuthConfig };

export interface GoogleAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export async function loadGoogleAuthConfig(currentOrigin?: string): Promise<GoogleAuthConfig> {
  const cfgPath = path.resolve(process.cwd(), `../config_${process.env.APP_ENV ?? "stage"}.yaml`);
  const raw = await readFile(cfgPath, "utf-8");
  const cfg = yamlParse(raw) as Record<string, unknown>;
  const clientId = String(cfg.GOOGLE_OAUTH_CLIENT_ID ?? "");
  const clientSecret = String(cfg.GOOGLE_OAUTH_CLIENT_SECRET ?? "");
  if (!clientId || !clientSecret) {
    throw new Error(`GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET missing from ${path.basename(cfgPath)}`);
  }
  // APP_ORIGIN in the config file always wins so the redirect_uri matches what's registered in GCP,
  // even when the app runs behind a reverse proxy that hides the public hostname.
  const configuredOrigin = String(cfg.APP_ORIGIN ?? "").trim();
  const origin = configuredOrigin || currentOrigin || "http://localhost:3000";
  return {
    clientId,
    clientSecret,
    redirectUri: `${origin.replace(/\/$/, "")}/api/auth/google/callback`,
  };
}

export function buildGoogleAuthUrl(cfg: GoogleAuthConfig, state: string): string {
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    response_type: "code",
    scope: "openid email profile",
    access_type: "offline",
    prompt: "select_account",
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

/** Build a consent URL with Gmail read scopes (used for per-entity mailbox connect). */
export function buildGmailAuthUrl(cfg: GoogleAuthConfig, redirectUri: string, state: string): string {
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: [
      "openid",
      "email",
      "profile",
      "https://www.googleapis.com/auth/gmail.readonly",
    ].join(" "),
    access_type: "offline",
    // 'consent' guarantees a refresh_token even when the user has already granted this app before.
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export interface GmailTokenBundle {
  access_token: string;
  refresh_token?: string;
  expires_in: number;   // seconds
  scope: string;
  id_token?: string;
}

export async function exchangeCodeForGmailTokens(
  cfg: GoogleAuthConfig,
  code: string,
  redirectUri: string
): Promise<{ tokens: GmailTokenBundle; user: GoogleUserInfo }> {
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    }).toString(),
  });
  if (!tokenRes.ok) {
    throw new Error(`token exchange failed: ${tokenRes.status} ${await tokenRes.text()}`);
  }
  const tokens = await tokenRes.json() as GmailTokenBundle;

  const userRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { Authorization: `Bearer ${tokens.access_token}` },
  });
  if (!userRes.ok) throw new Error(`userinfo failed: ${userRes.status}`);
  const user = await userRes.json() as GoogleUserInfo;
  return { tokens, user };
}

export interface GoogleUserInfo {
  sub: string;
  email: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
}

export async function exchangeCodeForUser(cfg: GoogleAuthConfig, code: string): Promise<GoogleUserInfo> {
  // 1. code -> tokens
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      redirect_uri: cfg.redirectUri,
      grant_type: "authorization_code",
    }).toString(),
  });
  if (!tokenRes.ok) {
    throw new Error(`token exchange failed: ${tokenRes.status} ${await tokenRes.text()}`);
  }
  const tokenJson = await tokenRes.json() as { access_token: string; id_token?: string };

  // 2. access_token -> userinfo
  const userRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { Authorization: `Bearer ${tokenJson.access_token}` },
  });
  if (!userRes.ok) {
    throw new Error(`userinfo failed: ${userRes.status}`);
  }
  return await userRes.json() as GoogleUserInfo;
}
