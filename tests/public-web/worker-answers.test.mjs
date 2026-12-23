import assert from "node:assert/strict";
import test from "node:test";

import { publishedSite, reachedNext } from "../helpers/published-site.mjs";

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
  staging.env.STAGING_GATE = "1";
  const production = publishedSite(t);
  // The first is sent to the sign-in by Next.js, the second is answered here.
  for (const path of ["/", "/__static/index.html"]) {
    const response = await staging.visit(path);
    assert.equal(response.status, 404, path);
    assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow", path);
    assert.equal((await production.visit(path)).headers.get("x-robots-tag"), null, path);
  }
  assert.ok(await reachedNext(await staging.visit("/")));
});
