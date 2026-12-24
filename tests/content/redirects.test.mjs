// The saved table of renames. tests/site-admin/renaming.test.mjs shows how a
// rename fills it, and tests/public-web/renamed-pages.test.mjs where it leads.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";

import { createLocalContentStore } from "../../lib/server/content-store.ts";
import { deleteRedirectFromStore, normalizeRedirectsTable } from "../../lib/redirects.ts";

test("normalizeRedirectsTable strips non-string entries from arbitrary input", () => {
  const result = normalizeRedirectsTable({
    pages: { good: "ok", bad: 123, missing: null },
    posts: "not-an-object",
    other: { ignored: "value" },
  });
  assert.deepEqual(result.pages, { good: "ok" });
  assert.deepEqual(result.posts, {});
});

test("normalizeRedirectsTable returns empty table for non-object input", () => {
  assert.deepEqual(normalizeRedirectsTable(null), { pages: {}, posts: {} });
  assert.deepEqual(normalizeRedirectsTable("string"), { pages: {}, posts: {} });
  assert.deepEqual(normalizeRedirectsTable(42), { pages: {}, posts: {} });
});

test("deleteRedirectFromStore removes redirects.json when the last redirect is deleted", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "redirects-test-"));
  try {
    const store = createLocalContentStore({ rootDir: tmp });
    await store.writeFile(
      "redirects.json",
      JSON.stringify({ pages: {}, posts: { old: "new" } }, null, 2) + "\n",
      { ifMatch: null },
    );

    await deleteRedirectFromStore(store, "posts", "old");

    assert.equal(await store.readFile("redirects.json"), null);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("deleteRedirectFromStore keeps redirects.json when other redirects remain", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "redirects-test-"));
  try {
    const store = createLocalContentStore({ rootDir: tmp });
    await store.writeFile(
      "redirects.json",
      JSON.stringify(
        {
          pages: { "old-page": "new-page" },
          posts: { old: "new" },
        },
        null,
        2,
      ) + "\n",
      { ifMatch: null },
    );

    await deleteRedirectFromStore(store, "posts", "old");

    const after = await store.readFile("redirects.json");
    assert.ok(after);
    assert.deepEqual(JSON.parse(after.content), {
      pages: { "old-page": "new-page" },
      posts: {},
    });
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
