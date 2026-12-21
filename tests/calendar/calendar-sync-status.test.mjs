import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { calendarSyncReport, calendarSyncSource } from "../../lib/shared/calendar-sync-status.ts";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-12-21T18:00:00.000Z");
const at = (offset) => new Date(NOW + offset).toISOString();
const report = (sync) => calendarSyncReport(
  sync && { source: "Jinnkunn Docs", loginExpiresAt: null, ...sync },
  NOW,
  (value) => value.slice(0, 10),
);
const SIGN_IN = /[Oo]pen Settings > Website Calendar \(设置 > 网站日历\) in Jinnkunn Docs on the Mac and sign in again\.$/;

test("calendar sync status: a recent sync needs nothing", () => {
  const expected = {
    title: "Up to date",
    detail: "The public calendar is receiving updates from Jinnkunn Docs.",
    needsAttention: false,
  };
  assert.deepEqual(report({ lastSyncedAt: at(-HOUR) }), expected);
  assert.deepEqual(report({ lastSyncedAt: at(-DAY), loginExpiresAt: at(7 * DAY + 1) }), expected);
});

test("calendar sync status: over 24 hours names the cause it can support and the fix", () => {
  const lastSyncedAt = at(-DAY - 1);
  const unknown = report({ lastSyncedAt });
  const expired = report({ lastSyncedAt, loginExpiresAt: at(-DAY) });
  const valid = report({ lastSyncedAt, loginExpiresAt: at(20 * DAY) });
  for (const result of [unknown, expired, valid]) {
    assert.equal(result.title, "No update for over 24 hours");
    assert.equal(result.needsAttention, true);
    assert.match(result.detail, SIGN_IN);
  }
  assert.match(unknown.detail, /has most likely expired\./);
  assert.match(expired.detail, /ended on 2026-12-20\./);
  assert.match(valid.detail, /still valid, so check that the app is running/);
  assert.equal(report({ lastSyncedAt: "not a date" }).needsAttention, true);
});

test("calendar sync status: the sign-in reminder starts seven days early", () => {
  const lastSyncedAt = at(-HOUR);
  const soon = report({ lastSyncedAt, loginExpiresAt: at(7 * DAY) });
  assert.equal(soon.title, "Sign-in ends soon");
  assert.match(soon.detail, /ends on 2026-12-28/);
  assert.match(soon.detail, SIGN_IN);
  const ended = report({ lastSyncedAt, loginExpiresAt: at(0) });
  assert.equal(ended.title, "Sign-in ended");
  assert.match(ended.detail, SIGN_IN);
  assert.equal(soon.needsAttention && ended.needsAttention, true);
});

test("calendar sync status: missing data is not reported as healthy or as a fault", () => {
  assert.equal(report(undefined).title, "Status unavailable");
  assert.equal(report({ source: "", lastSyncedAt: "" }).title, "No sync yet");
  assert.equal(report(undefined).needsAttention || report({ source: "", lastSyncedAt: "" }).needsAttention, false);
});

test("calendar sync status: collectors are shown by app name, not by device identifier", () => {
  assert.equal(calendarSyncSource("electron-macos:device-1"), "Jinnkunn Docs");
  assert.equal(calendarSyncSource("tauri-macos:device-1"), "Workspace");
  assert.equal(calendarSyncSource("ios:device-1"), "iPhone app");
  assert.equal(calendarSyncSource("another-app:device-1"), "another-app");
  assert.equal(calendarSyncSource("manual"), "manual");
  assert.match(report({ source: "Workspace", lastSyncedAt: at(-2 * DAY) }).detail, /Open Workspace and sign in again\.$/);
});

test("calendar sync status: the health check can load the module without node_modules", async () => {
  const source = await readFile(new URL("../../lib/shared/calendar-sync-status.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /^\s*import\b|\bfrom\s+["']/m);
});
