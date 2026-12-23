import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";

import { PostView } from "@/components/posts-mdx/post-view";
import JsonLdScript from "@/components/seo/json-ld-script";
import { getBlogPostNavigation } from "@/lib/blog";
import { getPostEntry, getPostSlugs, readPostSource } from "@/lib/posts/index";
import { parsePostFile } from "@/lib/posts/meta";
import { buildPageMetadata } from "@/lib/seo/metadata";
import { loadPersonProfile } from "@/lib/seo/person-profile";
import { articleSharePicture } from "@/lib/seo/share-picture";
import { buildBlogPostStructuredData } from "@/lib/seo/structured-data";
import { loadPublishedSources, publicationStoreContext } from "@/lib/server/active-publication";
import { getSiteConfig } from "@/lib/site-config";

export const dynamic = "force-static";
export const dynamicParams = false;

const loadArticleImages = cache(async (slug: string) => {
  const path = `posts/${slug}.mdx` as const;
  try {
    const { sources } = await loadPublishedSources(
      [path],
      publicationStoreContext({ allowMissingRuntime: true }),
    );
    const source = sources[path];
    if (!source) return undefined;
    const { frontmatter } = parsePostFile(slug, source);
    if (!frontmatter.draft) return { ogImage: frontmatter.ogImage, cover: frontmatter.cover };
  } catch {
    // A missing published image does not prevent the article from rendering.
  }
  return undefined;
});

export async function generateStaticParams(): Promise<Array<{ slug: string }>> {
  const slugs = await getPostSlugs();
  return slugs.map((slug) => ({ slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const cfg = getSiteConfig();
  const { slug } = await params;
  const entry = await getPostEntry(slug);
  if (!entry) {
    return buildPageMetadata({
      cfg,
      title: "Blog",
      description: cfg.seo.description,
      pathname: `/blog/${slug}`,
      type: "article",
    });
  }
  return buildPageMetadata({
    cfg,
    title: `${entry.title} | Blog`,
    description: entry.description ?? cfg.seo.description,
    pathname: `/blog/${slug}`,
    type: "article",
    articleImages: await loadArticleImages(slug),
    sharePicture: articleSharePicture(cfg, entry),
    publishedTime: entry.dateIso || undefined,
    modifiedTime: entry.dateIso || undefined,
  });
}

export default async function BlogPostPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const cfg = getSiteConfig();
  const { slug } = await params;

  const entry = await getPostEntry(slug);
  if (!entry) notFound();
  const file = await readPostSource(slug);
  if (!file) notFound();
  // Same ordering as /blog (newest first), so "previous" is the newer post.
  const [{ prev, next, series }, articleImages, personProfile] = await Promise.all([
    getBlogPostNavigation(entry.href),
    loadArticleImages(slug),
    loadPersonProfile(),
  ]);

  const jsonLd = buildBlogPostStructuredData(cfg, {
    slug,
    title: entry.title,
    description: entry.description ?? cfg.seo.description,
    articleImages,
    publishedTime: entry.dateIso,
    modifiedTime: entry.dateIso,
  }, personProfile);
  return (
    <>
      <JsonLdScript id={`ld-blog-${slug}`} data={jsonLd} />
      <PostView entry={entry} source={file.source} prev={prev} next={next} series={series} />
    </>
  );
}
