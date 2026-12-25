import assert from "node:assert/strict";
import test from "node:test";

import { ORIGIN, publishedSite, reachedNext } from "../helpers/published-site.mjs";
import { sessionCookie, signInToStaging } from "../helpers/staging-visitor.mjs";

// What production gives every visitor, and what staging keeps for those who
// signed in: the search, the lists and the announcement that pages load, the
// calendar, the sitemaps.
const DATA = [
  "/api/search?q=news",
  "/api/publications",
  "/api/public/now",
  "/api/public/calendar",
  "/api/public/calendar/calendar.ics",
  "/api/site-announcement",
];
const SITEMAPS = ["/sitemap.xml", "/sitemap-pages.xml", "/sitemap-blog.xml", "/sitemap-teaching.xml", "/sitemap-publications.xml"];

/** The address a refused visitor is sent back to after the sign-in, or null. */
function signInReturn(response) {
  const location = new URL(response.headers.get("location"));
  return location.origin === ORIGIN && location.pathname === "/api/auth/signin" ? location.searchParams.get("callbackUrl") : null;
}

test("a client-side navigation to a published page becomes a page load", async (t) => {
  const { visit } = publishedSite(t);
  assert.equal((await visit("/")).status, 200);
  for (const [path, headers] of [
    ["/", { rsc: "1" }],
    ["/", { "next-router-prefetch": "1" }],
    ["/?_rsc=1a2b3", {}],
  ]) {
    // The runtime has no source for these pages and would answer with an error.
    const response = await visit(path, { headers });
    assert.equal(response.status, 409, JSON.stringify([path, headers]));
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(await response.text(), "");
  }
  assert.ok(await reachedNext(await visit("/not-published", { headers: { rsc: "1" } })));
});

test("search engines are told to leave the staging site out", async (t) => {
  const staging = publishedSite(t);
  const cookie = await signInToStaging(staging.env);
  const production = publishedSite(t);
  // A refusal of each kind, an address that stays open, and what a signed-in visitor gets.
  for (const [path, status, headers = {}] of [
    ["/", 302],
    ["/api/search", 401],
    ["/robots.txt", 404],
    ["/", 200, { cookie }],
    ["/__static/index.html", 404, { cookie }],
  ]) {
    const response = await staging.visit(path, { headers });
    assert.equal(response.status, status, path);
    assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow", path);
    assert.equal((await production.visit(path, { headers })).headers.get("x-robots-tag"), null, path);
  }
});

test("staging gives nothing of the site to a visitor who is not signed in", async (t) => {
  const { env, visit } = publishedSite(t);
  await signInToStaging(env);
  for (const method of ["GET", "HEAD", "POST"]) {
    // A script that reads data gets a status to act on.
    for (const path of DATA) {
      const response = await visit(path, { method });
      assert.equal(response.status, 401, `${method} ${path}`);
      assert.equal(response.headers.get("cache-control"), "private, no-store", path);
      assert.equal(await response.text(), "", path);
    }
    // Everything else leads to the sign-in and back, as a page always did.
    for (const path of [...SITEMAPS, "/rss.xml", "/llms.txt", "/share/news.jpg", "/auth?next=%2Fnews&rid=rule", "/site-admin", "/cv", "/assets/none.png"]) {
      const response = await visit(path, { method });
      assert.equal(response.status, 302, `${method} ${path}`);
      assert.equal(signInReturn(response), path);
      assert.equal(response.headers.get("cache-control"), "private, no-store", path);
      assert.equal(await response.text(), "", path);
    }
  }
  assert.equal((await visit("/", { method: "GET" })).status, 302);
  assert.equal(signInReturn(await visit("/news/?page=2")), "/news?page=2");

  // Somebody else's session, or one that ran out, is no sign-in.
  for (const cookie of [await sessionCookie("somebody-else"), await sessionCookie("site-owner", -60), "__Secure-next-auth.session-token=made-up"]) {
    assert.equal((await visit("/api/search?q=news", { headers: { cookie } })).status, 401);
    assert.equal((await visit("/sitemap.xml", { headers: { cookie } })).status, 302);
  }
  // Neither is the token of one of the apps: those are for the admin API.
  assert.equal((await visit("/api/public/calendar", { headers: { authorization: "Bearer app-token" } })).status, 401);
  // Where the publication keeps its files there is no address, for anybody.
  for (const path of ["/__static/index.html", "/__admin/publication-baseline.json"]) {
    const response = await visit(path);
    assert.equal(response.status, 404, path);
    assert.match(await response.text(), /^Not found$/i, path);
  }
});

test("staging refuses the same content at an address that is written another way", async (t) => {
  const { env, visit } = publishedSite(t);
  await signInToStaging(env);
  // Next.js decodes an address and resolves `..` before it picks the route.
  for (const path of [
    "/%61pi/search?q=news",
    "/api/%73earch?q=news",
    "/api/public/calendar/calendar%2Eics",
    "/%73itemap.xml",
    "/sitemap%2Dpages.xml",
    "/API/search?q=news",
    "/api/search/",
    "//api/search",
    // Out of an open address and into another route.
    "/api/auth/../search?q=news",
    "/api/auth/%2e%2e/search?q=news",
    "/api/auth/.%2E/search?q=news",
    "/api/auth/%2e%2e/%2e%2e/sitemap.xml",
    "/api/site-admin/%2e%2e/public/calendar",
    "/api/site-admin/status/%2e%2e/%2e%2e/%2e%2e/sitemap-pages.xml",
    "/api/auth/..%2fsearch",
    "/api/auth/..%5Csearch",
    "/api/auth/%252e%252e/search",
    "/api/auth//search",
    "/robots.txt/%2e%2e/sitemap.xml",
    "/api/deploy/%2e%2e/search",
    // An address that only starts like an open one.
    "/api/authors",
    "/api/auth",
    "/api/site-admin",
    "/api/site-administrator/status",
    "/api/site-auth/more",
    "/api/deploy/more",
    "/robots.txt.xml",
  ]) {
    const response = await visit(path);
    assert.ok(response.status === 401 || response.status === 302, `${path} answered ${response.status}`);
    assert.equal(response.headers.get("cache-control"), "private, no-store", path);
    assert.equal(await response.text(), "", path);
  }
});

test("staging still answers everyone where signing in, the apps and browsers need it", async (t) => {
  const { env, visit } = publishedSite(t);
  await signInToStaging(env);
  for (const [path, init] of [
    // Signing in, with either account.
    ["/api/auth/signin?callbackUrl=%2Fnews"],
    ["/api/auth/csrf"],
    ["/api/auth/providers"],
    ["/api/auth/session"],
    ["/api/auth/signin/github", { method: "POST" }],
    ["/api/auth/callback/github?code=code&state=state"],
    ["/api/auth/callback/jinnkunn-auth?code=code&state=state"],
    ["/api/auth/error?error=AccessDenied"],
    // The admin API, where every route asks who calls. The apps send a token.
    ["/api/site-admin/status"],
    ["/api/site-admin/app-auth/exchange", { method: "POST" }],
    ["/api/site-admin/release-jobs/job-1/events", { method: "POST", headers: { authorization: "Bearer app-token" } }],
    ["/api/site-admin/pages/teaching/2026-fall", { headers: { authorization: "Bearer app-token" } }],
    // The password form of a protected page, and the deploy hook.
    ["/api/site-auth", { method: "POST" }],
    ["/api/deploy", { method: "POST" }],
    // What crawlers and browsers ask for without cookies.
    ["/robots.txt"],
    ["/robots.txt/"],
    ["/favicon.ico"],
    ["/apple-touch-icon.png"],
    ["/apple-touch-icon-precomposed.png"],
    ["/site.webmanifest"],
    ["/manifest.json"],
    ["/browserconfig.xml"],
    ["/safari-pinned-tab.svg"],
  ]) {
    assert.ok(await reachedNext(await visit(path, init)), path);
  }
});

test("staging answers a signed-in visitor as before, and production answers everyone", async (t) => {
  const staging = publishedSite(t);
  const cookie = await signInToStaging(staging.env);
  const production = publishedSite(t);
  for (const path of [...DATA, ...SITEMAPS, "/auth?next=%2Fnews&rid=rule", "/%61pi/search?q=news", "/api/auth/%2e%2e/search?q=news"]) {
    for (const method of ["GET", "HEAD"]) {
      assert.ok(await reachedNext(await staging.visit(path, { method, headers: { cookie } })), `signed in: ${method} ${path}`);
      const response = await production.visit(path, { method });
      // Production leaves the caching of these to the route.
      assert.equal(response.headers.get("cache-control"), null, path);
      assert.ok(await reachedNext(response), `production: ${method} ${path}`);
    }
  }
  // A page comes from the publication for both.
  for (const response of [await staging.visit("/", { headers: { cookie } }), await production.visit("/")]) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-static-overlay"), "1");
    assert.equal(await response.text(), "<h1>Home</h1>");
  }
  // A session means nothing to production, with or without the staging setting's other values.
  Object.assign(production.env, { NEXTAUTH_SECRET: staging.env.NEXTAUTH_SECRET, SITE_ADMIN_GITHUB_USERS: "site-owner" });
  assert.ok(await reachedNext(await production.visit("/api/search?q=news")));
});

test("staging keeps the site's \"Page not found\" page from a visitor who is not signed in", async (t) => {
  // The page shows the menu and the published announcement, like every page.
  const notFound = () => new Response("<nav>Menu</nav><h1>Page not found</h1>", {
    status: 404, headers: { "content-type": "text/html; charset=utf-8" },
  });
  const routes = {
    "/api/auth/signin": () => new Response("<form>Sign in</form>", { headers: { "content-type": "text/html" } }),
    "/api/site-admin/status": () => Response.json({ ok: false, error: "Unauthorized" }, { status: 401 }),
    "/api/site-admin/posts/gone": () => Response.json({ ok: false, error: "Not found" }, { status: 404 }),
  };
  const next = (request) => (routes[new URL(request.url).pathname] ?? notFound)(request);
  const staging = publishedSite(t, { next });
  const cookie = await signInToStaging(staging.env);

  // Open addresses with no route behind them.
  for (const path of ["/api/site-admin/none", "/api/auth/none", "/api/site-admin/posts"]) {
    for (const method of ["GET", "HEAD"]) {
      const response = await staging.visit(path, { method });
      assert.equal(response.status, 404, path);
      assert.equal(response.headers.get("cache-control"), "private, no-store", path);
      assert.equal(response.headers.get("content-type"), null, path);
      assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow", path);
      assert.equal(await response.text(), "", path);
    }
    // A signed-in visitor sees the page.
    assert.match(await (await staging.visit(path, { headers: { cookie } })).text(), /Page not found/, path);
  }
  // What a route itself answers is not touched: the sign-in form, and the admin API's own refusals.
  assert.equal(await (await staging.visit("/api/auth/signin")).text(), "<form>Sign in</form>");
  assert.deepEqual(await (await staging.visit("/api/site-admin/status")).json(), { ok: false, error: "Unauthorized" });
  const gone = await staging.visit("/api/site-admin/posts/gone");
  assert.equal(gone.status, 404);
  assert.deepEqual(await gone.json(), { ok: false, error: "Not found" });

  // Production shows the page to everyone.
  const production = publishedSite(t, { next });
  const response = await production.visit("/api/site-admin/none");
  assert.equal(response.status, 404);
  assert.match(await response.text(), /Page not found/);
});
