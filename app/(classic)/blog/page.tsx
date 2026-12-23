import type { Metadata } from "next";

import { BlogIndexView } from "@/components/blog-index/blog-index-view";
import JsonLdScript from "@/components/seo/json-ld-script";
import { getBlogIndex, getReasoningDriftSeries } from "@/lib/blog";
import { BLOG_DESCRIPTION, FEED_PATH, buildPageMetadata } from "@/lib/seo/metadata";
import { loadPersonProfile } from "@/lib/seo/person-profile";
import { buildBlogIndexStructuredData } from "@/lib/seo/structured-data";
import { getSiteConfig } from "@/lib/site-config";

export const dynamic = "force-static";

const BLOG_TITLE = "Blog";
// Points at the dynamic feed. The legacy static feed files this used to
// link were export artifacts that stopped being regenerated; those paths
// now 301 here.
const BLOG_INTRO_LINKS: Array<{ label: string; href: string }> = [
  { label: "RSS Feed", href: FEED_PATH },
];

export async function generateMetadata(): Promise<Metadata> {
  const cfg = getSiteConfig();
  return buildPageMetadata({
    cfg,
    title: BLOG_TITLE,
    description: BLOG_DESCRIPTION,
    pathname: "/blog",
    type: "website",
  });
}

export default async function BlogPage() {
  const cfg = getSiteConfig();
  const index = await getBlogIndex();
  const listEntries = index.filter((item) => item.kind === "list");
  const jsonLd = buildBlogIndexStructuredData(
    cfg,
    listEntries.map((item) => ({
      title: item.title,
      pathname: item.href,
      dateIso: item.dateIso,
    })),
    await loadPersonProfile(),
  );
  return (
    <>
      <JsonLdScript id="ld-blog-index" data={jsonLd} />
      <BlogIndexView
        title={BLOG_TITLE}
        introLinks={BLOG_INTRO_LINKS}
        entries={listEntries}
        series={getReasoningDriftSeries(listEntries)}
      />
    </>
  );
}
