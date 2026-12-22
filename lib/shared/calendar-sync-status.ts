// What the last upload from the calendar app says, and what to do about it.
// Site Admin, the alert emails and the public health check share this file. The
// check runs in a checkout without node_modules, so this file must not import
// anything.

export const CALENDAR_SYNC_MAX_AGE_MS = 24 * 60 * 60_000;
const SIGN_IN_REMINDER_MS = 7 * 24 * 60 * 60_000;

const DOCS = "Jinnkunn Docs";
// The Chinese names are the ones that Docs shows on screen.
export const DOCS_SIGN_IN_PLACE = `Settings > Website Calendar (设置 > 网站日历) in ${DOCS} on the Mac`;

const APPS = [
  ["electron-macos:", DOCS],
  ["tauri-macos:", "Workspace"],
  ["ios:", "iPhone app"],
] as const;

export type CalendarSync = {
  /** App that sent the last sync, or empty if nothing has synced yet. */
  source: string;
  lastSyncedAt: string;
  /** When that app's website sign-in ends, once the server has seen it. */
  loginExpiresAt: string | null;
};

export type CalendarSyncState = "none" | "late" | "sign-in-ended" | "sign-in-soon" | "ok";

export type CalendarSyncReport = {
  title: string;
  detail: string;
  needsAttention: boolean;
};

/** Name of the app behind a collector id, never the device part after the colon. */
export function calendarSyncSource(collectorId: string): string {
  return APPS.find(([prefix]) => collectorId.startsWith(prefix))?.[1] ?? collectorId.split(":")[0];
}

export function calendarSyncState(
  { lastSyncedAt, loginExpiresAt }: Pick<CalendarSync, "lastSyncedAt" | "loginExpiresAt">,
  now: number,
): CalendarSyncState {
  if (!lastSyncedAt) return "none";
  // Written so that an unreadable time also counts as late.
  if (!(now - Date.parse(lastSyncedAt) <= CALENDAR_SYNC_MAX_AGE_MS)) return "late";
  const signInLeft = loginExpiresAt ? Date.parse(loginExpiresAt) - now : Infinity;
  if (signInLeft <= 0) return "sign-in-ended";
  return signInLeft <= SIGN_IN_REMINDER_MS ? "sign-in-soon" : "ok";
}

/** `sync` is undefined when the status could not be read. */
export function calendarSyncReport(
  sync: CalendarSync | undefined,
  now: number,
  formatWhen: (value: string) => string,
): CalendarSyncReport {
  if (!sync) {
    return {
      title: "Status unavailable",
      detail: "The last calendar sync could not be read. Refresh to try again.",
      needsAttention: false,
    };
  }
  const { source, loginExpiresAt } = sync;
  const state = calendarSyncState(sync, now);
  if (state === "none") {
    return {
      title: "No sync yet",
      detail: "No calendar app has sent events to this site.",
      needsAttention: false,
    };
  }

  const place = source === DOCS ? DOCS_SIGN_IN_PLACE : source;
  const signIn = `The ${source} website sign-in`;
  const signInEnd = loginExpiresAt ? formatWhen(loginExpiresAt) : "";

  if (state === "late") {
    const title = "No update for over 24 hours";
    if (loginExpiresAt && Date.parse(loginExpiresAt) > now) {
      return {
        title,
        detail: `${signIn} is still valid, so check that the app is running and its device is awake and online. If that does not help, open ${place} and sign in again.`,
        needsAttention: true,
      };
    }
    return {
      title,
      detail: `${signInEnd ? `${signIn} ended on ${signInEnd}.` : `${signIn} has most likely expired.`} Open ${place} and sign in again.`,
      needsAttention: true,
    };
  }
  if (state === "sign-in-ended") {
    return {
      title: "Sign-in ended",
      detail: `${signIn} ended on ${signInEnd}, so calendar updates have stopped. Open ${place} and sign in again.`,
      needsAttention: true,
    };
  }
  if (state === "sign-in-soon") {
    return {
      title: "Sign-in ends soon",
      detail: `${signIn} ends on ${signInEnd}, and calendar updates stop then. Before that, open ${place} and sign in again.`,
      needsAttention: true,
    };
  }
  return {
    title: "Up to date",
    detail: `The public calendar is receiving updates from ${source}.`,
    needsAttention: false,
  };
}
