// The order of the courses on the Teaching page: first the terms that are not over, then
// the others by role. No IO and no React here, so each rule can be tested on its own.

import type { TeachingComponentEntry } from "../components/parse.ts";
import { parseMonthRangePeriod } from "../shared/month-range.ts";
import { teachingTermMonths } from "../shared/teaching-term.ts";

type Months = NonNullable<ReturnType<typeof teachingTermMonths>>;
export type TeachingTerm = Months & { term: string; entries: TeachingComponentEntry[] };
export type TeachingRole = { heading: string; entries: TeachingComponentEntry[] };
export type TeachingOrder = {
  /** In the order of their dates. */
  terms: TeachingTerm[];
  roles: TeachingRole[];
  /** The newest course. Links to the latest term lead to it if every term is over. */
  latest: TeachingComponentEntry | undefined;
};

const INSTRUCTOR = "Instructor";
const ASSISTANT = "Teaching assistant and marker";
const OTHER = "Other teaching";

/** The period is exact. Without a complete one, the name of the term has to do. */
function monthsOf({ term, period }: Pick<TeachingComponentEntry, "term" | "period">): Months | null {
  const { start, end, ongoing } = parseMonthRangePeriod(period);
  if (start && (end || ongoing)) return { starts: start, ends: end || "9999-12" };
  return teachingTermMonths(term) ?? (start ? { starts: start, ends: start } : null);
}

/** What stands above a term on this day, or nothing if the term is over. */
export function teachingHeading({ starts, ends }: Months, today: string): "Teaching now" | "Coming up" | null {
  const month = today.slice(0, 7);
  if (ends < month) return null;
  return starts > month ? "Coming up" : "Teaching now";
}

function roleHeading(role: string): string {
  if (/\b(instructor|lecturer|professor)\b/i.test(role) && !/\bguest\b/i.test(role)) return INSTRUCTOR;
  return /\b(ta|assistant|marker|grader)\b/i.test(role) ? ASSISTANT : OTHER;
}

export function orderTeaching(entries: readonly TeachingComponentEntry[], today: string): TeachingOrder {
  const startOf = (entry: TeachingComponentEntry) => (teachingTermMonths(entry.term) ?? monthsOf(entry))?.starts ?? "";
  // The courses of one term keep the order they have in the editor.
  const newestFirst = [...entries].sort((a, b) => startOf(b).localeCompare(startOf(a)));
  const terms = new Map<string, TeachingTerm>();
  const roles = [INSTRUCTOR, ASSISTANT, OTHER].map((heading): TeachingRole => ({ heading, entries: [] }));
  for (const entry of newestFirst) {
    const months = monthsOf(entry);
    if (!months || !teachingHeading(months, today)) {
      roles.find(({ heading }) => heading === roleHeading(entry.role))?.entries.push(entry);
      continue;
    }
    const term = entry.term.trim() || entry.period;
    const known = terms.get(term);
    terms.set(term, {
      term,
      starts: known && known.starts < months.starts ? known.starts : months.starts,
      ends: known && known.ends > months.ends ? known.ends : months.ends,
      entries: [...(known?.entries ?? []), entry],
    });
  }
  return {
    terms: [...terms.values()].sort((a, b) => a.starts.localeCompare(b.starts)),
    roles: roles.filter((role) => role.entries.length > 0),
    latest: newestFirst[0],
  };
}
