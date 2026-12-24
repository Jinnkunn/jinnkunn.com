import "server-only";

import { listPages } from "@/lib/pages/store";
import { listPosts } from "@/lib/posts/store";
import { loadSiteAdminHomeData } from "@/lib/server/site-admin-home-service";

import {
  findComponentUsagesInSources,
  type ComponentUsageMap,
  type ComponentUsageSource,
} from "./usage.ts";

function pageRoute(slug: string): string {
  if (!slug || slug === "index") return "/";
  return `/${slug.replace(/^\/+/, "")}`;
}

function postRoute(slug: string): string {
  return `/blog/${slug.replace(/^\/+/, "")}`;
}

export async function loadComponentUsageMap(): Promise<ComponentUsageMap> {
  const [home, pages, posts] = await Promise.all([
    loadSiteAdminHomeData(),
    listPages({ includeDrafts: true }),
    listPosts({ includeDrafts: true }),
  ]);
  const sources: ComponentUsageSource[] = [];

  const homeBody = home.data.bodyMdx ?? "";
  if (homeBody.trim()) {
    sources.push({
      kind: "home",
      sourcePath: "content/home.json",
      routePath: "/",
      title: home.data.title || "Home",
      source: homeBody,
    });
  }
  for (const { entry, source } of pages) {
    sources.push({
      kind: "page",
      sourcePath: `content/pages/${entry.slug}.mdx`,
      routePath: pageRoute(entry.slug),
      title: entry.title || entry.slug,
      source,
    });
  }
  for (const { entry, source } of posts) {
    sources.push({
      kind: "post",
      sourcePath: `content/posts/${entry.slug}.mdx`,
      routePath: postRoute(entry.slug),
      title: entry.title || entry.slug,
      source,
    });
  }

  return findComponentUsagesInSources(sources);
}
