import { Fragment, type ReactNode } from "react";
import {
  courseDateText, courseFactLine, courseRowText, courseWeekAt, courseWeeks, isCourseUrl,
  type Course, type CourseRow, type CourseWeek,
} from "@jinnkunn/content-core/course";

import { ClassicLink, externalAnchorProps } from "@/components/classic/classic-link";
import type { CourseContext } from "@/lib/courses/course-pages";
import { COURSE_WEEK_SCRIPT } from "@/lib/courses/date-scripts";
import { renderSimpleMarkdown } from "@/lib/posts/simple-markdown";

/** Which course this is, and its pages. Every page of the course starts with it. */
export function CourseHeader({ context }: { context: CourseContext }) {
  return (
    <div className="course-header">
      <p className="course-header__facts">{courseFactLine(context.home.course)}</p>
      {context.navigation.length > 0 && (
        <nav className="course-nav" aria-label="Course pages">
          {context.navigation.map(({ label, href, current }, index) => (
            <a key={index} className="course-nav__link" href={href} aria-current={current} {...externalAnchorProps(href)}>{label}</a>
          ))}
        </nav>
      )}
    </div>
  );
}

function Row({ row }: { row: CourseRow }) {
  const text = courseRowText(row);
  const links = row.links.filter((link) => link.label && isCourseUrl(link.url));
  const quiet = row.kind === "off" || (row.kind === "class" && !row.topic);
  return (
    <li className={quiet ? "course-row course-row--quiet" : "course-row"}>
      <time className="course-row__date" dateTime={row.date}>{courseDateText(row.date)}</time>
      <span className="course-row__text">{row.kind === "deadline" || row.kind === "exam" ? <strong>{text}</strong> : text}</span>
      {links.length > 0 && (
        <span className="course-row__links">
          {links.map((link, index) => <ClassicLink key={index} href={link.url}>{link.label}</ClassicLink>)}
        </span>
      )}
    </li>
  );
}

const rowsOf = (week: CourseWeek) => week.rows.map((row, index) => <Row key={index} row={row} />);

/** The week to look at first. Without a day it is left to the browser, see COURSE_WEEK_SCRIPT. */
function ThisWeek({ weeks, today }: { weeks: CourseWeek[]; today?: string }) {
  if (today) {
    const now = courseWeekAt(weeks, today);
    return now && <><h2 id="this-week">{now.heading}</h2><ol className="course-rows">{rowsOf(now.week)}</ol></>;
  }
  if (!weeks.length) return null;
  return (
    <>
      <h2 id="this-week" hidden suppressHydrationWarning>This week</h2>
      {weeks.map((week) => (
        <ol key={week.starts} className="course-rows" data-week-starts={week.starts} data-week-ends={week.ends} hidden suppressHydrationWarning>
          {rowsOf(week)}
        </ol>
      ))}
      <script dangerouslySetInnerHTML={{ __html: COURSE_WEEK_SCRIPT }} />
    </>
  );
}

async function CourseDetails({ details }: { details: Course["details"] }) {
  const shown = details.filter(({ label, text }) => label && text);
  if (!shown.length) return null;
  const texts = await Promise.all(shown.map(({ text }) => renderSimpleMarkdown(text)));
  return (
    <dl className="course-details">
      {shown.map(({ label }, index) => (
        <div key={index} className="course-details__item">
          <dt className="course-details__label">{label}</dt>
          <dd className="course-details__text">{texts[index]}</dd>
        </div>
      ))}
    </dl>
  );
}

function Schedule({ weeks }: { weeks: CourseWeek[] }) {
  if (!weeks.length) return null;
  return (
    <>
      <h2 id="schedule">Schedule</h2>
      {weeks.map((week) => (
        <Fragment key={week.starts}>
          <h3 id={week.number ? `week-${week.number}` : `week-of-${week.starts}`}>{week.title}</h3>
          <ol className="course-rows">{rowsOf(week)}</ol>
        </Fragment>
      ))}
    </>
  );
}

/** The page of a course: this week and the facts, then the text of the page, then the schedule. */
export function CourseOverview({ course, today, children }: { course: Course; today?: string; children?: ReactNode }) {
  const weeks = courseWeeks(course);
  return (
    <>
      <ThisWeek weeks={weeks} today={today} />
      <CourseDetails details={course.details} />
      {children}
      <Schedule weeks={weeks} />
    </>
  );
}
