import "server-only";
import type { ReactNode } from "react";
import { getPageEntry } from "@/lib/pages/index";
import type { PageEntry } from "@jinnkunn/content-core/pages";
import { compilePostMdx } from "@/lib/posts/compile";
import { BioResearchReading } from "./bio-research-reading";
import { postMdxComponents } from "./components";
import { PageArticle, type DocumentBreadcrumb } from "./document-layouts";

type ShownPage = Pick<PageEntry, "slug" | "title" | "updatedIso">;

async function buildBreadcrumbTrail(entry: ShownPage): Promise<DocumentBreadcrumb[]> {
  const segments = entry.slug.split("/").filter(Boolean);
  const parentSlugs = segments.slice(0, -1).map((_, i) => segments.slice(0, i + 1).join("/"));
  const parents = await Promise.all(parentSlugs.map((slug) => getPageEntry(slug)));
  return [
    ...parentSlugs.map((slug, i) => ({ label: parents[i]?.title || segments[i], href: parents[i] ? `/${slug}` : null })),
    { label: entry.title, href: `/${entry.slug}` },
  ];
}

/** `lead` comes between the title and the text, `closing` after the text. A page may consist of these alone. */
export async function PageView({ entry, source, lead, closing }: {
  entry: ShownPage; source: string; lead?: ReactNode; closing?: ReactNode;
}) {
  if (!source) return <PageArticle entry={entry} trail={await buildBreadcrumbTrail(entry)} lead={lead} closing={closing} />;
  const [{ Content }, trail] = await Promise.all([compilePostMdx(source, { teachingPage: entry.slug === "teaching" }), buildBreadcrumbTrail(entry)]);
  return <PageArticle entry={entry} trail={trail} lead={lead} closing={closing}>
    <Content components={postMdxComponents} />
    {entry.slug === "bio" ? <BioResearchReading /> : null}
  </PageArticle>;
}
