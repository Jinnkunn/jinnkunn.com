// When each public page of a publication last changed.
//
// The publisher stores this beside the search index in the publication's
// baseline document, as `sitemap`, and the sitemaps read it at request time.
// The search index says which pages a publication has; this says how old they
// are.
//
// A build dates a page by its files (`scripts/build/prebuild.mjs`). Only a
// publisher that first gave those files the times their texts were saved
// (`datePublishedFiles`) may store what the build then found: files that were
// only just written would date every page by the publication itself.

export type PublicationPageDates = {
  version: 1;
  /** The publication these dates belong to. */
  snapshotSha: string;
  /** Route to ISO time. A page that nothing dates is left out. */
  lastmod: Record<string, string>;
};

const SNAPSHOT_SHA = /^[a-f0-9]{64}$/;

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Milliseconds, or 0 for no date. The time 0 itself is how an undated file is marked. */
function dateMs(value: unknown): number {
  if (typeof value !== "string" || !value.trim()) return 0;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

/**
 * The dates of the pages a sitemap may list, out of the rows that the build
 * wrote to `content/generated/content-routes.json`. Drafts and pages behind a
 * password are left out, as they are left out of the sitemaps.
 */
export function publicationPageDates(snapshot: { sha: string }, contentRoutes: unknown): PublicationPageDates {
  if (!SNAPSHOT_SHA.test(String(snapshot?.sha || "")) || !Array.isArray(contentRoutes)) {
    throw new Error("Invalid published page dates.");
  }
  const lastmod: Record<string, string> = {};
  // Where two rows share an address, the sitemaps list the first public one.
  const seen = new Set<string>();
  for (const row of contentRoutes) {
    if (!isObject(row) || row.draft || row.protected) continue;
    const routePath = typeof row.routePath === "string" ? row.routePath.trim() : "";
    if (!routePath.startsWith("/") || seen.has(routePath)) continue;
    seen.add(routePath);
    const ms = dateMs(row.lastmod);
    if (ms) lastmod[routePath] = new Date(ms).toISOString();
  }
  return { version: 1, snapshotSha: snapshot.sha, lastmod };
}

/**
 * Route to milliseconds, or null when the publication stores no dates of its
 * own: an older publisher made it, or the dates are those of other content.
 * Its pages then have no date on record.
 */
export function readPublicationPageDates(value: unknown, snapshotSha: string): Map<string, number> | null {
  if (!isObject(value) || value.version !== 1 || value.snapshotSha !== snapshotSha || !isObject(value.lastmod)) {
    return null;
  }
  const dates = new Map<string, number>();
  for (const [routePath, lastmod] of Object.entries(value.lastmod)) {
    const ms = dateMs(lastmod);
    if (ms) dates.set(routePath, ms);
  }
  return dates;
}
