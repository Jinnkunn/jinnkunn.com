// A page of the site is only read. Next.js answered other methods on some pages
// with a 500, so the Worker refuses them first.

import assert from "node:assert/strict";
import test from "node:test";

import { publishedSite, reachedNext } from "../helpers/published-site.mjs";

const form = { body: "x=1", headers: { "content-type": "application/x-www-form-urlencoded" } };
const requests = [
  { method: "POST", ...form }, { method: "PUT", ...form }, { method: "PATCH", ...form }, { method: "DELETE" }, { method: "OPTIONS" },
];

test("a page refuses every method but GET and HEAD before the request reaches Next.js", async (t) => {
  const { visit } = publishedSite(t);
  for (const request of requests) {
    for (const path of ["/", "/news", "/news/", "/blog/a-post", "/teaching/archive/2024-25-fall", "/no-such-page"]) {
      const response = await visit(path, request);
      assert.equal(response.status, 405, `${request.method} ${path}`);
      assert.equal(response.headers.get("allow"), "GET, HEAD", `${request.method} ${path}`);
      assert.equal(response.headers.get("cache-control"), "no-store", `${request.method} ${path}`);
      assert.ok(response.headers.get("strict-transport-security"), "it leaves with the security headers");
    }
  }
  const action = { method: "POST", body: form.body, headers: { ...form.headers, "next-action": "0123456789abcdef" } };
  assert.equal((await visit("/", action)).status, 405);
});

test("the same methods on anything that is not a page still reach Next.js", async (t) => {
  const { visit } = publishedSite(t);
  for (const request of requests) {
    for (const path of [
      "/api/site-auth", "/api/search", "/api/auth/callback/github", "/site-admin", "/site-admin/login", "/auth",
      "/rss.xml", "/sitemap.xml", "/_next/static/chunks/x.js", "/cdn-cgi/rum",
    ]) {
      assert.ok(await reachedNext(await visit(path, request)), `${request.method} ${path}`);
    }
  }
});

test("a page is read as before", async (t) => {
  const { visit } = publishedSite(t);
  const page = await visit("/");
  assert.equal(page.status, 200);
  assert.equal(await page.text(), "<h1>Home</h1>");
  const head = await visit("/", { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("allow"), null);
});
