import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { PageView } from "@/components/posts-mdx/page-view";
import { PaperLead } from "@/components/publications/paper-lead";
import { PaperPosts } from "@/components/publications/paper-posts";
import JsonLdScript from "@/components/seo/json-ld-script";
import { describePage } from "@/lib/courses/public-courses";
import { getPageEntry, getPageSlugs, readPageSource } from "@/lib/pages/index";
import { loadPagePublication, loadPaperPages, loadPaperPosts } from "@/lib/publications/public-entries";
import { buildPageMetadata } from "@/lib/seo/metadata";
import { loadPersonProfile } from "@/lib/seo/person-profile";
import { profileFacts } from "@/lib/seo/profile-page";
import { citationMetaTags, publicationDescription } from "@/lib/seo/publication-page";
import { paperSharePicture } from "@/lib/seo/share-picture";
import { buildProfilePageStructuredData, buildPublicationPageStructuredData } from "@/lib/seo/structured-data";
import { getSiteConfig } from "@/lib/site-config";

export const dynamic = "force-static";
export const dynamicParams = false;

// Slugs whose route lives in its own page.tsx, so the catch-all must not
// generate HTML for them as well:
// - /publications keeps a custom route so it can emit JSON-LD. A second copy
//   would only slow down the build and confuse route inventories.
// - /cv leads to the CV chosen in Settings. HTML stored for it would never be
//   served, and the check after publishing would fail on that.
const RESERVED_EXPLICIT_SLUGS = new Set(["publications", "cv"]);

export async function generateStaticParams(): Promise<Array<{ slug: string[] }>> {
  // The catch-all serves the MDX files under `content/pages/` and the pages of
  // the listed papers, which need no file. Page slugs can be hierarchical
  // (e.g. "docs/intro"); split on "/" so the array form matches what
  // Next.js gives back from the catch-all.
  const [pageSlugs, papers] = await Promise.all([getPageSlugs(), loadPaperPages()]);
  const paperSlugs = papers.flatMap(({ route, alias }) => (alias ? [route, alias] : [route])).map((route) => route.slice(1));
  return [...new Set([...pageSlugs, ...paperSlugs])]
    .filter((slug) => !RESERVED_EXPLICIT_SLUGS.has(slug))
    .map((slug) => ({ slug: slug.split("/") }));
}

/** The page at an address: written by hand, made from a listed paper, or both. */
async function loadSlugPage(slug: string) {
  const route = `/${slug}`;
  const paperPage = slug.startsWith("publications/")
    ? (await loadPaperPages()).find((page) => page.route === route || page.alias === route)
    : undefined;
  if (paperPage && !paperPage.page) {
    const { paper } = paperPage;
    // Even if a draft sits at this address, only the listed facts are public.
    const entry = { slug, title: paper.title, description: null, updatedIso: null };
    return { entry, source: "", publication: paper, paperPage, pathname: route };
  }
  const entry = paperPage?.page ?? (await getPageEntry(slug));
  const file = entry && (await readPageSource(entry.slug));
  if (!file) return null;
  return {
    entry,
    source: file.source,
    publication: paperPage?.paper ?? (await loadPagePublication(entry)),
    paperPage,
    pathname: paperPage?.route ?? route,
  };
}

type SlugPageContent = NonNullable<Awaited<ReturnType<typeof loadSlugPage>>>;

/** What search engines read about a page: the facts of its paper, or on Bio of its person. */
async function structuredData({ entry, source, publication, pathname }: SlugPageContent) {
  const { slug, title, description } = entry;
  if (!publication && slug !== "bio") return null;
  const cfg = getSiteConfig();
  const profile = await loadPersonProfile();
  return publication
    ? buildPublicationPageStructuredData(cfg, { pathname, description, publication }, profile)
    : buildProfilePageStructuredData(cfg, { pathname, title, description, ...profileFacts(source) }, profile);
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string[] }>;
}): Promise<Metadata> {
  const cfg = getSiteConfig();
  const slug = (await params).slug.join("/");
  const page = await loadSlugPage(slug);
  if (page) {
    const { entry, publication, pathname } = page;
    const { title, description } = await describePage(entry);
    return {
      ...buildPageMetadata({
        cfg,
        title,
        description: description || (publication && publicationDescription(publication)) || cfg.seo.description,
        pathname,
        type: "website",
        sharePicture: publication && paperSharePicture(cfg, pathname, { ...publication, title: entry.title }),
        modifiedTime: entry.updatedIso || undefined,
      }),
      other: publication && citationMetaTags(publication),
    };
  }

  return buildPageMetadata({
    cfg,
    title: "Page",
    description: cfg.seo.description,
    pathname: `/${slug}`,
    type: "website",
  });
}

export default async function SlugPage({
  params,
}: {
  params: Promise<{ slug: string[] }>;
}) {
  const page = await loadSlugPage((await params).slug.join("/"));
  if (!page) notFound();
  const { entry, source, publication, paperPage } = page;
  const jsonLd = await structuredData(page);
  return (
    <>
      {jsonLd && <JsonLdScript id={publication ? "ld-publication" : "ld-profile"} data={jsonLd} />}
      <PageView
        entry={entry}
        source={source}
        lead={publication && <PaperLead entry={publication} />}
        closing={paperPage && <PaperPosts posts={await loadPaperPosts(paperPage)} />}
      />
    </>
  );
}
