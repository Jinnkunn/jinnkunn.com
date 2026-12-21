import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import test from "node:test";
import { createClient } from "@libsql/client";
import { issueSiteAdminAppToken } from "../../lib/server/site-admin-app-token.ts";
import { calendarSyncReport } from "../../lib/shared/calendar-sync-status.ts";
import { registerServerModuleHooks } from "../helpers/server-module-hooks.mjs";

registerServerModuleHooks();
registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(
      specifier === "next/server" || specifier === "next/cache" ? specifier + ".js" : specifier,
      context,
    );
  },
  // Next bundles JSON without the import attribute that Node asks for.
  load(url, context, nextLoad) {
    return nextLoad(url, url.endsWith(".json") ? { ...context, importAttributes: { type: "json" } } : context);
  },
});

const CALENDAR_MIGRATIONS = [
  "007_calendar_observations.sql",
  "011_calendar_observation_revision.sql",
  "012_calendar_projection_exclusions.sql",
];

test("calendar observations route uses a calendar-specific body limit", async () => {
  const source = await readFile(
    new URL("../../app/api/site-admin/calendar-observations/route.ts", import.meta.url),
    "utf8",
  );
  assert.match(source, /CALENDAR_OBSERVATION_SYNC_MAX_BYTES = 4 \* 1024 \* 1024/);
  assert.match(source, /maxBytes: CALENDAR_OBSERVATION_SYNC_MAX_BYTES/);
});

test("calendar observations route exposes authenticated collector-scoped cleanup", async () => {
  const source = await readFile(
    new URL("../../app/api/site-admin/calendar-observations/route.ts", import.meta.url),
    "utf8",
  );
  assert.match(source, /export async function DELETE\(req: NextRequest\)/);
  assert.match(source, /withSiteAdminContext\([\s\S]*parseCalendarCollectorCleanupCommand/);
  assert.match(source, /cleanupCalendarCollectorObservations\(parsed\.value, databases\.staging\)/);
  assert.match(source, /CALENDAR_OBSERVATION_CLEANUP_MAX_BYTES = 4 \* 1024/);
  assert.match(source, /calendar\.observations\.cleanup/);
  assert.match(source, /publishLiveAfterObservationMutation\([\s\S]*"cleanup"/);
});

test("calendar observations route mirrors successful syncs to Live", async () => {
  const source = await readFile(
    new URL("../../app/api/site-admin/calendar-observations/route.ts", import.meta.url),
    "utf8",
  );
  assert.match(source, /publishCalendarObservationsToLive/);
  assert.match(source, /publishLiveAfterObservationMutation\([\s\S]*"sync"/);
  assert.match(source, /LIVE_DB_WRITE_FAILED/);
  assert.match(source, /livePublish:/);
});

test("calendar observation mutations do not report success without Live", async () => {
  const source = await readFile(
    new URL("../../app/api/site-admin/calendar-observations/route.ts", import.meta.url),
    "utf8",
  );
  for (const method of ["POST", "DELETE"]) {
    const handler = source.split(`export async function ${method}`)[1].split("export async function")[0];
    assert.match(handler, /if \(!databases\) return calendarWriteUnavailable\(\);\s*const result = await/);
    assert.match(handler, /if \(!livePublish\.ok \|\| livePublish\.skipped\)\s*{\s*return calendarPublishPending/);
  }
  assert.match(source, /status: 503,\s*code: "LIVE_DB_NOT_CONFIGURED"/);
  assert.match(source, /status: 502,\s*code: "LIVE_DB_WRITE_FAILED",\s*extras: { stagingSaved: true/);
});

async function isolatedCalendarRoutes(t, migrations = CALENDAR_MIGRATIONS) {
  const { NextRequest } = await import("next/server");
  const observations = await import("../../app/api/site-admin/calendar-observations/route.ts");
  const publish = await import("../../app/api/site-admin/calendar-observations/publish-live/route.ts");
  const keys = {
    SITE_ADMIN_AUTH_MODE: "legacy",
    SITE_ADMIN_EMAILS: "calendar-fixture@example.test",
    SITE_ADMIN_APP_TOKEN_SECRET: "local-fixture-secret-only",
    CLOUDFLARE_API_TOKEN: "isolated-fixture",
    CLOUDFLARE_ACCOUNT_ID: "isolated-fixture",
    SITE_ADMIN_AUDIT_D1_DATABASE_ID: "isolated-fixture",
  };
  for (const [key, value] of Object.entries(keys)) {
    const original = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
  }
  // The audit sink is stubbed; no test request may reach a remote database.
  t.mock.method(globalThis, "fetch", async () => Response.json({ success: true }));

  const asD1 = (result) => ({
    results: result.rows, meta: { changes: result.rowsAffected }, success: true,
  });
  async function isolatedBinding() {
    const client = createClient({ url: ":memory:" });
    t.after(() => client.close());
    for (const name of migrations) {
      await client.executeMultiple(await readFile(new URL("../../migrations/" + name, import.meta.url), "utf8"));
    }
    const prepare = (sql, args = []) => ({
      sql,
      args,
      bind: (...values) => prepare(sql, values),
      all: async () => asD1(await client.execute({ sql, args })),
    });
    return {
      client,
      binding: { prepare, batch: async (statements) => (await client.batch(statements)).map(asD1) },
    };
  }
  const staging = await isolatedBinding();
  const live = await isolatedBinding();
  const context = Symbol.for("__cloudflare-context__");
  const previousContext = globalThis[context];
  globalThis[context] = {
    env: { SITE_ADMIN_DB: staging.binding, SITE_ADMIN_DB_LIVE: live.binding },
  };
  t.after(() => {
    if (previousContext === undefined) delete globalThis[context];
    else globalThis[context] = previousContext;
  });
  const login = issueSiteAdminAppToken(keys.SITE_ADMIN_EMAILS, { environment: "staging" });
  const request = (suffix, method = "GET", authorized = true, body = undefined) => new NextRequest(
    "https://staging.example.test/api/site-admin/calendar-observations" + suffix,
    {
      method,
      headers: authorized ? { authorization: "Bearer " + login.token } : {},
      ...(body && { body: JSON.stringify(body) }),
    },
  );
  return { observations, publish, staging, live, login, request };
}

test("calendar receipts and revision-pinned retries require authentication and do not upload observations", async (t) => {
  const { observations, publish, staging, request } = await isolatedCalendarRoutes(t);
  const collector = "electron-macos:fixture";
  const read = (authorized = true) => observations.GET(
    request("?view=publication&collectorId=" + collector, "GET", authorized),
  );
  const retry = (revision, authorized = true) => publish.POST(
    request("/publish-live?revision=" + revision, "POST", authorized),
  );
  assert.equal((await read(false)).status, 401);
  assert.equal((await retry(8, false)).status, 401);
  assert.equal((await observations.GET(request("?view=publication&collectorId=%3C"))).status, 400);
  assert.equal((await retry("1e2")).status, 400);

  const synced = "2026-11-18T18:45:04.000Z";
  await staging.client.batch([
    { sql: "UPDATE calendar_observation_revision SET revision = 8, updated_at = ? WHERE id = 1", args: [synced] },
    {
      sql: `INSERT INTO calendar_sync_state (id, collector_id, source_id, sync_mode,
              range_starts_at, range_ends_at, event_count, synced_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [collector + ":fixture", collector, "fixture", "replace_range", synced, synced, 0, synced, 8],
    },
  ]);
  const pending = await read();
  assert.equal(pending.headers.get("cache-control"), "no-store");
  assert.deepEqual(await pending.json(), { ok: true, data: { publication: {
    staging: { revision: 8, updatedAt: synced, collectorSyncedAt: synced },
    live: { revision: 0, updatedAt: null, collectorSyncedAt: null },
  } } });
  const stale = await retry(7);
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).code, "CALENDAR_REVISION_CHANGED");
  assert.equal((await (await read()).json()).data.publication.live.revision, 0);

  assert.equal((await retry(8)).status, 200);
  const { data: { publication } } = await (await read()).json();
  assert.equal(publication.staging.collectorSyncedAt, synced);
  assert.equal(publication.live.collectorSyncedAt, synced);
  assert.equal(publication.live.revision, 8);
  assert.ok(publication.live.updatedAt);
});

test("a calendar sync records when its app sign-in ends, and never depends on that", async (t) => {
  const collectorId = "electron-macos:fixture";
  const range = { startsAt: "2026-11-18T00:00:00.000Z", endsAt: "2026-11-20T00:00:00.000Z" };
  const payload = {
    collector: { id: collectorId, kind: "tauri-macos" },
    sources: [{ id: "docs", provider: "apple", title: "Fixture" }],
    range,
    syncMode: "snapshot",
    observedAt: "2026-11-18T18:45:04.000Z",
    observations: [{
      sourceId: "docs", sourceEventId: "event", title: "Private fixture",
      startsAt: "2026-11-18T20:00:00Z", endsAt: "2026-11-18T21:00:00Z",
    }],
  };
  const sync = async (migrations) => {
    const routes = await isolatedCalendarRoutes(t, migrations);
    const response = await routes.observations.POST(routes.request("", "POST", true, payload));
    const body = await response.json();
    assert.equal(response.status, 200, body.error);
    assert.equal(body.data.livePublish.status, "published");
    assert.equal(JSON.stringify(body).includes(routes.login.expiresAt), false);
    return routes;
  };

  const { staging, live, login } = await sync([...CALENDAR_MIGRATIONS, "013_calendar_collector_logins.sql"]);
  for (const { client } of [staging, live]) {
    const { rows } = await client.execute("SELECT collector_id, login_expires_at FROM calendar_collector_logins");
    assert.deepEqual(rows.map((row) => ({ ...row })), [
      { collector_id: collectorId, login_expires_at: login.expiresAt },
    ]);
  }

  t.mock.method(console, "warn", () => {});
  await sync(CALENDAR_MIGRATIONS);
  assert.match(console.warn.mock.calls[0].arguments[0], /sign-in expiry was not recorded/);
});

test("the production admin summary reports the sync that staging mirrored to Live", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { GET } = await import("../../app/api/site-admin/mobile/summary/route.ts");
  const { NextRequest } = await import("next/server");
  const collectorId = "electron-macos:fixture-device";
  const synced = "2026-12-18T18:29:00.000Z";
  const { live, login } = await isolatedCalendarRoutes(t, [...CALENDAR_MIGRATIONS, "013_calendar_collector_logins.sql"]);
  const readCalendar = async (binding) => {
    globalThis[Symbol.for("__cloudflare-context__")] = { env: { SITE_ADMIN_DB: binding } };
    const response = await GET(new NextRequest("https://staging.example.test/api/site-admin/mobile/summary", {
      headers: { authorization: "Bearer " + login.token },
    }));
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.equal(text.includes("fixture-device"), false, "The device identifier stays on the server.");
    return JSON.parse(text).data.summary.calendar;
  };

  const none = await readCalendar(live.binding);
  assert.deepEqual(none.sync, { source: "", lastSyncedAt: "", loginExpiresAt: null });

  await live.client.batch([
    {
      sql: `INSERT INTO calendar_sync_state (id, collector_id, source_id, sync_mode,
              range_starts_at, range_ends_at, event_count, synced_at, updated_at)
            VALUES ('fixture', ?, 'docs', 'snapshot', ?, ?, 0, ?, 1)`,
      args: [collectorId, synced, synced, synced],
    },
    {
      sql: "INSERT INTO calendar_collector_logins (collector_id, login_expires_at, updated_at) VALUES (?, ?, ?)",
      args: [collectorId, synced, synced],
    },
  ]);
  const { sync } = await readCalendar(live.binding);
  assert.deepEqual(sync, { source: "Jinnkunn Docs", lastSyncedAt: synced, loginExpiresAt: synced });
  assert.equal(calendarSyncReport(sync, Date.parse("2026-12-21T12:00:00.000Z"), String).needsAttention, true);

  const unreadable = await readCalendar(undefined);
  assert.equal("sync" in unreadable, false, "A failed read is not reported as a sync that never happened.");
});
