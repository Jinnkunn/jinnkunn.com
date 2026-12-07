import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { isNotModified } from "../../cloudflare/worker-entry-guards.mjs";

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
  assert.equal(isNotModified(get({ "if-none-match": '"other,*,tag"' }), { etag: ETAG }), false);
  assert.equal(isNotModified(get({ "if-none-match": '"other"' }), { etag: ETAG }), false);
  assert.equal(isNotModified(get({ "if-none-match": '""' }), { etag: '""' }), false);
});

test("html revalidation: requests with an activation date still require a matching ETag", () => {
  const dateHeader = { "if-modified-since": new Date(ACTIVATED_AT).toUTCString() };
  assert.equal(isNotModified(get(dateHeader), { etag: ETAG }), false);
  assert.equal(isNotModified(get({ ...dateHeader, "if-none-match": '"other"' }), { etag: ETAG }), false);
  assert.equal(isNotModified(get({ ...dateHeader, "if-none-match": ETAG }), { etag: ETAG }), true);
});

test("html revalidation: only GET and HEAD are conditional", () => {
  assert.equal(isNotModified(get({ "if-none-match": ETAG }, "HEAD"), { etag: ETAG }), true);
  assert.equal(isNotModified(get({ "if-none-match": ETAG }, "POST"), { etag: ETAG }), false);
  assert.equal(isNotModified(get(), { etag: ETAG }), false);
});

test("html revalidation: the bundled shell passes through an asset 304", () => {
  const src = fs.readFileSync(new URL("../../cloudflare/worker-entry.mjs", import.meta.url), "utf8");
  assert.match(src, /if \(res\?\.status === 304\) \{/);
});
