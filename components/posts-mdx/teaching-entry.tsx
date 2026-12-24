import "server-only";

import { Fragment, type ReactElement, type ReactNode } from "react";

import { ClassicLink, isExternalHref } from "@/components/classic/classic-link";
import { renderPostMarkdown } from "@/components/classic/markdown";

interface TeachingEntryProps {
  /** Lets a link lead to this course. */
  id?: string;
  /** Stable editor identity. It is intentionally not rendered. */
  entryId?: string;
  /** Such as "2026/27 Fall Term". */
  term?: string;
  period?: string;
  role?: string;
  courseCode?: string;
  courseName?: string;
  /** The page of the course, on this site or another one. */
  courseUrl?: string;
  /** Whoever the course was taught with. */
  instructor?: string;
  body?: string;
  children?: ReactNode;
}

/** A course, with quieter lines below its name, and notes that open if there are any. */
export async function TeachingEntry({
  id,
  term = "",
  period = "",
  role = "",
  courseCode = "",
  courseName = "",
  courseUrl,
  instructor,
  body,
  children,
}: TeachingEntryProps): Promise<ReactElement> {
  const notes = children ?? await renderPostMarkdown(body);
  const course = [courseCode, courseName].filter(Boolean).join(" ") || "Untitled course";
  const lines = [
    <strong key="course">{course}</strong>,
    (role || instructor) && (
      <span key="role" className="highlighted-color color-gray">
        {role}
        {role && instructor && " with "}
        {instructor && <strong>{instructor}</strong>}
      </span>
    ),
    (term || period) && (
      <span key="time" className="highlighted-color color-gray">
        {term}
        {term && period && ", "}
        {period && <span>{period}</span>}
      </span>
    ),
    courseUrl && (
      <ClassicLink
        key="page"
        href={courseUrl}
        aria-label={`Course page of ${course}${isExternalHref(courseUrl) ? " (opens in a new tab)" : ""}`}
      >
        Course page
      </ClassicLink>
    ),
  ].filter(Boolean);
  const label = lines.map((line, index) => <Fragment key={index}>{index > 0 && <br />}{line}</Fragment>);

  return (
    <li id={id} className="notion-list-item notion-semantic-string teaching-item">
      {notes ? (
        <>
          <div className="teaching-item__label">{label}</div>
          <details>
            <summary aria-label={`Course notes for ${course}`}>
              <span className="notion-toggle__trigger_icon" aria-hidden="true"><span>‣</span></span>
            </summary>
            <div className="teaching-item__notes">{notes}</div>
          </details>
        </>
      ) : label}
    </li>
  );
}
