// The two requests the backup on the Mac mini makes to Site Admin: the list of
// everything in the media bucket, and the report the release agent sends along
// when it asks for work.

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { issueSiteAdminAppToken } from "../../lib/server/site-admin-app-token.ts";
import { registerNextModuleHooks } from "../helpers/next-module-hooks.mjs";
import { registerServerModuleHooks } from "../helpers/server-module-hooks.mjs";

registerNextModuleHooks();
registerServerModuleHooks();
registerHooks({
  resolve: (specifier, context, nextResolve) =>
    nextResolve(/^next\/(server|cache|headers)$/.test(specifier) ? `${specifier}.js` : specifier, context),
});

const ADMIN = "owner@example.test";
Object.assign(process.env, {
  SITE_ADMIN_APP_TOKEN_SECRET: "secret-for-tests",
  SITE_ADMIN_EMAILS: ADMIN,
  SITE_ADMIN_RELEASE_AGENT_TOKEN: "agent-token-for-tests",
});
const adminToken = issueSiteAdminAppToken(ADMIN, { environment: "staging" }).token;

const { NextRequest } = await import("next/server");
const assets = await import("../../app/api/site-admin/assets/route.ts");
const claims = await import("../../app/api/site-admin/release-jobs/claim/route.ts");
const { getBackupHealth } = await import("../../lib/server/release-jobs-service.ts");

const request = (path, token, body) =>
  new NextRequest(`https://staging.jinkunchen.com/api/site-admin/${path}`, {
    body: body && JSON.stringify(body),
    headers: { authorization: `Bearer ${token}` },
    method: body ? "POST" : "GET",
  });

function useBindings(t, env) {
  const context = Symbol.for("__cloudflare-context__");
  globalThis[context] = { env };
  t.after(() => delete globalThis[context]);
}

function useDatabase(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const prepare = (sql, values = []) => ({
    all: async () => {
      const statement = db.prepare(sql);
      if (statement.columns().length > 0) return { results: statement.all(...values), success: true };
      return { meta: { changes: Number(statement.run(...values).changes) }, results: [], success: true };
    },
    bind: (...bound) => prepare(sql, bound),
  });
  const batch = (statements) => Promise.all(statements.map((statement) => statement.all()));
  useBindings(t, { SITE_ADMIN_DB: { batch, prepare } });
  return db;
}

/** A bucket that returns one object per page, as R2 may do at any time. */
function pagedBucket(objects, { losesCursor = false } = {}) {
  const unused = async () => {
    throw new Error("Listing must not touch the objects");
  };
  return {
    delete: unused,
    head: unused,
    list: async ({ cursor = "0", include, prefix = "" }) => {
      const index = Number(cursor);
      const matching = objects.filter(({ key }) => key.startsWith(prefix));
      const truncated = index + 1 < matching.length;
      const { customMetadata, httpMetadata, ...object } = matching[index];
      return {
        cursor: truncated && !losesCursor ? String(index + 1) : undefined,
        objects: [{
          ...object,
          ...(include?.includes("customMetadata") && { customMetadata }),
          ...(include?.includes("httpMetadata") && { httpMetadata }),
        }],
        truncated,
      };
    },
    put: unused,
  };
}

const OBJECTS = ["blog/chart.png", "exports/table.csv", "uploads/photo.jpg"].map((key, index) => ({
  customMetadata: { filename: key },
  etag: String(index).repeat(32),
  httpMetadata: { cacheControl: "public", contentType: "image/png" },
  key,
  size: index + 1,
}));

test("the media list for backups covers the whole bucket and needs a sign-in", async (t) => {
  useBindings(t, { SITE_ASSETS: pagedBucket(OBJECTS) });
  assert.equal((await assets.GET(request("assets?scope=bucket", "wrong"))).status, 401);
  const response = await assets.GET(request("assets?scope=bucket", adminToken));
  assert.equal(response.status, 200);
  const { data } = await response.json();
  assert.deepEqual(
    data.files,
    OBJECTS.map(({ customMetadata, ...object }) => ({ ...object, metadata: customMetadata })),
  );
});

test("the media list for backups fails rather than leave something out", async (t) => {
  useBindings(t, { SITE_ASSETS: pagedBucket(OBJECTS, { losesCursor: true }) });
  assert.equal((await assets.GET(request("assets?scope=bucket", adminToken))).status, 500);
  useBindings(t, {});
  assert.equal((await assets.GET(request("assets?scope=bucket", adminToken))).status, 500);
});

const report = {
  backups: 2,
  damaged: 0,
  failedStage: null,
  lastAttemptAt: "2026-12-20T08:30:00.000Z",
  lastBackup: { at: "2026-12-20T08:30:00.000Z", bytes: 47_000_000, files: 171, seconds: 12 },
};
const now = Date.parse("2026-12-21T08:30:00.000Z");

async function claim(backup) {
  const body = { agentId: "mac-mini", capabilities: ["status"], backup };
  const response = await claims.POST(request("release-jobs/claim", "agent-token-for-tests", body));
  assert.equal(response.status, 200);
  return (await response.json()).data;
}

test("the agent's report reaches Site Admin and is written only when it changes", async (t) => {
  const db = useDatabase(t);
  assert.equal((await getBackupHealth({ now })).data.state, "not-set-up");

  assert.deepEqual(await claim(report), { job: null });
  assert.equal((await getBackupHealth({ now })).data.state, "ok");
  assert.equal((await getBackupHealth({ now: now + 8 * 24 * 60 * 60 * 1000 })).data.state, "overdue");

  db.exec("UPDATE release_backup_report SET updated_at = 1");
  await claim(report);
  assert.equal(db.prepare("SELECT updated_at FROM release_backup_report").get().updated_at, 1);
  await claim({ ...report, failedStage: "media" });
  assert.equal((await getBackupHealth({ now })).data.state, "failed");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM release_backup_report").get().n, 1);
});

test("a report that cannot be stored does not keep the agent from its jobs", async (t) => {
  const db = useDatabase(t);
  await claim("not a report");
  assert.equal((await getBackupHealth({ now })).data.state, "not-set-up");
  db.exec("CREATE TABLE release_backup_report (unexpected TEXT)");
  assert.deepEqual(await claim(report), { job: null });
});
