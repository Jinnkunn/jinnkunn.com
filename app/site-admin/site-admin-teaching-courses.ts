import { courseCodeSlug, parseCourseTerm, type Course } from "../../packages/content-core/src/course.ts";
import type { TeachingDraftEntry } from "./site-admin-structured-collection-model.ts";
import { formatTeachingTerm, parseTeachingTerm, teachingTermPeriod } from "./site-admin-teaching-term.ts";

type PageOfList = { slug: string; title: string; draft?: boolean; course?: Pick<Course, "code" | "term"> };

/** A course page says "Winter 2027", and the Teaching list says "2026/27 Winter Term". */
function teachingTermOf(term: string): string {
  const parsed = parseCourseTerm(term);
  if (!parsed) return term;
  const first = parsed.season === "Fall" ? parsed.year : parsed.year - 1;
  const name = formatTeachingTerm(`${first}/${String(first + 1).slice(-2)}`, parsed.season);
  return parseTeachingTerm(name) ? name : term;
}

/**
 * The courses with a visible page that the Teaching list does not link to, each with the
 * entry that would link to it. The entry has no id yet if the course is not in the list at all.
 */
export function unlistedCourses(
  pages: readonly PageOfList[],
  items: readonly TeachingDraftEntry[],
): { name: string; entry: TeachingDraftEntry }[] {
  return pages.flatMap(({ slug, title, draft, course }) => {
    if (draft || !course?.code || !course.term) return [];
    const term = teachingTermOf(course.term), courseUrl = `/${slug}`, code = courseCodeSlug(course.code);
    const listed = items.filter((item) => item.courseUrl === courseUrl
      || item.term.trim() === term && courseCodeSlug(item.courseCode) === code);
    if (listed.some((item) => item.courseUrl)) return [];
    const entry = listed[0] ?? {
      id: "", term, period: teachingTermPeriod(term), role: "Instructor", courseCode: course.code, courseName: title,
    };
    return [{ name: `${course.code}, ${course.term}`, entry: { ...entry, courseUrl } }];
  });
}
