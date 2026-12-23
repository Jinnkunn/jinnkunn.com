import routesMap from "@/content/generated/routes.json";
import { getPostEntries } from "@/lib/posts/index";
import { parsePostFile } from "@/lib/posts/meta";
import { compareBlogDocuments } from "@/lib/posts/navigation";
import type { PostEntry } from "@/lib/posts/types";
import { getProtectedRoutes, parseProtectedRoutes } from "@/lib/protected-routes";
import { getRoutesManifest } from "@/lib/routes-manifest";
import { buildParentByPageIdMap, pickProtectedRule } from "@/lib/routes/strategy";
import { BLOG_DESCRIPTION } from "@/lib/seo/metadata";
import { loadPublishedSnapshot, publicationStoreContext } from "@/lib/server/active-publication";
import { buildRssXml, getOriginFromRequest, rssResponse, toRfc2822 } from "@/lib/server/rss";
import { PAGE_ACCESS_SOURCE } from "@/lib/shared/protected-route";
import { getSiteConfig, normalizeSiteConfig } from "@/lib/site-config";

function publishedPostEntries(sources: Record<string, string>): PostEntry[] {
  const entries: PostEntry[] = [];
  for (const [path, source] of Object.entries(sources)) {
    const slug = /^posts\/([^/]+)\.mdx$/.exec(path)?.[1];
    if (!slug) continue;
    try {
      const { entry } = parsePostFile(slug, source);
      if (!entry.draft) entries.push(entry);
    } catch {
      // Match the post store's handling of malformed documents.
    }
  }
  return entries;
}

export async function renderBlogRss(req: Request): Promise<Response> {
  const origin = getOriginFromRequest(req);
  const context = publicationStoreContext({ allowMissingRuntime: true });
  const snapshot = context ? await loadPublishedSnapshot(context) : null;
  const items = snapshot ? publishedPostEntries(snapshot.sources) : await getPostEntries();
  const rules = snapshot
    ? parseProtectedRoutes(JSON.parse(snapshot.sources[PAGE_ACCESS_SOURCE] ?? "[]"))
    : getProtectedRoutes();
  const parentByPageId = buildParentByPageIdMap(getRoutesManifest());
  const cfg = snapshot
    ? normalizeSiteConfig(JSON.parse(snapshot.sources["filesystem/site-config.json"] ?? "{}"))
    : getSiteConfig();

  const rssItems = items
    .filter((it) => !pickProtectedRule(it.href, rules, routesMap, parentByPageId))
    .sort(compareBlogDocuments)
    .slice(0, 50)
    .map((it) => {
      const link = `${origin}${it.href}`;
      const pubDate = toRfc2822(it.dateIso || it.dateText);
      return { title: it.title, link, guid: link, pubDate, description: it.description };
    });

  // The same renderer answers both /rss.xml and /blog/rss.xml, so the
  // self link has to follow the request path rather than be hardcoded.
  const selfLink = `${origin}${new URL(req.url).pathname}`;

  const xml = buildRssXml({
    channelTitle: "Blog",
    channelLink: `${origin}/blog`,
    channelDescription: BLOG_DESCRIPTION,
    selfLink,
    language: cfg.lang || "en",
    items: rssItems,
  });

  const response = rssResponse(xml);
  if (snapshot) response.headers.set("x-publication-snapshot", snapshot.sha);
  return response;
}
