// What the last upload from the calendar app says, and what to do about it.
// Site Admin and the hourly health check share this file. The check runs in a
// checkout without node_modules, so this file must not import anything.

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

export type CalendarSyncReport = {
  title: string;
  detail: string;
  needsAttention: boolean;
};

/** Name of the app behind a collector id, never the device part after the colon. */
export function calendarSyncSource(collectorId: string): string {
  return APPS.find(([prefix]) => collectorId.startsWith(prefix))?.[1] ?? collectorId.split(":")[0];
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
  const { source, lastSyncedAt, loginExpiresAt } = sync;
  if (!lastSyncedAt) {
    return {
      title: "No sync yet",
      detail: "No calendar app has sent events to this site.",
      needsAttention: false,
    };
  }

  const place = source === DOCS ? DOCS_SIGN_IN_PLACE : source;
  const signIn = `The ${source} website sign-in`;
  const signInLeft = loginExpiresAt ? Date.parse(loginExpiresAt) - now : Infinity;
  const signInEnd = loginExpiresAt ? formatWhen(loginExpiresAt) : "";

  // Written so that an unreadable time also counts as late.
  if (!(now - Date.parse(lastSyncedAt) <= CALENDAR_SYNC_MAX_AGE_MS)) {
    const title = "No update for over 24 hours";
    if (signInEnd && signInLeft > 0) {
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
  if (signInLeft <= 0) {
    return {
      title: "Sign-in ended",
      detail: `${signIn} ended on ${signInEnd}, so calendar updates have stopped. Open ${place} and sign in again.`,
      needsAttention: true,
    };
  }
  if (signInLeft <= SIGN_IN_REMINDER_MS) {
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
