import assert from "node:assert/strict";
import test from "node:test";

import { backupHealth, parseBackupReport } from "../../lib/shared/backup-health.ts";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 21, 12);
const report = (daysOld, change) => ({
  backups: 3,
  damaged: 0,
  failedStage: null,
  lastAttemptAt: new Date(NOW - daysOld * DAY).toISOString(),
  lastBackup: { at: new Date(NOW - daysOld * DAY).toISOString(), bytes: 47_340_000, files: 171, seconds: 12 },
  ...change,
});

test("a weekly backup is current for eight days", () => {
  assert.deepEqual(backupHealth(report(0.2), NOW), {
    message: "The newest backup of production is less than a day old. It holds 171 files, 47.3 MB.",
    state: "ok",
  });
  assert.equal(backupHealth(report(7.9), NOW).state, "ok");
  assert.deepEqual(backupHealth(report(8.1), NOW), {
    message: "The newest backup of production is 8 days old.",
    state: "overdue",
  });
});

test("a failed run shows at once, together with what is still there", () => {
  assert.deepEqual(backupHealth(report(1, { failedStage: "media" }), NOW), {
    message: "The last backup failed (media). The newest backup of production is 1 day old.",
    state: "failed",
  });
  assert.deepEqual(backupHealth(report(1, { failedStage: "database", lastBackup: null }), NOW), {
    message: "The last backup failed (database). There is no finished backup of production.",
    state: "failed",
  });
});

test("no backup is only acceptable before the first report", () => {
  assert.equal(backupHealth(null, NOW).state, "not-set-up");
  assert.equal(backupHealth(report(1, { lastBackup: null }), NOW).state, "overdue");
});

test("damaged backups are mentioned while a good one exists", () => {
  assert.match(backupHealth(report(1, { damaged: 1 }), NOW).message, /1 damaged backup to look at\.$/);
});

test("a report keeps only the fields it is meant to have", () => {
  assert.deepEqual(parseBackupReport({ ...report(1), extra: "text", failedStage: "x".repeat(500) }), {
    ...report(1),
    failedStage: "x".repeat(40),
  });
  const empty = { backups: 0, damaged: 0, failedStage: null, lastAttemptAt: null, lastBackup: null };
  assert.deepEqual(parseBackupReport({ backups: "3", damaged: -1, lastAttemptAt: "soon", lastBackup: { at: 5 } }), empty);
  for (const value of [null, undefined, "text", []]) assert.equal(parseBackupReport(value), null);
});
