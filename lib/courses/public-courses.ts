import "server-only";

import { listPages } from "@/lib/pages/store";
import { getProtectedRoutes } from "@/lib/protected-routes";
import type { PageEntry } from "@jinnkunn/content-core/pages";
import { courseContext, courseDescription, titleInCourse, type CourseContext } from "./course-pages";

/** The course that a published page belongs to. */
export async function loadCourseContext(slug: string): Promise<CourseContext | undefined> {
  return courseContext(slug, (await listPages()).map(({ entry }) => entry), getProtectedRoutes());
}

/** What a browser tab and search results say about a page. */
export async function describePage(
  { slug, title, description, course }: Pick<PageEntry, "slug" | "title" | "description" | "course">,
): Promise<{ title: string; description: string | null }> {
  return {
    title: titleInCourse(title, await loadCourseContext(slug)),
    description: description || (course ? courseDescription(title, course) : null),
  };
}
