import "server-only";

import type { ReactElement, ReactNode } from "react";

import { ClassicLink } from "@/components/classic/classic-link";
import { renderPostMarkdown } from "@/components/classic/markdown";

interface TeachingEntryProps {
  /** Stable editor identity. It is intentionally not rendered. */
  entryId?: string;
  /** Term label (e.g. "Fall 2024") — bold-underlined heading. */
  term?: string;
  period?: string;
  role?: string;
  courseCode?: string;
  courseName?: string;
  /** When set, the courseCode is rendered as a yellow-highlighted
   * link to this URL; external URLs (`https?:`) get the
   * `target="_blank"` affordance. */
  courseUrl?: string;
  instructor?: string;
  body?: string;
  children?: ReactNode;
  /** Grouped TeachingBlock entries put their shared term above the list. */
  showTerm?: boolean;
  linkCourseName?: boolean;
}

/** A course and its optional notes share a list item in the term timeline. */
export async function TeachingEntry({
  term = "",
  period = "",
  role = "",
  courseCode = "",
  courseName = "",
  courseUrl,
  instructor,
  body,
  children,
  showTerm = true,
  linkCourseName = false,
}: TeachingEntryProps): Promise<ReactElement> {
  const notes = children ?? await renderPostMarkdown(body);
  const nameIsLinked = Boolean(courseUrl && linkCourseName && courseName);
  const label = nameIsLinked ? [courseCode, courseName].filter(Boolean).join(" - ") : courseCode || courseName;
  const courseLabel =
    courseUrl ? (
      <span className="highlighted-background bg-yellow">
        <strong>
          <ClassicLink
            href={courseUrl}
            {...(/^https?:\/\//.test(courseUrl)
              ? { target: "_blank", rel: "noopener noreferrer" }
              : {})}
          >
            {label}
          </ClassicLink>
        </strong>
      </span>
    ) : (
      <span className="highlighted-color color-gray">{label}</span>
    );

  const summary = (
    <>
      {showTerm && term ? <><strong><u>{term}</u></strong><br /></> : null}
      {period ? <><span className="highlighted-color color-gray">{period}</span><br /></> : null}
      <strong>{role}</strong>
      <span className="highlighted-color color-gray"> for </span>
      {courseLabel}
      {courseName && courseCode && !nameIsLinked && (
        <span className="highlighted-color color-gray">
          {" "}
          ({courseName}
          {instructor && (
            <>
              , <strong>{instructor}</strong>
            </>
          )}
          )
        </span>
      )}
      {(nameIsLinked || !courseCode) && instructor ? <span className="highlighted-color color-gray"> ({instructor})</span> : null}
    </>
  );

  return (
    <li className="notion-list-item notion-semantic-string teaching-item">
      {notes ? (
        <>
          <div className="teaching-item__label">{summary}</div>
          <details>
            <summary aria-label={`Course notes for ${courseCode || courseName || term || "this course"}`}>
              <span className="notion-toggle__trigger_icon" aria-hidden="true"><span>‣</span></span>
            </summary>
            <div className="teaching-item__notes">{notes}</div>
          </details>
        </>
      ) : summary}
    </li>
  );
}
