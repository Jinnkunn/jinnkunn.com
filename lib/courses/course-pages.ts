// A course has a page, and the pages below its address belong to it. Pure, no IO: the site,
// the prebuild script and the preview in Site Admin work out the same names and links here.

import {
  courseCodeSlug, courseFactLine, coursePageTitle, isCourseUrl, type Course,
} from "../../packages/content-core/src/course.ts";
import { findProtectedMatch } from "../routes/strategy.ts";
import type { ProtectedRoute } from "../shared/protected-route.ts";

type Page = { slug: string; title: string; description?: string | null; course?: Course };
export type CourseHome = Page & { course: Course };
export type CourseNavigationItem = { label: string; href: string; current?: "page" | "true" };
/** The course that a page belongs to, and the links that every page of the course shows. */
export type CourseContext = { home: CourseHome; navigation: CourseNavigationItem[] };

const isBelow = (slug: string, parent: string) => slug.startsWith(`${parent}/`);

/** `published` has no drafts: the titles in it become links. */
export function courseContext(
  slug: string,
  published: readonly Page[],
  rules: Pick<ProtectedRoute, "path" | "mode">[],
): CourseContext | undefined {
  // The title of a page behind another password is not for the visitors of this one.
  const opened = findProtectedMatch(`/${slug}`, rules);
  const pages = published.filter((page) => {
    const rule = findProtectedMatch(`/${page.slug}`, rules);
    return !rule || rule === opened;
  });
  const home = pages
    .filter((page): page is CourseHome => Boolean(page.course) && (slug === page.slug || isBelow(slug, page.slug)))
    .sort((a, b) => b.slug.length - a.slug.length)[0];
  if (!home) return undefined;

  const links = home.course.links
    .filter(({ label, url }) => label && isCourseUrl(url))
    .map(({ label, url }) => ({ label, href: url }));
  // A link to one of these pages replaces the automatic one, so its name and place can be chosen.
  const linked = new Set(links.map(({ href }) => href.replace(/\/$/, "")));
  const children = pages
    .filter((page) => !page.course && isBelow(page.slug, home.slug) && !page.slug.slice(home.slug.length + 1).includes("/"))
    .map(({ slug: child, title }) => ({ label: title, href: `/${child}` }))
    .filter(({ href }) => !linked.has(href))
    .sort((a, b) => a.label.localeCompare(b.label));
  const navigation = [{ label: "Overview", href: `/${home.slug}` }, ...children, ...links].map((item): CourseNavigationItem => {
    const target = item.href.replace(/^\/|\/$/g, "");
    if (target === slug) return { ...item, current: "page" };
    return target !== home.slug && target && isBelow(slug, target) ? { ...item, current: "true" } : item;
  });
  return { home, navigation: navigation.length > 1 ? navigation : [] };
}

/** What the breadcrumbs call an address in a course, if not by the title of its page. */
export function courseTrailLabel(slug: string, context: CourseContext | undefined): string {
  if (!context) return "";
  const { slug: home, course: { code, term } } = context.home;
  const parent = home.slice(0, Math.max(0, home.lastIndexOf("/")));
  const hasCodeStep = Boolean(code) && parent.split("/").at(-1) === courseCodeSlug(code);
  if (slug === home) return hasCodeStep && term ? term : [code, term].filter(Boolean).join(", ");
  return hasCodeStep && slug === parent ? code : "";
}

/** Browser tabs and search results show a title without the page around it. */
export function titleInCourse(title: string, context: CourseContext | undefined): string {
  return context ? coursePageTitle(context.home.course, title) : title;
}

/** For search results, if nobody wrote a description of the course page. */
export function courseDescription(title: string, course: Course): string {
  const about = courseFactLine({ code: "", term: course.term, school: course.school });
  return `${title}${course.code ? ` (${course.code})` : ""}${about && `, ${about}`}: schedule and course materials.`;
}
