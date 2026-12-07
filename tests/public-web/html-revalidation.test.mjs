import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { httpDate, isNotModified } from "../../cloudflare/worker-entry-guards.mjs";

const ETAG = `"${"c".repeat(64)}"`;
const ACTIVATED_AT = 1_765_000_000_123;

function get(headers = {}, method = "GET") {
  return new Request("https://jinkunchen.com/blog", { method, headers });
}

test("html revalidation: If-None-Match matches strong, weak, listed and * tags", () => {
  assert.equal(isNotModified(get({ "if-none-match": ETAG }), { etag: ETAG }), true);
  assert.equal(isNotModified(get({ "if-none-match": `W/${ETAG}` }), { etag: ETAG }), true);
  assert.equal(isNotModified(get({ "if-none-match": `"other", ${ETAG}` }), { etag: ETAG }), true);
  assert.equal(isNotModified(get({ "if-none-match": "*" }), { etag: ETAG }), true);
  assert.equal(isNotModified(get({ "if-none-match": '"other"' }), { etag: ETAG }), false);
  assert.equal(isNotModified(get({ "if-none-match": '""' }), { etag: '""' }), false);
});

test("html revalidation: If-None-Match wins over a matching If-Modified-Since", () => {
  const request = get({ "if-none-match": '"other"', "if-modified-since": httpDate(ACTIVATED_AT) });
  assert.equal(isNotModified(request, { etag: ETAG, lastModifiedMs: ACTIVATED_AT }), false);
});

test("html revalidation: If-Modified-Since must equal the activation second", () => {
  const lm = httpDate(ACTIVATED_AT);
  assert.equal(lm, new Date(1_765_000_000_000).toUTCString());
  assert.equal(isNotModified(get({ "if-modified-since": lm }), { lastModifiedMs: ACTIVATED_AT }), true);
  // A newer copy (e.g. before a Worker rollback) must not validate an older activation.
  const newer = httpDate(ACTIVATED_AT + 60_000);
  assert.equal(isNotModified(get({ "if-modified-since": newer }), { lastModifiedMs: ACTIVATED_AT }), false);
  const older = httpDate(ACTIVATED_AT - 60_000);
  assert.equal(isNotModified(get({ "if-modified-since": older }), { lastModifiedMs: ACTIVATED_AT }), false);
  assert.equal(isNotModified(get({ "if-modified-since": "garbage" }), { lastModifiedMs: ACTIVATED_AT }), false);
  assert.equal(isNotModified(get({ "if-modified-since": lm }), { lastModifiedMs: null }), false);
});

test("html revalidation: only GET and HEAD are conditional", () => {
  assert.equal(isNotModified(get({ "if-none-match": ETAG }, "HEAD"), { etag: ETAG }), true);
  assert.equal(isNotModified(get({ "if-none-match": ETAG }, "POST"), { etag: ETAG }), false);
  assert.equal(isNotModified(get(), { etag: ETAG, lastModifiedMs: ACTIVATED_AT }), false);
});

test("html revalidation: httpDate rejects missing timestamps", () => {
  assert.equal(httpDate(null), null);
  assert.equal(httpDate(0), null);
  assert.equal(httpDate("x"), null);
});

test("html revalidation: versioned shell carries both validators, protected routes none", () => {
  const src = fs.readFileSync(new URL("../../cloudflare/worker-entry.mjs", import.meta.url), "utf8");
  assert.match(src, /a\.updated_at AS activated_at/);
  const fn = src.slice(src.indexOf("function overlayShellResponse"), src.indexOf("function requireDocumentNavigation"));
  assert.match(fn, /if \(!protectedRoute\) \{[\s\S]*"last-modified"[\s\S]*isNotModified\(request, \{ etag, lastModifiedMs: overlay\.activated_at \}\)[\s\S]*status: 304/);
  // The bundled shell path must treat the asset server's 304 as a hit.
  assert.match(src, /if \(res\?\.status === 304\) \{/);
});
