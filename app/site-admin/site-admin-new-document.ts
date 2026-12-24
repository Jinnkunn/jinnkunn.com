import { courseSlug, type Course } from "@jinnkunn/content-core/course";
import { EMPTY_COURSE } from "./site-admin-course-model.ts";
import { formFromEditablePayload, frontmatterString, sourceForEditedContent } from "./site-admin-document-model.ts";

/** A course is stored as a page. */
export type NewDocumentKind = "posts" | "pages" | "courses";
export type NewDocument = {
  kind: NewDocumentKind; title: string; slug: string; body: string;
  description: string; date: string; initialDate: string; visible: boolean;
  /** Only filled in for a course. */
  course?: Pick<Course, "code" | "term" | "school">;
};

export function emptyNewDocument(kind: NewDocumentKind, date: string): NewDocument {
  return { kind, title: "", slug: "", body: "", description: "", date, initialDate: date, visible: false };
}

export function hasNewDocumentEdits(form: NewDocument) {
  return [form.title, form.slug, form.body, form.description].some(field => field.trim() !== "") ||
    form.visible || form.date !== form.initialDate || Boolean(form.course?.code.trim() || form.course?.term);
}

export function isNewDocument(value: unknown): value is NewDocument {
  if (!value || typeof value !== "object") return false;
  const form = value as Record<string, unknown>;
  return ["posts", "pages", "courses"].includes(form.kind as string) && typeof form.visible === "boolean" &&
    ["title", "slug", "body", "description", "date", "initialDate"].every((key) => typeof form[key] === "string");
}

export function slugFromTitle(value: string, kind: NewDocumentKind = "posts") {
  const title = value.trim().normalize("NFKC");
  if (!title) return "";
  const ascii = title.toLowerCase().replace(/['"]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (ascii && [...title].every(char => char.codePointAt(0)! < 128)) return ascii.slice(0, 80).replace(/-+$/, "");
  // Public routes accept ASCII slugs. Retain Latin words and distinguish non-Latin titles.
  let hash = 2166136261;
  for (const char of title) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619);
  return `${ascii.slice(0, 68) || (kind === "posts" ? "post" : "page")}-${(hash >>> 0).toString(36)}`;
}

/** The address it gets, or nothing while something for it is missing. */
export function newDocumentSlug(form: NewDocument): string {
  return form.slug.trim() || (form.kind === "courses"
    ? courseSlug(form.course?.code ?? "", form.course?.term ?? "")
    : slugFromTitle(form.title, form.kind));
}

export function sourceForNewContent(form: NewDocument, today: string): string {
  const source = [
    "---",
    `title: ${frontmatterString(form.title.trim() || (form.kind === "posts" ? "Untitled Post" : "Untitled Page"))}`,
    ...(form.kind === "posts" ? [`date: ${form.date || today}`] : []),
    `description: ${frontmatterString(form.description)}`,
    `draft: ${form.visible ? "false" : "true"}`,
    "---",
    "",
    form.body,
    "",
  ].join("\n");
  if (form.kind !== "courses") return source;
  return sourceForEditedContent("pages", { ...formFromEditablePayload("pages", "", { source }), course: { ...EMPTY_COURSE, ...form.course } });
}
