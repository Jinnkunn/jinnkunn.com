// Autosave stores a version each time typing pauses, so one edit can leave
// dozens of them. The version list in Site Admin shows each edit as one row.

type Save = { committedAt: string | null; authorName: string };

/** After a longer pause than this, the next save starts a new edit. */
const LONGEST_PAUSE_MS = 30 * 60 * 1000;

function continuesEdit(earlier: Save, later: Save): boolean {
  if (earlier.authorName !== later.authorName) return false;
  const pause = Date.parse(later.committedAt ?? "") - Date.parse(earlier.committedAt ?? "");
  // Without a valid time on both sides this is NaN, and the comparison fails.
  return pause >= 0 && pause <= LONGEST_PAUSE_MS;
}

/** Splits versions into edits. Both the edits and their saves are newest first. */
export function groupEditingSessions<T extends Save>(versions: readonly T[]): T[][] {
  const sessions: T[][] = [];
  versions.forEach((version, index) => {
    if (index > 0 && continuesEdit(version, versions[index - 1])) sessions[sessions.length - 1].push(version);
    else sessions.push([version]);
  });
  return sessions;
}
