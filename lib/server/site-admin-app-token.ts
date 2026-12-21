import crypto from "node:crypto";

type SiteAdminAppTokenPayload = {
  iss: "site-admin";
  aud: "site-admin-app";
  sub: string;
  env?: SiteAdminAppTokenEnvironment;
  // When the person last signed in through the browser. A renewed token keeps
  // it; a token from before renewals existed has none, and its `iat` is that time.
  auth_time?: number;
  iat: number;
  exp: number;
};

export type SiteAdminAppTokenEnvironment = "staging" | "production";

export type SiteAdminAppTokenIssueResult = {
  token: string;
  expiresAt: string;
};

export type SiteAdminAppTokenFailureReason =
  | "config"
  | "invalid"
  | "environment"
  | "expired"
  | "session-ended";

// `login` is set only once the signature has been checked.
type SiteAdminAppTokenFailure = {
  ok: false;
  reason: SiteAdminAppTokenFailureReason;
  error: string;
  login?: string;
};

export type SiteAdminAppTokenVerifyResult =
  | { ok: true; login: string; expiresAt: string }
  | SiteAdminAppTokenFailure;

export type SiteAdminAppTokenRenewal = SiteAdminAppTokenIssueResult & {
  login: string;
  /** Latest time renewals can reach. After it, only a browser sign-in helps. */
  sessionExpiresAt: string;
  /** When to renew next, or null once `expiresAt` has reached `sessionExpiresAt`. */
  renewAfter: string | null;
};

export type SiteAdminAppTokenRenewResult =
  | ({ ok: true } & SiteAdminAppTokenRenewal)
  | SiteAdminAppTokenFailure;

// 30-day TTL — desktop-app friendly. The token lives only in the app's own
// credential store on one machine, and an app in regular use renews it, so
// this is how long that machine can stay off without a new sign-in. There is
// no per-token revocation: take the login off the allowlist, or rotate
// SITE_ADMIN_APP_TOKEN_SECRET / NEXTAUTH_SECRET to end every token at once.
// Web-context callers that want a shorter window should pass `ttlSeconds`.
const DEFAULT_TOKEN_TTL_SECONDS = 60 * 60 * 24 * 30;

// Longest one browser sign-in can be kept going by renewals. Without a limit,
// a copied token could be renewed forever.
export const APP_SESSION_MAX_SECONDS = 60 * 60 * 24 * 180;

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

function base64UrlDecode(input: string): Buffer {
  return Buffer.from(input, "base64url");
}

function getTokenSecret(): string {
  const secret = String(
    process.env.SITE_ADMIN_APP_TOKEN_SECRET ||
      process.env.NEXTAUTH_SECRET ||
      process.env.AUTH_SECRET ||
      "",
  ).trim();
  return secret;
}

function signToken(data: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(data, "utf8").digest("base64url");
}

function toLogin(raw: unknown): string {
  return String(raw || "").trim().toLowerCase();
}

function toIso(seconds: number): string {
  return new Date(seconds * 1000).toISOString();
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function encodeToken(payload: SiteAdminAppTokenPayload, secret: string): string {
  const header = { alg: "HS256", typ: "JWT" as const };
  const body = `${base64UrlEncode(JSON.stringify(header))}.${base64UrlEncode(JSON.stringify(payload))}`;
  return `${body}.${signToken(body, secret)}`;
}

function normalizeEnvironment(value: unknown): SiteAdminAppTokenEnvironment | null {
  const raw = String(value || "").trim().toLowerCase();
  if (raw === "staging") return "staging";
  if (raw === "production" || raw === "prod") return "production";
  return null;
}

export function inferSiteAdminAppTokenEnvironment(
  value: string | URL,
): SiteAdminAppTokenEnvironment | null {
  const url = typeof value === "string" ? new URL(value) : value;
  const hostname = url.hostname.toLowerCase();
  if (hostname === "staging.jinkunchen.com" || hostname.startsWith("staging.")) {
    return "staging";
  }
  if (hostname === "jinkunchen.com" || hostname === "www.jinkunchen.com") {
    return "production";
  }
  return normalizeEnvironment(process.env.CLOUDFLARE_DEPLOY_ENV || process.env.DEPLOY_ENV);
}

export function issueSiteAdminAppToken(
  login: string,
  opts?: { ttlSeconds?: number; environment?: SiteAdminAppTokenEnvironment | null },
): SiteAdminAppTokenIssueResult {
  const secret = getTokenSecret();
  if (!secret) {
    throw new Error("SITE_ADMIN_APP_TOKEN_SECRET or NEXTAUTH_SECRET is required");
  }

  const normalizedLogin = toLogin(login);
  if (!normalizedLogin) throw new Error("Missing login for app token");
  const now = nowSeconds();
  const ttl = Math.max(60, Math.floor(opts?.ttlSeconds || DEFAULT_TOKEN_TTL_SECONDS));
  const payload: SiteAdminAppTokenPayload = {
    iss: "site-admin",
    aud: "site-admin-app",
    sub: normalizedLogin,
    auth_time: now,
    iat: now,
    exp: now + ttl,
  };
  if (opts?.environment) payload.env = opts.environment;

  return { token: encodeToken(payload, secret), expiresAt: toIso(payload.exp) };
}

function verifySignature(
  inputSignature: string,
  expectedSignature: string,
): boolean {
  const a = Buffer.from(inputSignature);
  const b = Buffer.from(expectedSignature);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function readVerifiedPayload(
  token: string,
  environment: SiteAdminAppTokenEnvironment | null | undefined,
): { ok: true; payload: SiteAdminAppTokenPayload; secret: string } | SiteAdminAppTokenFailure {
  const rawToken = String(token || "").trim();
  if (!rawToken) return { ok: false, reason: "invalid", error: "Missing app token" };
  const parts = rawToken.split(".");
  if (parts.length !== 3) {
    return { ok: false, reason: "invalid", error: "Invalid app token format" };
  }

  const secret = getTokenSecret();
  if (!secret) {
    return {
      ok: false,
      reason: "config",
      error: "Missing SITE_ADMIN_APP_TOKEN_SECRET/NEXTAUTH_SECRET",
    };
  }

  const [headerPart, payloadPart, signature] = parts;
  const expected = signToken(`${headerPart}.${payloadPart}`, secret);
  if (!verifySignature(signature, expected)) {
    return { ok: false, reason: "invalid", error: "Invalid app token signature" };
  }

  let payload: SiteAdminAppTokenPayload | null = null;
  try {
    payload = JSON.parse(base64UrlDecode(payloadPart).toString("utf8")) as SiteAdminAppTokenPayload;
  } catch {
    return { ok: false, reason: "invalid", error: "Invalid app token payload" };
  }

  if (!payload || payload.iss !== "site-admin" || payload.aud !== "site-admin-app") {
    return { ok: false, reason: "invalid", error: "Invalid app token audience" };
  }
  const login = toLogin(payload.sub);
  if (!login) return { ok: false, reason: "invalid", error: "Invalid app token subject" };
  if (environment && payload.env !== environment) {
    return { ok: false, reason: "environment", error: "Invalid app token environment", login };
  }
  if (!Number.isFinite(payload.exp) || payload.exp <= nowSeconds()) {
    return { ok: false, reason: "expired", error: "App token expired", login };
  }

  return { ok: true, payload: { ...payload, sub: login }, secret };
}

export function verifySiteAdminAppToken(
  token: string,
  opts?: { environment?: SiteAdminAppTokenEnvironment | null },
): SiteAdminAppTokenVerifyResult {
  const verified = readVerifiedPayload(token, opts?.environment);
  if (!verified.ok) return verified;
  return { ok: true, login: verified.payload.sub, expiresAt: toIso(verified.payload.exp) };
}

/**
 * Exchange a still-valid app token for a new one with the same login, audience,
 * environment, and sign-in time. The old token keeps working until its own
 * expiry, so an app that loses the response can simply ask again.
 *
 * The caller must also check that the login is still allowed.
 */
export function renewSiteAdminAppToken(
  token: string,
  opts?: { environment?: SiteAdminAppTokenEnvironment | null },
): SiteAdminAppTokenRenewResult {
  const verified = readVerifiedPayload(token, opts?.environment);
  if (!verified.ok) return verified;

  const { payload, secret } = verified;
  const now = nowSeconds();
  const signedInAt = payload.auth_time ?? payload.iat;
  const sessionEnd = signedInAt + APP_SESSION_MAX_SECONDS;
  if (!Number.isFinite(sessionEnd) || sessionEnd <= now) {
    return {
      ok: false,
      reason: "session-ended",
      error: "App sign-in has reached its maximum lifetime",
      login: payload.sub,
    };
  }

  // A token issued with a shorter lifetime must not grow into a 30-day one.
  const ttl = Math.min(DEFAULT_TOKEN_TTL_SECONDS, payload.exp - payload.iat);
  const exp = Math.min(now + ttl, sessionEnd);
  const renewed: SiteAdminAppTokenPayload = {
    ...payload,
    auth_time: signedInAt,
    iat: now,
    exp,
  };
  return {
    ok: true,
    login: payload.sub,
    token: encodeToken(renewed, secret),
    expiresAt: toIso(exp),
    sessionExpiresAt: toIso(sessionEnd),
    // Renewing a quarter of the way in (about weekly) means a Mac that is
    // switched off for up to three weeks is still signed in afterwards.
    renewAfter: exp < sessionEnd ? toIso(now + Math.floor((exp - now) / 4)) : null,
  };
}
