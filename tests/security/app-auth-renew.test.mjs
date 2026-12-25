import assert from "node:assert/strict";
import crypto from "node:crypto";
import { registerHooks } from "node:module";
import test from "node:test";

import { createNextAuthSessionCookie } from "../../scripts/_lib/site-admin-auth-cookie.mjs";
import { auditOnlyDatabase } from "../helpers/audit-database.mjs";
import { importServerModule, registerServerModuleHooks } from "../helpers/server-module-hooks.mjs";

registerServerModuleHooks();
registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(
      specifier === "next/server" || specifier === "next/headers" ? `${specifier}.js` : specifier,
      context,
    );
  },
});

const { NextRequest } = await import("next/server");
const { APP_SESSION_MAX_SECONDS, issueSiteAdminAppToken, verifySiteAdminAppToken } =
  await importServerModule("lib/server/site-admin-app-token.ts");
const { resetRateLimitForTests } = await importServerModule("lib/server/rate-limit.ts");
const { GET: authorize } = await importServerModule("app/api/site-admin/app-auth/authorize/route.ts");
const { POST } = await importServerModule("app/api/site-admin/app-auth/renew/route.ts");

const DAY = 24 * 60 * 60;
const SECRET = "local-fixture-secret-only";
const LOGIN = "renewal-fixture@example.test";
const SIGNED_IN = Date.parse("2026-01-01T00:00:00.000Z");
const STAGING = "https://staging.example.test";
const PRODUCTION = "https://jinkunchen.com";

const iso = (days) => new Date(SIGNED_IN + days * DAY * 1000).toISOString();
const claims = (token) => JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));

function signed(payload, secret = SECRET) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const body = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({
    iss: "site-admin", aud: "site-admin-app", sub: LOGIN, env: "staging", ...payload,
  })}`;
  return `${body}.${crypto.createHmac("sha256", secret).update(body).digest("base64url")}`;
}

/** Fixture environment, a movable clock, and an audit sink that never leaves the test. */
function setup(t, env = {}) {
  const values = {
    SITE_ADMIN_AUTH_MODE: "legacy",
    SITE_ADMIN_EMAILS: LOGIN,
    SITE_ADMIN_GITHUB_USERS: "",
    SITE_ADMIN_APP_TOKEN_SECRET: SECRET,
    ...env,
  };
  for (const [key, value] of Object.entries(values)) {
    const original = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
  }
  const { binding, events: audit } = auditOnlyDatabase();
  const context = Symbol.for("__cloudflare-context__");
  const previousContext = globalThis[context];
  globalThis[context] = { env: { SITE_ADMIN_DB: binding } };
  t.after(() => {
    if (previousContext === undefined) delete globalThis[context];
    else globalThis[context] = previousContext;
  });
  // Nothing in these routes may reach the network.
  t.mock.method(globalThis, "fetch", async () => { throw new Error("A test request tried to leave the machine."); });
  t.mock.timers.enable({ apis: ["Date"], now: SIGNED_IN });
  resetRateLimitForTests();
  const goToDay = (days) => t.mock.timers.setTime(SIGNED_IN + days * DAY * 1000);
  return { audit, goToDay };
}

async function renew(token, { origin = STAGING, headers = {} } = {}) {
  const response = await POST(new NextRequest(`${origin}/api/site-admin/app-auth/renew`, {
    method: "POST",
    headers: { ...(token && { authorization: `Bearer ${token}` }), ...headers },
  }));
  assert.equal(response.headers.get("cache-control"), "no-store");
  return { status: response.status, headers: response.headers, body: await response.json() };
}

async function assertRefused(token, status, code, options) {
  const { status: actual, body } = await renew(token, options);
  assert.equal(actual, status);
  assert.equal(body.ok, false);
  assert.equal(body.code, code);
  assert.equal(JSON.stringify(body).includes("eyJ"), false, "a refusal must not carry any token");
}

test("renew: a valid token is exchanged for one with the same login, audience, and environment", async (t) => {
  const { audit, goToDay } = setup(t);
  const first = issueSiteAdminAppToken(LOGIN, { environment: "staging" });
  assert.equal(first.expiresAt, iso(30));

  goToDay(20);
  const { status, body } = await renew(first.token);
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(body.data).sort(), ["expiresAt", "login", "renewAfter", "sessionExpiresAt", "token"]);
  assert.equal(body.data.login, LOGIN);
  assert.equal(body.data.expiresAt, iso(50));
  assert.equal(body.data.sessionExpiresAt, iso(180));
  assert.equal(body.data.renewAfter, iso(27.5));

  const before = claims(first.token);
  const after = claims(body.data.token);
  for (const key of ["iss", "aud", "sub", "env", "auth_time"]) assert.equal(after[key], before[key], key);
  assert.deepEqual(verifySiteAdminAppToken(body.data.token, { environment: "staging" }), {
    ok: true, login: LOGIN, expiresAt: iso(50),
  });

  // A lost response is safe to repeat: the old token still renews.
  assert.equal((await renew(first.token)).status, 200);

  assert.deepEqual(audit[0], {
    actor: LOGIN, action: "app-auth.token.renew", result: "success",
    endpoint: "/api/site-admin/app-auth/renew", method: "POST", status: 200, code: null, message: null,
    metadata: { environment: "staging", expiresAt: iso(50), sessionExpiresAt: iso(180) },
  });
});

test("renew: an expired token is refused", async (t) => {
  const { audit, goToDay } = setup(t);
  const { token } = issueSiteAdminAppToken(LOGIN, { environment: "staging" });
  goToDay(30);
  await assertRefused(token, 401, "APP_TOKEN_EXPIRED");
  assert.deepEqual(audit.map(({ actor, result, code }) => ({ actor, result, code })), [
    { actor: LOGIN, result: "error", code: "APP_TOKEN_EXPIRED" },
  ]);
});

test("renew: a token from the other environment is refused both ways", async (t) => {
  setup(t);
  const staging = issueSiteAdminAppToken(LOGIN, { environment: "staging" }).token;
  const production = issueSiteAdminAppToken(LOGIN, { environment: "production" }).token;
  const unbound = issueSiteAdminAppToken(LOGIN).token;
  await assertRefused(staging, 401, "APP_TOKEN_WRONG_ENVIRONMENT", { origin: PRODUCTION });
  await assertRefused(production, 401, "APP_TOKEN_WRONG_ENVIRONMENT", { origin: STAGING });
  await assertRefused(unbound, 401, "APP_TOKEN_WRONG_ENVIRONMENT", { origin: STAGING });
  assert.equal((await renew(production, { origin: PRODUCTION })).body.data.login, LOGIN);
});

test("renew: a login taken off the allowlist is refused even with a valid token", async (t) => {
  const { audit } = setup(t);
  const { token } = issueSiteAdminAppToken(LOGIN, { environment: "staging" });
  assert.equal((await renew(token)).status, 200);
  process.env.SITE_ADMIN_EMAILS = "someone-else@example.test";
  await assertRefused(token, 403, "APP_LOGIN_NOT_ALLOWED");
  assert.deepEqual(audit.map(({ actor, result, code }) => ({ actor, result, code })), [
    { actor: LOGIN, result: "success", code: null },
    { actor: LOGIN, result: "error", code: "APP_LOGIN_NOT_ALLOWED" },
  ]);
});

test("renew: following renewAfter keeps one sign-in going up to its maximum lifetime and no further", async (t) => {
  const { goToDay } = setup(t);
  assert.equal(APP_SESSION_MAX_SECONDS, 180 * DAY);
  let { token } = issueSiteAdminAppToken(LOGIN, { environment: "staging" });
  let expiresAt = iso(30);
  let day = 0;
  for (let count = 0; day !== null; count += 1) {
    assert.ok(count < 60, "renewals must end");
    goToDay(day);
    const { status, body } = await renew(token);
    assert.equal(status, 200);
    assert.ok(body.data.expiresAt >= expiresAt, "a renewal never shortens the sign-in");
    assert.ok(body.data.expiresAt <= iso(180));
    assert.equal(body.data.sessionExpiresAt, iso(180));
    ({ token, expiresAt } = body.data);
    const { renewAfter } = body.data;
    assert.equal(renewAfter === null, expiresAt === iso(180));
    day = renewAfter && (Date.parse(renewAfter) - SIGNED_IN) / (DAY * 1000);
  }
  goToDay(179.9);
  assert.equal((await renew(token)).body.data.expiresAt, iso(180));
  goToDay(180);
  await assertRefused(token, 401, "APP_TOKEN_EXPIRED");
});

test("renew: a sign-in past its maximum lifetime is refused before the token itself expires", async (t) => {
  const { audit, goToDay } = setup(t);
  const seconds = SIGNED_IN / 1000;
  goToDay(181);
  const iat = seconds + 170 * DAY;
  await assertRefused(signed({ auth_time: seconds, iat, exp: iat + 30 * DAY }), 401, "APP_SESSION_ENDED");
  // A token from before renewals existed has no auth_time and counts from iat.
  await assertRefused(signed({ iat: seconds, exp: seconds + 200 * DAY }), 401, "APP_SESSION_ENDED");
  assert.equal((await renew(signed({ iat, exp: iat + 30 * DAY }))).body.data.sessionExpiresAt, iso(350));
  assert.deepEqual(audit.map(({ code }) => code), ["APP_SESSION_ENDED", "APP_SESSION_ENDED", null]);
});

test("sign-in: an app token cannot start a new one and so restart its maximum lifetime", async (t) => {
  const { audit, goToDay } = setup(t, { NEXTAUTH_SECRET: SECRET });
  const { token } = issueSiteAdminAppToken(LOGIN, { environment: "staging" });
  goToDay(10);
  const signIn = async (headers) => {
    const query = "redirect_uri=http%3A%2F%2F127.0.0.1%3A5311%2Fcallback&state=abc";
    const response = await authorize(new NextRequest(`${STAGING}/api/site-admin/app-auth/authorize?${query}`, { headers }));
    assert.equal(response.status, 302);
    return new URL(response.headers.get("location"));
  };

  assert.equal((await signIn({ authorization: `Bearer ${token}` })).pathname, "/api/auth/signin");
  assert.equal(audit.length, 0);

  const browser = await createNextAuthSessionCookie();
  const callback = await signIn({ cookie: browser.cookie });
  assert.equal(callback.origin, "http://127.0.0.1:5311");
  assert.equal(callback.searchParams.get("expiresAt"), iso(40));
  assert.equal(claims(callback.searchParams.get("token")).auth_time, Date.parse(iso(10)) / 1000);
  assert.deepEqual(audit.map(({ action, result }) => ({ action, result })), [
    { action: "app-auth.token.issue", result: "success" },
  ]);
});

test("renew: forged, malformed, and missing tokens are refused without an audit row", async (t) => {
  const { audit } = setup(t);
  const { token } = issueSiteAdminAppToken(LOGIN, { environment: "staging" });
  const now = SIGNED_IN / 1000;
  const forged = signed({ iat: now, exp: now + 30 * DAY }, "another-secret");
  const [header, , signature] = token.split(".");
  const altered = [header, Buffer.from(JSON.stringify({ ...claims(token), sub: "other@example.test" })).toString("base64url"), signature].join(".");
  for (const bad of [forged, altered, `${token}x`, "not-a-token", ""]) {
    await assertRefused(bad, 401, "APP_TOKEN_INVALID");
  }
  await assertRefused("", 401, "APP_TOKEN_INVALID", { headers: { cookie: "next-auth.session-token=fixture" } });
  assert.deepEqual(audit, []);
});

test("renew: is refused where app tokens are not an accepted sign-in", async (t) => {
  setup(t, { SITE_ADMIN_AUTH_MODE: "cf-access" });
  const { token } = issueSiteAdminAppToken(LOGIN, { environment: "staging" });
  await assertRefused(token, 403, "APP_LOGIN_NOT_ALLOWED");
});

test("renew: a server without an allowlist or secret reports its own fault", async (t) => {
  setup(t);
  const { token } = issueSiteAdminAppToken(LOGIN, { environment: "staging" });
  process.env.SITE_ADMIN_EMAILS = "";
  await assertRefused(token, 500, "ADMIN_ALLOWLIST_MISSING");
  const secrets = ["SITE_ADMIN_APP_TOKEN_SECRET", "NEXTAUTH_SECRET", "AUTH_SECRET"];
  const originals = secrets.map((key) => [key, process.env[key]]);
  t.after(() => originals.forEach(([key, value]) => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }));
  for (const key of secrets) process.env[key] = "";
  await assertRefused(token, 500, "AUTH_SECRET_MISSING");
});

test("renew: requests are limited per address", async (t) => {
  setup(t);
  const { token } = issueSiteAdminAppToken(LOGIN, { environment: "staging" });
  const from = (address) => ({ headers: { "cf-connecting-ip": address } });
  for (let count = 0; count < 10; count += 1) {
    assert.equal((await renew(token, from("192.0.2.1"))).status, 200);
  }
  const limited = await renew(token, from("192.0.2.1"));
  assert.equal(limited.status, 429);
  assert.equal(limited.body.code, "RATE_LIMITED");
  assert.equal(limited.headers.get("retry-after"), "60");
  assert.equal((await renew(token, from("192.0.2.2"))).status, 200);
});
