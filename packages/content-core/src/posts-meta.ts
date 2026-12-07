// Pure frontmatter parsing for MDX posts. No IO, no path aliases, so it can
// be unit-tested directly via `node --test`.

import matter from "gray-matter";

import type { PostEntry, PostFrontmatter } from "./posts-types.ts";
import { extractDescriptionFromBody } from "./mdx-description.ts";

const WORDS_PER_MINUTE = 220;

function toIsoDate(value: string): string | null {
  const t = Date.parse(value);
  if (!Number.isFinite(t)) return null;
  const d = new Date(t);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

/** The site's one long-form date format ("January 5, 2026"). Exported
 * because page-view renders the same "last updated" fact as post-view and
 * used to leak the raw ISO string instead; every long date on the site
 * should come through here so /chen, /yiling and the publications notes
 * read like the blog does. `iso` may be a bare "YYYY-MM-DD" or a full
 * timestamp — both are read in UTC so the rendered day never shifts with
 * the build machine's timezone. */
export function formatLongDate(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  const d = new Date(t);
  return d.toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

function countWordsInMdxBody(body: string): number {
  const text = body
    // Drop fenced code blocks entirely; they distort reading speed.
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/~~~[\s\S]*?~~~/g, " ")
    // Drop inline code.
    .replace(/`[^`]*`/g, " ")
    // Drop JSX-ish tags.
    .replace(/<[^>]+>/g, " ")
    // Drop markdown link syntax but keep the visible label.
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, " ")
    // Strip markdown markers.
    .replace(/[#>*_~`|-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return 0;
  return text.split(/\s+/).length;
}

function coerceStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.trim()) out.push(item.trim());
  }
  return out;
}

function validateFrontmatter(data: Record<string, unknown>, allowIncomplete = false): PostFrontmatter {
  const title = typeof data.title === "string" ? data.title.trim() : "";
  if (!title && !allowIncomplete) throw new Error("post: frontmatter.title is required");
  const dateRaw = data.date;
  const dateStr =
    typeof dateRaw === "string"
      ? dateRaw
      : dateRaw instanceof Date && Number.isFinite(dateRaw.getTime())
        ? dateRaw.toISOString()
        : "";
  if (!dateStr && !allowIncomplete) throw new Error(`post: frontmatter.date is required (${title})`);
  const iso = toIsoDate(dateStr);
  if (!iso && !allowIncomplete) throw new Error(`post: frontmatter.date is unparsable (${title}): ${dateStr}`);
  return {
    title,
    date: iso || "",
    description: typeof data.description === "string" ? data.description : undefined,
    draft: Boolean(data.draft),
    tags: coerceStringArray(data.tags),
    cover: typeof data.cover === "string" ? data.cover : undefined,
    ogImage: typeof data.ogImage === "string" ? data.ogImage : undefined,
  };
}

export function parsePostFile(
  slug: string,
  source: string,
  options: { allowIncomplete?: boolean } = {},
): { frontmatter: PostFrontmatter; body: string; entry: PostEntry } {
  const parsed = matter(source, {});
  const frontmatter = validateFrontmatter(parsed.data as Record<string, unknown>, options.allowIncomplete);
  const body = String(parsed.content || "");
  const wordCount = countWordsInMdxBody(body);
  const readingMinutes = wordCount > 0 ? Math.max(1, Math.round(wordCount / WORDS_PER_MINUTE)) : 0;
  const description = extractDescriptionFromBody(body, frontmatter.description);
  const entry: PostEntry = {
    slug,
    href: `/blog/${slug}`,
    title: frontmatter.title,
    dateIso: frontmatter.date,
    dateText: formatLongDate(frontmatter.date),
    description,
    draft: Boolean(frontmatter.draft),
    tags: frontmatter.tags ?? [],
    wordCount,
    readingMinutes,
  };
  return { frontmatter, body, entry };
}
