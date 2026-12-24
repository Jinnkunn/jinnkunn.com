import "server-only";
import type { ReactNode } from "react";
import { CourseHeader, CourseOverview } from "@/components/course/course-parts";
import { courseTrailLabel, type CourseContext } from "@/lib/courses/course-pages";
import { loadCourseContext } from "@/lib/courses/public-courses";
import { getPageEntry } from "@/lib/pages/index";
import type { PageEntry } from "@jinnkunn/content-core/pages";
import { compilePostMdx } from "@/lib/posts/compile";
import { BioResearchReading } from "./bio-research-reading";
import { postMdxComponents } from "./components";
import { PageArticle, type DocumentBreadcrumb } from "./document-layouts";

type ShownPage = Pick<PageEntry, "slug" | "title" | "updatedIso" | "course">;

async function buildBreadcrumbTrail(entry: ShownPage, course?: CourseContext): Promise<DocumentBreadcrumb[]> {
  const segments = entry.slug.split("/").filter(Boolean);
  const parentSlugs = segments.slice(0, -1).map((_, i) => segments.slice(0, i + 1).join("/"));
  const parents = await Promise.all(parentSlugs.map((slug) => getPageEntry(slug)));
  return [
    ...parentSlugs.map((slug, i) => ({ label: courseTrailLabel(slug, course) || parents[i]?.title || segments[i], href: parents[i] ? `/${slug}` : null })),
    { label: courseTrailLabel(entry.slug, course) || entry.title, href: `/${entry.slug}` },
  ];
}

/** `lead` comes between the title and the text, `closing` after the text. A page may consist of these alone. */
export async function PageView({ entry, source, lead, closing }: {
  entry: ShownPage; source: string; lead?: ReactNode; closing?: ReactNode;
}) {
  if (!source) return <PageArticle entry={entry} trail={await buildBreadcrumbTrail(entry)} lead={lead} closing={closing} />;
  const course = await loadCourseContext(entry.slug);
  const [{ Content }, trail] = await Promise.all([compilePostMdx(source, { teachingPage: entry.slug === "teaching" }), buildBreadcrumbTrail(entry, course)]);
  const text = <Content components={postMdxComponents} />;
  return <PageArticle entry={entry} trail={trail} lead={course ? <CourseHeader context={course} /> : lead} closing={closing}>
    {entry.course ? <CourseOverview course={entry.course}>{text}</CourseOverview> : text}
    {entry.slug === "bio" ? <BioResearchReading /> : null}
  </PageArticle>;
}
