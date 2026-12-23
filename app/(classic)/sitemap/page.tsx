import type { Metadata } from "next";

import { ClassicPageShell } from "@/components/classic/classic-page-shell";
import { getHierarchicalSitemapRoutes, type SitemapRoute } from "@/lib/server/sitemap-routes";
import { buildPageMetadata } from "@/lib/seo/metadata";
import { getSiteConfig } from "@/lib/site-config";

import styles from "./sitemap.module.css";

export const dynamic = "force-static";

export function generateMetadata(): Metadata {
  const cfg = getSiteConfig();
  return buildPageMetadata({
    cfg,
    title: "Sitemap",
    description: "A hierarchical index of all public pages.",
    pathname: "/sitemap",
    type: "website",
  });
}

type ChildrenMap = Map<string, SitemapRoute[]>;

function buildChildrenMap(items: SitemapRoute[]): ChildrenMap {
  const byParent: ChildrenMap = new Map();
  for (const item of items) {
    const parent = item.parentRoutePath || "";
    const arr = byParent.get(parent) || [];
    arr.push(item);
    byParent.set(parent, arr);
  }
  return byParent;
}

function renderTree(parentRoutePath: string, byParent: ChildrenMap): React.ReactNode {
  const children = byParent.get(parentRoutePath) || [];
  if (!children.length) return null;

  return (
    <ul className={styles.level}>
      {children.map((item) => {
        const hasChildren = (byParent.get(item.routePath) || []).length > 0;
        return (
          <li key={item.routePath} className={styles.item}>
            <a href={item.routePath} className={styles.link}>
              <span className={styles.title}>{item.title}</span>
              <span className={styles.path}>{item.routePath}</span>
            </a>
            {hasChildren ? renderTree(item.routePath, byParent) : null}
          </li>
        );
      })}
    </ul>
  );
}

export default function SitemapPage() {
  const items = getHierarchicalSitemapRoutes();
  const byParent = buildChildrenMap(items);

  return (
    <ClassicPageShell
      title="Sitemap"
      className="super-content page__sitemap parent-page__index"
      breadcrumbs={[
        { href: "/", label: "Home" },
        { href: "/sitemap", label: "Sitemap" },
      ]}
    >
      <div className="mdx-post__body ds-prose">
        <p>Browse all public pages with parent-child structure.</p>
      </div>
      <nav aria-label="Sitemap tree" className={styles.tree}>
        {renderTree("", byParent)}
      </nav>
    </ClassicPageShell>
  );
}
