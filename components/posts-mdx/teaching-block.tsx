import "server-only";

import type { ReactElement } from "react";

import type { TeachingComponentEntry } from "@/lib/components/parse";
import { loadTeachingEntries } from "@/lib/components/source";
import { TEACHING_NOW_SCRIPT } from "@/lib/courses/date-scripts";
import { orderTeaching, teachingHeading } from "@/lib/courses/teaching-list";
import { isPagePreview } from "@/lib/posts/preview-context";
import { todayInHalifax } from "@/lib/shared/presentation-time";

import { TeachingEntry } from "./teaching-entry";

interface TeachingBlockProps {
  /** Shows only this many courses, in the order of the editor and without their notes. */
  limit?: number;
}

/** `heading` stands above the list, so a role that only repeats it is left out. */
function Courses({ entries, heading = "", latest }: {
  entries: TeachingComponentEntry[];
  heading?: string;
  latest?: TeachingComponentEntry;
}) {
  return (
    <ul className="notion-bulleted-list teaching-list">
      {entries.map((entry, index) => (
        <TeachingEntry
          key={entry.entryId || `${entry.courseCode}-${index}`}
          {...entry}
          id={entry === latest ? "latest-term" : undefined}
          role={!entry.instructor && entry.role.trim().toLowerCase() === heading.toLowerCase() ? "" : entry.role}
        />
      ))}
    </ul>
  );
}

/** The courses of the terms that are not over, then the others by role. Without a day it is
 * left to the browser to say what is taught now, see TEACHING_NOW_SCRIPT. */
function TeachingSections({ entries, today }: { entries: TeachingComponentEntry[]; today?: string }) {
  const { terms, roles, latest } = orderTeaching(entries, today ?? todayInHalifax());
  const headings = terms.map((term) => today ? teachingHeading(term, today) : term.term);
  return (
    <div className="teaching-sections">
      {terms.length > 0 && (
        <div id="latest-term" className="teaching-current">
          {terms.map(({ term, starts, ends, entries: courses }, index) => (
            <section key={term} className="teaching-section" data-teaching-starts={starts} data-teaching-ends={ends} suppressHydrationWarning>
              <h2 hidden={index > 0 && headings[index] === headings[index - 1]} suppressHydrationWarning>{headings[index]}</h2>
              <Courses entries={courses} />
            </section>
          ))}
          {!today && <script dangerouslySetInnerHTML={{ __html: TEACHING_NOW_SCRIPT }} />}
        </div>
      )}
      {roles.map(({ heading, entries: courses }) => (
        <section key={heading} className="teaching-section">
          <h2>{heading}</h2>
          <Courses entries={courses} heading={heading} latest={terms.length > 0 ? undefined : latest} />
        </section>
      ))}
    </div>
  );
}

/** What `<TeachingBlock>` shows for these courses. */
export function TeachingList({ entries, limit, today }: {
  entries: TeachingComponentEntry[];
  limit?: number;
  today?: string;
}): ReactElement {
  if (entries.length === 0) {
    return (
      <p className="notion-text notion-text__content notion-semantic-string">
        No teaching activities yet.
      </p>
    );
  }
  if (typeof limit === "number" && limit > 0) {
    return <Courses entries={entries.slice(0, Math.trunc(limit)).map((entry) => ({ ...entry, body: undefined }))} />;
  }
  return <TeachingSections entries={entries} today={today} />;
}

export async function TeachingBlock({ limit }: TeachingBlockProps): Promise<ReactElement> {
  // A preview runs no scripts, and it is never kept, so the day is known here.
  return <TeachingList entries={await loadTeachingEntries()} limit={limit} today={isPagePreview() ? todayInHalifax() : undefined} />;
}
