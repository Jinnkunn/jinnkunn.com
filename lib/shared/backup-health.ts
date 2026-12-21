import { isObject } from "./object-utils.ts";

/**
 * What the weekly backup of production left on the machine that makes it. The
 * release agent there sends this along when it asks for work.
 */
export type BackupReport = {
  backups: number;
  /** Folders whose manifest cannot be trusted. They stay until somebody looks. */
  damaged: number;
  /** The step the last run stopped at, or null if it finished. */
  failedStage: string | null;
  lastAttemptAt: string | null;
  lastBackup: { at: string; bytes: number; files: number; seconds: number } | null;
};

export type BackupHealth = {
  message: string;
  state: "not-set-up" | "ok" | "failed" | "overdue";
};

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_AGE_DAYS = 8;

const count = (value: unknown) => (typeof value === "number" && value >= 0 ? value : 0);
const time = (value: unknown) => (typeof value === "string" && Date.parse(value) ? value : null);

export function parseBackupReport(value: unknown): BackupReport | null {
  if (!isObject(value)) return null;
  const last = isObject(value.lastBackup) ? value.lastBackup : {};
  const at = time(last.at);
  return {
    backups: count(value.backups),
    damaged: count(value.damaged),
    failedStage: typeof value.failedStage === "string" ? value.failedStage.slice(0, 40) : null,
    lastAttemptAt: time(value.lastAttemptAt),
    lastBackup: at
      ? { at, bytes: count(last.bytes), files: count(last.files), seconds: count(last.seconds) }
      : null,
  };
}

/**
 * Judges a report when it is read, not when it was sent. A machine that has gone
 * silent then shows up too, because its last backup keeps getting older.
 */
export function backupHealth(report: BackupReport | null, now = Date.now()): BackupHealth {
  if (!report) return { message: "No backup of production has been reported yet.", state: "not-set-up" };
  const { damaged, failedStage, lastBackup } = report;
  const days = lastBackup ? (now - Date.parse(lastBackup.at)) / DAY_MS : Infinity;
  const age = days < 1 ? "less than a day" : days < 2 ? "1 day" : `${Math.floor(days)} days`;
  const newest = lastBackup
    ? `The newest backup of production is ${age} old.`
    : "There is no finished backup of production.";
  if (failedStage) return { message: `The last backup failed (${failedStage}). ${newest}`, state: "failed" };
  if (!lastBackup || days > MAX_AGE_DAYS) return { message: newest, state: "overdue" };
  const contents = `It holds ${lastBackup.files} files, ${(lastBackup.bytes / 1e6).toFixed(1)} MB.`;
  const attention = damaged ? ` ${damaged} damaged backup${damaged === 1 ? "" : "s"} to look at.` : "";
  return { message: `${newest} ${contents}${attention}`, state: "ok" };
}
