import type { SiteConfig } from "@/lib/site-config";
import type { ProfileFacts } from "@/lib/seo/profile-page";
import type { PublicationStructuredEntry } from "@/lib/seo/publications-items";

import { publicationAuthors, publicationCitation } from "../shared/publication-citation.ts";
import { isPaperLink, publicationLinks } from "../shared/publication-links.ts";
import {
  BLOG_DESCRIPTION,
  canonicalAbsolute,
  detectSiteOrigin,
  getMetadataBase,
  resolvePageImage,
  type ArticleImages,
} from "./metadata.ts";

type JsonLdObject = Record<string, unknown>;

/** Facts about the site owner that come from content, not from site config. */
export type PersonProfile = {
  /** Profile URLs (Scholar, ORCID, LinkedIn, …); see `extractProfileLinks`. */
  sameAs?: string[];
};

export function personName(cfg: SiteConfig): string {
  const site = String(cfg.siteName || "").trim();
  if (!site) return "Jinkun Chen";
  return site.replace(/\s*\.+\s*$/, "") || "Jinkun Chen";
}

function baseIds() {
  const origin = detectSiteOrigin();
  return {
    origin,
    personId: `${origin}/#person`,
    websiteId: `${origin}/#website`,
  };
}

/** Absolute URL of the site's share image, which is the owner's portrait. */
export function siteImageUrl(cfg: SiteConfig): string {
  const raw = String(cfg.seo?.ogImage || "").trim() || "/assets/profile.png";
  try {
    return new URL(raw, getMetadataBase()).toString();
  } catch {
    return new URL("/assets/profile.png", getMetadataBase()).toString();
  }
}

export function buildPersonStructuredData(cfg: SiteConfig, profile?: PersonProfile): JsonLdObject {
  const ids = baseIds();
  const sameAs = Array.from(new Set((profile?.sameAs || []).filter((href) => /^https:\/\//.test(href))));
  return {
    "@context": "https://schema.org",
    "@type": "Person",
    "@id": ids.personId,
    name: personName(cfg),
    url: canonicalAbsolute("/"),
    image: siteImageUrl(cfg),
    ...(sameAs.length > 0 ? { sameAs } : {}),
  };
}

export function buildWebsiteStructuredData(cfg: SiteConfig): JsonLdObject {
  const ids = baseIds();
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "@id": ids.websiteId,
    url: canonicalAbsolute("/"),
    name: cfg.siteName || cfg.seo.title || personName(cfg),
    inLanguage: cfg.lang || "en",
    publisher: { "@id": ids.personId },
  };
}

export function buildBreadcrumbStructuredData(
  items: Array<{ name: string; pathname: string }>,
): JsonLdObject {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: item.name,
      item: canonicalAbsolute(item.pathname),
    })),
  };
}

export function buildHomeStructuredData(cfg: SiteConfig, profile?: PersonProfile): JsonLdObject[] {
  const ids = baseIds();
  const person = buildPersonStructuredData(cfg, profile);
  const website = buildWebsiteStructuredData(cfg);
  const webpage: JsonLdObject = {
    "@context": "https://schema.org",
    "@type": "WebPage",
    "@id": canonicalAbsolute("/"),
    url: canonicalAbsolute("/"),
    name: cfg.seo.title || cfg.siteName || personName(cfg),
    description: cfg.seo.description,
    isPartOf: { "@id": ids.websiteId },
    about: { "@id": ids.personId },
  };
  return [person, website, webpage];
}

/** For the page about the owner. https://developers.google.com/search/docs/appearance/structured-data/profile-page */
export function buildProfilePageStructuredData(
  cfg: SiteConfig,
  input: { pathname: string; title: string; description?: string | null } & ProfileFacts,
  profile?: PersonProfile,
): JsonLdObject[] {
  const ids = baseIds();
  const pageId = canonicalAbsolute(input.pathname);
  const person: JsonLdObject = {
    ...buildPersonStructuredData(cfg, profile),
    ...(input.alternateName ? { alternateName: input.alternateName } : {}),
    ...(input.description ? { description: input.description } : {}),
    ...(input.affiliation ? { affiliation: { "@type": "Organization", name: input.affiliation } } : {}),
  };
  const page: JsonLdObject = {
    "@context": "https://schema.org",
    "@type": "ProfilePage",
    "@id": pageId,
    url: pageId,
    name: input.title,
    inLanguage: cfg.lang || "en",
    isPartOf: { "@id": ids.websiteId },
    mainEntity: person,
  };
  return [page, buildWebsiteStructuredData(cfg)];
}

export function buildBlogIndexStructuredData(
  cfg: SiteConfig,
  posts: Array<{ title: string; pathname: string; dateIso?: string | null }>,
  profile?: PersonProfile,
): JsonLdObject[] {
  const ids = baseIds();
  const person = buildPersonStructuredData(cfg, profile);
  const website = buildWebsiteStructuredData(cfg);
  const blog: JsonLdObject = {
    "@context": "https://schema.org",
    "@type": "Blog",
    "@id": canonicalAbsolute("/blog"),
    url: canonicalAbsolute("/blog"),
    name: "Blog",
    description: BLOG_DESCRIPTION,
    inLanguage: cfg.lang || "en",
    isPartOf: { "@id": ids.websiteId },
    author: { "@id": ids.personId },
    blogPost: posts.map((post) => ({
      "@type": "BlogPosting",
      headline: post.title,
      url: canonicalAbsolute(post.pathname),
      ...(post.dateIso ? { datePublished: post.dateIso } : {}),
    })),
  };
  const crumbs = buildBreadcrumbStructuredData([
    { name: "Home", pathname: "/" },
    { name: "Blog", pathname: "/blog" },
  ]);
  return [person, website, blog, crumbs];
}

export function buildBlogPostStructuredData(
  cfg: SiteConfig,
  input: {
    slug: string;
    title: string;
    description: string;
    articleImages?: ArticleImages;
    publishedTime?: string | null;
    modifiedTime?: string | null;
  },
  profile?: PersonProfile,
): JsonLdObject[] {
  const ids = baseIds();
  const pathname = `/blog/${input.slug}`;
  const articleImage = resolvePageImage(cfg, pathname, input.articleImages);
  const person = buildPersonStructuredData(cfg, profile);
  const website = buildWebsiteStructuredData(cfg);
  const article: JsonLdObject = {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    "@id": canonicalAbsolute(pathname),
    url: canonicalAbsolute(pathname),
    headline: input.title,
    description: input.description,
    ...(articleImage ? { image: new URL(articleImage, getMetadataBase()).href } : {}),
    author: { "@id": ids.personId },
    publisher: { "@id": ids.personId },
    mainEntityOfPage: { "@type": "WebPage", "@id": canonicalAbsolute(pathname) },
    ...(input.publishedTime ? { datePublished: input.publishedTime } : {}),
    ...(input.modifiedTime ? { dateModified: input.modifiedTime } : {}),
  };
  const crumbs = buildBreadcrumbStructuredData([
    { name: "Home", pathname: "/" },
    { name: "Blog", pathname: "/blog" },
    { name: input.title, pathname },
  ]);
  return [person, website, article, crumbs];
}

/** Everyone the page lists, in the same order. The owner is a reference to
 * their Person node, and stands in when an entry names no authors. */
function articleAuthors(entry: PublicationStructuredEntry, personId: string) {
  const authors = publicationAuthors(entry);
  if (authors.length === 0) return { "@id": personId };
  return authors.map(({ name, isSelf }) => (isSelf ? { "@id": personId } : { "@type": "Person", name }));
}

export function buildPublicationsStructuredData(
  cfg: SiteConfig,
  input: { title: string; description: string; items?: PublicationStructuredEntry[] },
  profile?: PersonProfile,
): JsonLdObject[] {
  const ids = baseIds();
  const pathname = "/publications";
  const pageId = canonicalAbsolute(pathname);
  const person = buildPersonStructuredData(cfg, profile);
  const website = buildWebsiteStructuredData(cfg);
  const page: JsonLdObject = {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    "@id": pageId,
    url: pageId,
    name: input.title || "Publications",
    description: input.description || cfg.seo.description,
    inLanguage: cfg.lang || "en",
    isPartOf: { "@id": ids.websiteId },
    author: { "@id": ids.personId },
    about: [
      { "@type": "Thing", name: "Research Publications" },
      { "@type": "Thing", name: "Scholarly Articles" },
    ],
  };
  const crumbs = buildBreadcrumbStructuredData([
    { name: "Home", pathname: "/" },
    { name: input.title || "Publications", pathname },
  ]);

  const cleanItems = Array.isArray(input.items)
    ? input.items
      .filter((it) => String(it?.title || "").trim().length > 0)
      .slice(0, 200)
    : [];

  if (cleanItems.length === 0) {
    return [person, website, page, crumbs];
  }

  const itemList: JsonLdObject = {
    "@context": "https://schema.org",
    "@type": "ItemList",
    "@id": `${pageId}#list`,
    name: `${input.title || "Publications"} List`,
    numberOfItems: cleanItems.length,
    itemListElement: cleanItems.map((item, index) => {
      const year = String(item.year || "").trim();
      const datePublished = /^\d{4}$/.test(year) ? `${year}-01-01` : undefined;
      const doiUrl = String(item.doiUrl || "").trim();
      const arxivUrl = String(item.arxivUrl || "").trim();
      const externalUrl = doiUrl || arxivUrl || String(item.url || "").trim();
      const labels = Array.isArray(item.labels)
        ? item.labels.map((s) => String(s || "").trim()).filter(Boolean)
        : [];
      const externalUrls = Array.isArray(item.externalUrls)
        ? Array.from(
            new Set(
              item.externalUrls
                .map((href) => String(href || "").trim())
                .filter((href) => /^https?:\/\//i.test(href)),
            ),
          )
        : [];
      const venue = String(item.venue || "").trim();
      const article: JsonLdObject = {
        "@type": "ScholarlyArticle",
        "@id": `${pageId}#item-${index + 1}`,
        headline: item.title,
        name: item.title,
        author: articleAuthors(item, ids.personId),
        isPartOf: { "@id": pageId },
      };
      if (externalUrl) {
        article.url = externalUrl;
        article.sameAs = externalUrl;
      }
      if (externalUrls.length > 0) {
        article.sameAs = externalUrls.slice(0, 6);
      }
      if (datePublished) {
        article.datePublished = datePublished;
      }
      if (doiUrl) {
        article.identifier = doiUrl;
      }
      if (venue) {
        article.publisher = { "@type": "Organization", name: venue };
      }
      if (labels.length > 0) {
        article.keywords = labels.join(", ");
      }

      return {
        "@type": "ListItem",
        position: index + 1,
        item: article,
      };
    }),
  };

  return [person, website, page, itemList, crumbs];
}

/** For the page of a single paper, such as /publications/<slug>. */
export function buildPublicationPageStructuredData(
  cfg: SiteConfig,
  input: { pathname: string; description?: string | null; publication: PublicationStructuredEntry },
  profile?: PersonProfile,
): JsonLdObject[] {
  const ids = baseIds();
  const pageId = canonicalAbsolute(input.pathname);
  const { title, year, doi } = publicationCitation(input.publication);
  const abstract = input.publication.abstract?.trim();
  const sameAs = publicationLinks(input.publication)
    .filter(isPaperLink)
    .map(({ href }) => href);
  const article: JsonLdObject = {
    "@context": "https://schema.org",
    "@type": "ScholarlyArticle",
    "@id": pageId,
    url: pageId,
    headline: title,
    name: title,
    ...(input.description ? { description: input.description } : {}),
    ...(abstract ? { abstract } : {}),
    author: articleAuthors(input.publication, ids.personId),
    mainEntityOfPage: { "@type": "WebPage", "@id": pageId },
    ...(year ? { datePublished: `${year}-01-01` } : {}),
    ...(doi ? { identifier: `https://doi.org/${doi}` } : {}),
    ...(sameAs.length > 0 ? { sameAs } : {}),
  };
  const crumbs = buildBreadcrumbStructuredData([
    { name: "Home", pathname: "/" },
    { name: "Publications", pathname: "/publications" },
    { name: title, pathname: input.pathname },
  ]);
  return [buildPersonStructuredData(cfg, profile), buildWebsiteStructuredData(cfg), article, crumbs];
}
