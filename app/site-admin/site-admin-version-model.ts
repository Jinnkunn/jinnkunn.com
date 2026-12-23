import { describePublicationChange } from "../../lib/shared/publication-review-details.ts";
import type { PublicationReview, PublicationSnapshot } from "../../lib/shared/publication-snapshot.ts";

function versionTimeFormat(date: Date, seconds = false) {
  const thisYear = date.getFullYear() === new Date().getFullYear();
  return new Intl.DateTimeFormat("en", {
    year: thisYear ? undefined : "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: seconds ? "2-digit" : undefined,
  });
}

export function formatVersionTime(value: string | null, seconds = false): string {
  if (!value) return "Unknown time";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return versionTimeFormat(date, seconds).format(date);
}

/** From the first to the last save of an edit: "Nov 26, 9:02 – 9:07 AM". */
export function formatVersionRange(first: string | null, last: string | null): string {
  if (!first || !last || first === last) return formatVersionTime(last);
  const start = new Date(first);
  // A long range wraps on a phone; AM and PM stay with their time.
  return versionTimeFormat(start).formatRange(start, new Date(last)).replace(/\s(?=[AP]M)/g, "\u00a0");
}

export function describeVersionRestore(path: string, current: string, earlier: string): PublicationReview["changes"] {
  if (current === earlier) return [];
  const relative = path.replace(/^content\//, "");
  const snapshot = (source: string): PublicationSnapshot => ({ version: 1, sha: "", sources: { [relative]: source } });
  const change: PublicationReview["changes"][number] = {
    path: relative, oldPath: relative, kind: "restore", title: "Restore impact", before: current, after: earlier,
  };
  change.details = describePublicationChange(change, snapshot(earlier), snapshot(current));
  return [change];
}
