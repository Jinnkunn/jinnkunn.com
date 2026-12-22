import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { PageView } from "@/components/posts-mdx/page-view";
import { PublicationDetails } from "@/components/publications/publication-list";
import JsonLdScript from "@/components/seo/json-ld-script";
import { getPageEntry, getPageSlugs, readPageSource } from "@/lib/pages/index";
import { loadPagePublication, loadPaperPages } from "@/lib/publications/public-entries";
import { buildPageMetadata } from "@/lib/seo/metadata";
import { loadPersonProfile } from "@/lib/seo/person-profile";
import { citationMetaTags, publicationDescription } from "@/lib/seo/publication-page";
import { buildPublicationPageStructuredData } from "@/lib/seo/structured-data";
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
    return { entry: { slug, title: paper.title, description: null, updatedIso: null }, source: "", publication: paper, pathname: route };
  }
  const entry = paperPage?.page ?? (await getPageEntry(slug));
  const file = entry && (await readPageSource(entry.slug));
  if (!file) return null;
  return {
    entry,
    source: file.source,
    publication: paperPage?.paper ?? (await loadPagePublication(entry)),
    pathname: paperPage?.route ?? route,
  };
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
    return {
      ...buildPageMetadata({
        cfg,
        title: entry.title,
        description: entry.description || (publication && publicationDescription(publication)) || cfg.seo.description,
        pathname,
        type: "website",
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
  const { entry, source, publication, pathname } = page;
  const jsonLd = publication && buildPublicationPageStructuredData(getSiteConfig(), {
    pathname,
    description: entry.description,
    publication,
  }, await loadPersonProfile());
  return (
    <>
      {jsonLd && <JsonLdScript id="ld-publication" data={jsonLd} />}
      <PageView
        entry={entry}
        source={source}
        lead={publication && <PublicationDetails entry={publication} showYear />}
      />
    </>
  );
}
