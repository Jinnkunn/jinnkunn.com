// Publish → Diagnostics names the code that is running. The Worker does not know
// which commit it was built from; the record of its publication does.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { PUBLICATION_BASELINE_PATH } from "../../lib/shared/publication-snapshot.mjs";
import { importServerModule } from "../helpers/server-module-hooks.mjs";

const { readSiteAdminLivePublication } = await importServerModule("lib/server/site-admin-live-publication.ts");

const CONTEXT = Symbol.for("__cloudflare-context__");
const CODE = "c0ffee".padEnd(40, "0");
const SNAPSHOT = "a".repeat(64);

/** A Worker whose publication holds these records. */
function site(t, records, worker = "worker-1") {
  const db = new DatabaseSync(":memory:");
  for (const file of ["004_static_shell_overlays.sql", "010_static_shell_overlay_active.sql"]) {
    db.exec(readFileSync(new URL(`../../migrations/${file}`, import.meta.url), "utf8"));
  }
  const insert = db.prepare(`INSERT INTO static_shell_overlay_versions
    (snapshot_id, asset_path, body, content_type, content_sha, updated_at) VALUES ('live', ?, ?, 'application/json', '', 1)`);
  for (const [assetPath, body] of Object.entries(records)) insert.run(assetPath, JSON.stringify(body));
  db.prepare("INSERT INTO static_shell_overlay_active VALUES ('worker-1', 'live', NULL, 1)").run();
  const statement = (sql, values = []) => ({
    bind: (...next) => statement(sql, next),
    all: async () => ({ results: db.prepare(sql).all(...values) }),
  });
  const previous = globalThis[CONTEXT];
  globalThis[CONTEXT] = {
    env: { STATIC_SHELL_OVERLAY: "1", SITE_WORKER_VERSION: { id: worker }, SITE_ADMIN_DB: { prepare: (sql) => statement(sql) } },
  };
  t.after(() => {
    db.close();
    if (previous === undefined) delete globalThis[CONTEXT];
    else globalThis[CONTEXT] = previous;
  });
}

const STATUS = "/__static/content-overlay-status.json";
const published = { [PUBLICATION_BASELINE_PATH]: { version: 1, sha: SNAPSHOT, sources: {} } };

test("live publication: names the commit and branch its release recorded", async (t) => {
  site(t, { ...published, [STATUS]: { ok: true, workerCodeSha: CODE, sourceBranch: "main", publicationSnapshotSha: SNAPSHOT } });
  assert.deepEqual(await readSiteAdminLivePublication(), {
    workerVersionId: "worker-1", snapshotSha: SNAPSHOT, verifiedAt: null, codeSha: CODE, branch: "main",
  });
});

test("live publication: leaves out what the record does not say, or says in another form", async (t) => {
  await t.test("no branch", async (t) => {
    site(t, { ...published, [STATUS]: { workerCodeSha: CODE } });
    assert.deepEqual(await readSiteAdminLivePublication(), { workerVersionId: "worker-1", snapshotSha: SNAPSHOT, verifiedAt: null, codeSha: CODE });
  });
  await t.test("not a commit, and an empty branch", async (t) => {
    site(t, { ...published, [STATUS]: { workerCodeSha: "<script>", sourceBranch: "  " } });
    assert.deepEqual(await readSiteAdminLivePublication(), { workerVersionId: "worker-1", snapshotSha: SNAPSHOT, verifiedAt: null });
  });
  await t.test("no status record", async (t) => {
    site(t, published);
    assert.deepEqual(await readSiteAdminLivePublication(), { workerVersionId: "worker-1", snapshotSha: SNAPSHOT, verifiedAt: null });
  });
});

test("live publication: the code is known even when the published content is not", async (t) => {
  site(t, { [STATUS]: { workerCodeSha: CODE, sourceBranch: "main" } });
  assert.deepEqual(await readSiteAdminLivePublication(), {
    workerVersionId: "worker-1", snapshotSha: null, verifiedAt: null, codeSha: CODE, branch: "main",
  });
});

test("live publication: a Worker with no publication of its own reports nothing about the code", async (t) => {
  site(t, { ...published, [STATUS]: { workerCodeSha: CODE, sourceBranch: "main" } }, "worker-2");
  assert.deepEqual(await readSiteAdminLivePublication(), { workerVersionId: "worker-2", snapshotSha: null, verifiedAt: null });
});
