import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { importServerModule } from "../helpers/server-module-hooks.mjs";

const { AUDIT_RETENTION_DAYS, isWorkersRuntimeLike, writeSiteAdminAuditLog } =
  await importServerModule("lib/server/site-admin-audit-log.ts");

const CONTEXT = Symbol.for("__cloudflare-context__");
const DAY_MS = 24 * 60 * 60 * 1000;
const read = (file) => fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");

/** The part of D1's interface that the audit log uses. */
function d1(db) {
  const statement = (sql, values = []) => ({
    bind: (...next) => statement(sql, next),
    all: async () => ({ results: db.prepare(sql).all(...values).map((row) => ({ ...row })) }),
  });
  return { prepare: (sql) => statement(sql) };
}

function database(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  return db;
}

/** Runs `fn` as a request to a Worker that has this site database, or none. */
async function withSiteDatabase(binding, fn) {
  const had = Object.hasOwn(globalThis, CONTEXT);
  const previous = globalThis[CONTEXT];
  globalThis[CONTEXT] = { ctx: { waitUntil() {} }, env: binding ? { SITE_ADMIN_DB: binding } : {} };
  try {
    return await fn();
  } finally {
    if (had) globalThis[CONTEXT] = previous;
    else delete globalThis[CONTEXT];
  }
}

async function asWorkersRuntime(fn) {
  // The detector looks for workerd-only globals; fake one rather than
  // requiring workerd in the test process. It stays until the write is over,
  // because a failed write asks where it runs only after waiting for the database.
  const had = Object.prototype.hasOwnProperty.call(globalThis, "WebSocketPair");
  const previous = globalThis.WebSocketPair;
  globalThis.WebSocketPair = function WebSocketPair() {};
  try {
    return await fn();
  } finally {
    if (had) globalThis.WebSocketPair = previous;
    else delete globalThis.WebSocketPair;
  }
}

const sampleEvent = {
  action: "app-auth.token.issue",
  result: "success",
  actor: "tester",
  endpoint: "/api/site-admin/app-auth/authorize",
  method: "GET",
  status: 302,
};

test("isWorkersRuntimeLike: detects workerd by user agent or platform globals", () => {
  assert.equal(isWorkersRuntimeLike({ navigator: { userAgent: "Cloudflare-Workers" } }), true);
  assert.equal(isWorkersRuntimeLike({ WebSocketPair: function () {} }), true);
  assert.equal(isWorkersRuntimeLike({ caches: { default: {} } }), true);
  assert.equal(isWorkersRuntimeLike({ navigator: { userAgent: "Node.js" } }), false);
  assert.equal(isWorkersRuntimeLike({}), false);
});

test("audit log: a Worker stores the event in its site database and makes the table itself", async (t) => {
  const db = database(t);
  const result = await withSiteDatabase(d1(db), () =>
    writeSiteAdminAuditLog({ ...sampleEvent, code: "OK", message: " two\n lines ", metadata: { slug: "hello" } }));
  assert.deepEqual(result, { ok: true, sink: "d1" });
  const [row, ...others] = db.prepare("SELECT * FROM site_admin_audit_logs").all();
  assert.equal(others.length, 0);
  assert.ok(Math.abs(Date.parse(row.at) - Date.now()) < 60_000);
  assert.deepEqual({ ...row, at: "", id: 0 }, {
    id: 0, at: "", actor: "tester", action: "app-auth.token.issue", result: "success",
    endpoint: "/api/site-admin/app-auth/authorize", method: "GET", status: 302, code: "OK",
    message: "two lines", metadata_json: JSON.stringify({ slug: "hello" }),
  });

  await withSiteDatabase(d1(db), () => writeSiteAdminAuditLog(sampleEvent));
  assert.equal(db.prepare("SELECT COUNT(*) AS rows FROM site_admin_audit_logs").get().rows, 2);
});

test("audit log: the table the Worker makes is the one the migration describes", async (t) => {
  const made = database(t);
  await withSiteDatabase(d1(made), () => writeSiteAdminAuditLog(sampleEvent));
  const migrated = database(t);
  migrated.exec(read("migrations/016_site_admin_audit_logs.sql"));
  const layout = (db) => ({
    columns: db.prepare("SELECT name, type, \"notnull\", pk FROM pragma_table_info('site_admin_audit_logs')").all(),
    indexes: db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'site_admin_audit_logs' AND sql IS NOT NULL").all()
      .map((index) => ({ ...index, sql: index.sql.replace(/\s+/g, " ") })),
  });
  assert.equal(layout(made).columns.length, 11);
  assert.equal(layout(made).indexes.length, 1);
  assert.deepEqual(layout(made), layout(migrated));
});

test("audit log: events older than a year go, and a database is cleaned once a day at most", async (t) => {
  const db = database(t);
  db.exec(read("migrations/016_site_admin_audit_logs.sql"));
  const add = (daysAgo) => db.prepare(`INSERT INTO site_admin_audit_logs (at, actor, action, result, endpoint, method, status)
    VALUES (?, 'tester', 'posts.update', 'success', '/api/site-admin/posts/a', 'PUT', 200)`)
    .run(new Date(Date.now() - daysAgo * DAY_MS).toISOString());
  const ages = () => db.prepare("SELECT at FROM site_admin_audit_logs ORDER BY at").all()
    .map(({ at }) => Math.round((Date.now() - Date.parse(at)) / DAY_MS));
  add(AUDIT_RETENTION_DAYS + 30);
  add(AUDIT_RETENTION_DAYS + 1);
  add(AUDIT_RETENTION_DAYS - 1);

  await withSiteDatabase(d1(db), () => writeSiteAdminAuditLog(sampleEvent));
  assert.deepEqual(ages(), [AUDIT_RETENTION_DAYS - 1, 0]);

  // A Worker that starts later cleans with its first event, then not again that day.
  const later = d1(db);
  add(AUDIT_RETENTION_DAYS + 30);
  await withSiteDatabase(later, () => writeSiteAdminAuditLog(sampleEvent));
  assert.deepEqual(ages(), [AUDIT_RETENTION_DAYS - 1, 0, 0]);
  add(AUDIT_RETENTION_DAYS + 30);
  await withSiteDatabase(later, () => writeSiteAdminAuditLog(sampleEvent));
  assert.deepEqual(ages(), [AUDIT_RETENTION_DAYS + 30, AUDIT_RETENTION_DAYS - 1, 0, 0, 0]);
});

test("audit log: a clean-up that fails does not lose the event", async (t) => {
  const db = database(t);
  const real = d1(db);
  const binding = { prepare: (sql) => (sql.startsWith("DELETE") ? { all: async () => { throw new Error("D1 is busy"); }, bind() { return this; } } : real.prepare(sql)) };
  const result = await withSiteDatabase(binding, () => writeSiteAdminAuditLog(sampleEvent));
  assert.deepEqual(result, { ok: true, sink: "d1" });
  assert.equal(db.prepare("SELECT COUNT(*) AS rows FROM site_admin_audit_logs").get().rows, 1);
});

test("audit log: on workerd a failed database write is surfaced, not silently dropped", async () => {
  const unreadable = { prepare: () => { throw new Error("D1 is unavailable"); } };
  const result = await withSiteDatabase(unreadable, () => asWorkersRuntime(() => writeSiteAdminAuditLog(sampleEvent)));
  assert.deepEqual(result, { ok: false, reason: "d1-write-failed" });
});

test("audit log: on workerd with no site database the event is surfaced, not silently dropped", async () => {
  const result = await withSiteDatabase(null, () => asWorkersRuntime(() => writeSiteAdminAuditLog(sampleEvent)));
  assert.deepEqual(result, { ok: false, reason: "d1-unconfigured" });
});

/** Runs `fn` in an empty folder and gives back the events its local file received. */
async function inScratchFolder(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "audit-sink-"));
  const cwd = process.cwd();
  process.chdir(dir);
  try {
    const result = await fn();
    const file = path.join(dir, "content", "generated", "site-admin-audit.log.jsonl");
    return { result, written: fs.readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line)) };
  } finally {
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("audit log: outside a Worker the event lands in the local file", async () => {
  const { result, written } = await inScratchFolder(() => writeSiteAdminAuditLog(sampleEvent));
  assert.deepEqual(result, { ok: true, sink: "file" });
  assert.equal(written.length, 1);
  assert.equal(written[0].action, "app-auth.token.issue");
  assert.equal(written[0].actor, "tester");
});

test("audit log: outside workerd a failed database write still lands in the local file", async () => {
  const unreadable = { prepare: () => { throw new Error("D1 is unavailable"); } };
  const { result, written } = await inScratchFolder(() => withSiteDatabase(unreadable, () => writeSiteAdminAuditLog(sampleEvent)));
  assert.deepEqual(result, { ok: true, sink: "file" });
  assert.equal(written.length, 1);
});

test("audit log: auth.denied is an accepted action type", async () => {
  const result = await withSiteDatabase(null, () =>
    asWorkersRuntime(() =>
      writeSiteAdminAuditLog({
        ...sampleEvent,
        action: "auth.denied",
        result: "error",
        status: 200,
        code: "CROSS_SITE_TOKEN_REQUEST",
      }),
    ),
  );
  assert.equal(result.ok, false);
});
