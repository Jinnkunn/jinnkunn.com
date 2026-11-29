export type NewDocumentKind = "posts" | "pages";
export type NewDocument = {
  kind: NewDocumentKind; title: string; slug: string; body: string;
  description: string; date: string; initialDate: string; visible: boolean;
};

export function emptyNewDocument(kind: NewDocumentKind, date: string): NewDocument {
  return { kind, title: "", slug: "", body: "", description: "", date, initialDate: date, visible: false };
}

export function hasNewDocumentEdits(form: NewDocument) {
  return [form.title, form.slug, form.body, form.description].some(field => field.trim() !== "") ||
    form.visible || form.date !== form.initialDate;
}

export function isNewDocument(value: unknown): value is NewDocument {
  if (!value || typeof value !== "object") return false;
  const form = value as Record<string, unknown>;
  return (form.kind === "posts" || form.kind === "pages") && typeof form.visible === "boolean" &&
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
