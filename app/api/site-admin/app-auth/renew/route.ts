import type { NextRequest } from "next/server";

import {
  apiError,
  apiPayloadOk,
  applyAdminRateLimit,
  readBearerToken,
  requireSiteAdminContext,
} from "@/lib/server/site-admin-api";
import {
  inferSiteAdminAppTokenEnvironment,
  renewSiteAdminAppToken,
  verifySiteAdminAppToken,
  type SiteAdminAppTokenFailureReason,
} from "@/lib/server/site-admin-app-token";
import { writeSiteAdminAuditLog } from "@/lib/server/site-admin-audit-log";

export const runtime = "nodejs";

const ENDPOINT = "/api/site-admin/app-auth/renew";

// An app renews about once a week, so a burst is a fault or a probe.
const RATE_LIMIT = {
  namespace: "site-admin-app-auth-renew",
  maxRequests: 10,
  windowMs: 60 * 1000,
};

const REFUSALS: Record<
  SiteAdminAppTokenFailureReason | "login",
  { status: number; code: string; error: string }
> = {
  config: {
    status: 500,
    code: "AUTH_SECRET_MISSING",
    error: "Missing NEXTAUTH_SECRET/SITE_ADMIN_APP_TOKEN_SECRET",
  },
  invalid: {
    status: 401,
    code: "APP_TOKEN_INVALID",
    error: "This app token is not valid. Sign in again.",
  },
  environment: {
    status: 401,
    code: "APP_TOKEN_WRONG_ENVIRONMENT",
    error: "This app token was issued for another environment. Sign in again on this one.",
  },
  expired: {
    status: 401,
    code: "APP_TOKEN_EXPIRED",
    error: "This app token has expired. Sign in again.",
  },
  "session-ended": {
    status: 401,
    code: "APP_SESSION_ENDED",
    error: "This sign-in has reached its maximum lifetime. Sign in again.",
  },
  login: {
    status: 403,
    code: "APP_LOGIN_NOT_ALLOWED",
    error: "App sign-in is no longer allowed for this login.",
  },
};

async function refuse(reason: keyof typeof REFUSALS, login?: string): Promise<Response> {
  const { status, code, error } = REFUSALS[reason];
  // `login` is known only for a token this site really signed. Requests without
  // one are not recorded, so anonymous traffic cannot fill the audit log.
  if (login) {
    await writeSiteAdminAuditLog({
      action: "app-auth.token.renew",
      result: "error",
      actor: login,
      endpoint: ENDPOINT,
      method: "POST",
      status,
      code,
      message: error,
    });
  }
  return apiError(error, { status, code });
}

/**
 * Exchange the app token in the Authorization header for a new one, so an app
 * in regular use does not have to send the person through the browser every
 * 30 days. The client contract is in docs/runbooks/calendar-observation-sync.md.
 */
export async function POST(req: NextRequest) {
  const throttled = applyAdminRateLimit(req, RATE_LIMIT);
  if (throttled) return throttled;

  const token = readBearerToken(req);
  const environment = inferSiteAdminAppTokenEnvironment(req.url);
  const current = verifySiteAdminAppToken(token, { environment });
  if (!current.ok) return refuse(current.reason, current.login);

  // The shared guard applies the sign-in mode and today's allowlist. It must
  // have accepted this token: a browser session or a Cloudflare Access identity
  // on the same request does not entitle anyone to a renewed one.
  const auth = await requireSiteAdminContext(req, {
    requireAllowlist: true,
    requireAuthSecret: true,
  });
  if (!auth.ok && auth.res.status !== 401) return auth.res;
  if (!auth.ok || !auth.value.appTokenExpiresAt) return refuse("login", current.login);

  const renewed = renewSiteAdminAppToken(token, { environment });
  if (!renewed.ok) return refuse(renewed.reason, renewed.login);

  const { login, expiresAt, sessionExpiresAt, renewAfter } = renewed;
  await writeSiteAdminAuditLog({
    action: "app-auth.token.renew",
    result: "success",
    actor: login,
    endpoint: ENDPOINT,
    method: "POST",
    status: 200,
    metadata: { environment, expiresAt, sessionExpiresAt },
  });
  return apiPayloadOk({ token: renewed.token, login, expiresAt, sessionExpiresAt, renewAfter });
}
