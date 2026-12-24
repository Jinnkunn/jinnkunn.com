// Pure frontmatter parsing for MDX pages. No IO, no path aliases.

import matter from "gray-matter";

import { readCourse } from "./course.ts";
import type { PageEntry, PageFrontmatter } from "./pages-types.ts";
import { extractDescriptionFromBody } from "./mdx-description.ts";

const WORDS_PER_MINUTE = 220;

function toIsoDate(value: string): string | null {
  const t = Date.parse(value);
  if (!Number.isFinite(t)) return null;
  return new Date(t).toISOString().slice(0, 10);
}

function countWordsInMdxBody(body: string): number {
  const text = body
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/~~~[\s\S]*?~~~/g, " ")
    .replace(/`[^`]*`/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, " ")
    .replace(/[#>*_~`|-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return 0;
  return text.split(/\s+/).length;
}

function validateFrontmatter(data: Record<string, unknown>, allowIncomplete = false): PageFrontmatter {
  const title = typeof data.title === "string" ? data.title.trim() : "";
  if (!title && !allowIncomplete) throw new Error("page: frontmatter.title is required");
  let updated: string | undefined;
  const rawUpdated = data.updated;
  if (typeof rawUpdated === "string" && rawUpdated.trim()) {
    const iso = toIsoDate(rawUpdated);
    if (!iso && !allowIncomplete) throw new Error(`page: frontmatter.updated is unparsable (${title}): ${rawUpdated}`);
    updated = iso || undefined;
  } else if (rawUpdated instanceof Date && Number.isFinite(rawUpdated.getTime())) {
    updated = rawUpdated.toISOString().slice(0, 10);
  }
  const course = readCourse(data.course);
  return {
    title,
    description: typeof data.description === "string" ? data.description : undefined,
    draft: Boolean(data.draft),
    updated,
    ...(course && { course }),
  };
}

export function parsePageFile(
  slug: string,
  source: string,
  options: { allowIncomplete?: boolean } = {},
): { frontmatter: PageFrontmatter; body: string; entry: PageEntry } {
  const parsed = matter(source, {});
  const frontmatter = validateFrontmatter(parsed.data as Record<string, unknown>, options.allowIncomplete);
  const body = String(parsed.content || "");
  const wordCount = countWordsInMdxBody(body);
  const readingMinutes = wordCount > 0 ? Math.max(1, Math.round(wordCount / WORDS_PER_MINUTE)) : 0;
  const description = extractDescriptionFromBody(body, frontmatter.description);
  const entry: PageEntry = {
    slug,
    href: `/pages/${slug}`,
    title: frontmatter.title,
    description,
    updatedIso: frontmatter.updated ?? null,
    draft: Boolean(frontmatter.draft),
    wordCount,
    readingMinutes,
    ...(frontmatter.course && { course: frontmatter.course }),
  };
  return { frontmatter, body, entry };
}
