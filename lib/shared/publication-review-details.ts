import matter from "gray-matter";
import { parseComponentEntries } from "../components/parse.ts";
import { SITE_COMPONENT_DEFINITIONS } from "../site-admin/component-registry.ts";
import {
  courseDateText, courseRowText, readCourse, type Course, type CourseLink, type CourseRow,
} from "../../packages/content-core/src/course.ts";
import { firstWords, markdownText } from "./markdown-text.ts";
import type { PublicationReview, PublicationSnapshot } from "./publication-snapshot.ts";

export type PublicationFieldChange = { label: string; before: string; after: string };
export type PublicationEntryChange = { kind: "added" | "changed" | "deleted"; title: string; fields: PublicationFieldChange[] };
export type PublicationChangeDetails = {
  summary: string;
  fields: PublicationFieldChange[];
  entries: PublicationEntryChange[];
  routes: string[];
  siteWide: boolean;
};

export { PAGE_ACCESS_SOURCE } from "./protected-route.ts";

type AccessRule = {
  id: string;
  path: string;
  auth: string;
  mode: string;
  token: string;
};

function readAccessRules(source: string): AccessRule[] {
  try {
    const rows: unknown = JSON.parse(source || "[]");
    if (!Array.isArray(rows)) return [];
    return rows.flatMap((row) => typeof row?.path === "string" ? [{
      id: typeof row.id === "string" ? row.id : row.path,
      path: row.path,
      auth: row.auth === "github" ? "GitHub sign-in" : "Password",
      mode: row.mode === "exact" ? "exact" : "prefix",
      token: typeof row.token === "string" ? row.token : "",
    }] : []);
  } catch {
    return [];
  }
}

export function reviewPageAccessChange(change: PublicationReview["changes"][number]): PublicationReview["changes"][number] {
  const before = readAccessRules(change.before);
  const after = readAccessRules(change.after);
  const oldRules = new Map(before.map((row) => [row.id, row]));
  const newRules = new Map(after.map((row) => [row.id, row]));
  const routes = new Set<string>();
  const entries: PublicationEntryChange[] = [];
  for (const id of new Set([...oldRules.keys(), ...newRules.keys()])) {
    const old = oldRules.get(id);
    const next = newRules.get(id);
    const path = next?.path ?? old?.path ?? "";
    const fields = fieldChanges(
      old ? { Path: old.path, Access: old.auth, Mode: old.mode } : {},
      next ? { Path: next.path, Access: next.auth, Mode: next.mode } : {},
    );
    if (old?.auth === "Password" && next?.auth === "Password" && old.token !== next.token) {
      fields.push({ label: "Password", before: "Set", after: "Updated" });
    }
    if (!fields.length) continue;
    routes.add(path);
    entries.push({ kind: old ? next ? "changed" : "deleted" : "added", title: path, fields });
  }
  const safeSource = (rows: AccessRule[]) => JSON.stringify(rows.map(({ path, auth, mode }) => ({ path, auth, mode })), null, 2);
  return {
    ...change,
    title: "Page access",
    before: change.before ? safeSource(before) : "",
    after: change.after ? safeSource(after) : "",
    details: { summary: "Access rules changed", fields: [], entries, routes: [...routes], siteWide: false },
  };
}

const FIELD_LABELS: Record<string, string> = {
  title: "Title", bodyMdx: "Content", body: "Content", date: "Date", dateIso: "Date",
  description: "Description", draft: "Hidden", tags: "Tags", cover: "Cover image", ogImage: "Share image", cvUrl: "CV file",
  period: "Period", category: "Group", role: "Role", affiliation: "Organization", affiliationUrl: "Organization link",
  location: "Location", term: "Term", courseCode: "Course code", courseName: "Course name", courseUrl: "Course link",
  instructor: "Instructor", year: "Year", authors: "Authors", venue: "Venue", url: "Link", doiUrl: "DOI", arxivUrl: "arXiv",
  abstract: "Abstract", slidesUrl: "Slides", posterUrl: "Poster", videoUrl: "Video", externalUrls: "Other links",
  text: "Status", context: "Context", updatedAt: "Updated", at: "Date", links: "Links", compactMdx: "Collapsed content", layout: "Layout",
  scope: "Display scope", routes: "Pages", status: "Status", startsAt: "Starts", endsAt: "Ends", collapsible: "Collapsible",
  initialState: "Initial display", current: "Current status", history: "History", order: "Page order",
  school: "School", courseDetails: "Course details", courseLinks: "Course links", weekNames: "Week names",
  kind: "Kind", topic: "Topic", time: "Time",
};
const IGNORED_FIELDS = new Set(["entryId", "id", "slug", "schemaVersion", "version", "updatedAt"]);
function readable(value: unknown): string {
  if (value === null || value === undefined || value === "") return "";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) return value.map(readable).join(", ");
  if (typeof value === "object") return Object.entries(value).map(([key, item]) => `${FIELD_LABELS[key] || key}: ${readable(item)}`).join("\n");
  return String(value).replace(/<[^>]+>/g, "").replace(/!\[([^\]]*)\]\(([^)]+)\)/g, "Image: $1 ($2)")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)").replace(/^#{1,6}\s+/gm, "").trim();
}
function fieldChanges(before: Record<string, unknown>, after: Record<string, unknown>): PublicationFieldChange[] {
  const comparable = (value: unknown) => value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0) ? "" : JSON.stringify(value);
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((key) => !IGNORED_FIELDS.has(key) && comparable(before[key] ?? "") !== comparable(after[key] ?? ""))
    .map((key) => ({ label: FIELD_LABELS[key] || key.replace(/([A-Z])/g, " $1"), before: readable(before[key]), after: readable(after[key]) }));
}
type Row = Record<string, unknown>;
/** News has no titles, and a day can have several entries: the first words tell them apart. */
export function newsTitle(date: unknown, body: unknown) {
  return [date, firstWords(markdownText(String(body || ""))) || "Untitled update"].filter(Boolean).join(" · ");
}
function rowTitle(row: Row) { return String(row.title || row.courseName || row.courseCode || row.role || (row.dateIso && newsTitle(row.dateIso, row.body)) || row.text || "Entry"); }
function naturalIdentity(row: Row) { return String(row.courseCode || (row.role ? `${row.role}|${row.affiliation || ""}` : row.title || row.topic || row.dateIso || "")); }
function identity(row: Row) { return String(row.entryId || row.id || naturalIdentity(row)); }
function rowFingerprint(row: Row) { return JSON.stringify(Object.fromEntries(Object.entries(row).filter(([key]) => key !== "entryId" && key !== "id"))); }
function describeRow(row: Row) { return { title: rowTitle(row), fields: row }; }
function entryChanges(before: Row[], after: Row[], describe = describeRow) {
  const remaining = new Set(before.map((_, index) => index));
  const pairs: { old: number; next: number }[] = [];
  const unmatched: number[] = [];
  // Match unchanged rows before identities: legacy News can share dates.
  for (let next = 0; next < after.length; next++) {
    const exact = [...remaining].find((old) => rowFingerprint(before[old]) === rowFingerprint(after[next]));
    if (exact !== undefined) { remaining.delete(exact); pairs.push({ old: exact, next }); }
    else unmatched.push(next);
  }
  const entries: PublicationEntryChange[] = [];
  function report(kind: PublicationEntryChange["kind"], old?: Row, next?: Row) {
    const [from, to] = [old, next].map((row) => row && describe(row));
    const fields = fieldChanges(from?.fields ?? {}, to?.fields ?? {});
    if (fields.length || kind !== "changed") entries.push({ kind, title: (to ?? from)!.title, fields });
  }
  for (const next of unmatched) {
    const key = identity(after[next]);
    const candidates = key ? [...remaining] : [];
    const same = candidates.filter((old) => identity(before[old]) === key);
    const matches = same.length ? same : candidates.filter((old) =>
      (!before[old].entryId || !after[next].entryId) && naturalIdentity(before[old]) === naturalIdentity(after[next]));
    const unique = unmatched.filter((index) => identity(after[index]) === key).length === 1;
    const old = matches.length === 1 && unique ? matches[0] : undefined;
    if (old !== undefined) { remaining.delete(old); pairs.push({ old, next }); }
    report(old === undefined ? "added" : "changed", old === undefined ? undefined : before[old], after[next]);
  }
  for (const old of remaining) report("deleted", before[old]);
  const order = pairs.sort((a, b) => a.next - b.next).map((pair) => pair.old);
  return { entries, reordered: order.some((old, index) => index > 0 && old < order[index - 1]) };
}
const COURSE_ROW_NAMES: Record<CourseRow["kind"], string> = { class: "Class", deadline: "Deadline", exam: "Exam", off: "No class" };
const linkList = (links: CourseLink[]) => links.map(({ label, url }) => `[${label}](${url})`).join("\n");
function courseFields(course: Course | null): Row {
  return course ? {
    courseCode: course.code, term: course.term, school: course.school,
    courseDetails: course.details.map(({ label, text }) => `${label}: ${text}`).join("\n"),
    courseLinks: linkList(course.links),
    weekNames: course.weeks.map(({ starts, name }) => `${courseDateText(starts)}: ${name}`).join("\n"),
  } : {};
}
/** Known by its day while its topic changes, and by its topic when it moves to another day. */
function courseRows(course: Course | null): Row[] {
  return (course?.schedule ?? []).map((row) => ({ ...row, id: `${row.date} ${row.kind}` }));
}
function describeCourseRow(row: Row) {
  const { date, kind, topic, time, links } = row as CourseRow;
  const day = courseDateText(date) || "No date";
  return {
    title: `${day}: ${courseRowText({ kind, topic, time })}`,
    fields: { date: day, kind: COURSE_ROW_NAMES[kind], topic, time, links: linkList(links) },
  };
}
function documentFields(path: string, source: string): Row {
  if (!source) return {};
  if (path.endsWith(".json")) return JSON.parse(source) as Row;
  const parsed = matter(source);
  return { ...parsed.data, body: parsed.content };
}
function routeFor(path: string) {
  if (path === "home.json") return "/";
  if (path === "now.json") return "/now";
  if (path.startsWith("pages/")) return `/${path.slice(6, -4)}`;
  if (path.startsWith("posts/")) return `/blog/${path.slice(6, -4)}`;
  return "";
}
export function describePublicationChange(change: PublicationReview["changes"][number], current: PublicationSnapshot, baseline: PublicationSnapshot): PublicationChangeDetails {
  const details: PublicationChangeDetails = { summary: "", fields: [], entries: [], routes: [], siteWide: change.path.startsWith("filesystem/") };
  const definition = SITE_COMPONENT_DEFINITIONS.find((item) => change.path === item.sourcePath.replace(/^content\//, ""));
  try {
    const before = documentFields(change.path, change.before);
    const after = documentFields(change.path, change.after);
    if (change.path === "now.json") {
      const previous = (before.current || {}) as Row;
      const next = (after.current || {}) as Row;
      details.fields = fieldChanges(
        { text: previous.text, context: previous.context, location: previous.location, date: previous.updatedAt, links: before.links },
        { text: next.text, context: next.context, location: next.location, date: next.updatedAt, links: after.links },
      );
      const history = (document: Row, current: Row) => ((document.updates || []) as Row[]).filter((item) => item.text !== current.text || item.at !== current.updatedAt);
      details.entries = entryChanges(history(before, previous), history(after, next)).entries;
      details.summary = [...details.fields.map((field) => field.label), details.entries.length ? `${details.entries.length} history changes` : ""].filter(Boolean).join(", ") || "Status updated";
    } else if (definition || change.path === "filesystem/announcements.json") {
      const oldRows = definition ? parseComponentEntries(definition.name, change.before).entries : (before.items || []);
      const nextRows = definition ? parseComponentEntries(definition.name, change.after).entries : (after.items || []);
      const rows = entryChanges(oldRows as unknown as Row[], nextRows as unknown as Row[]);
      details.entries = rows.entries;
      const counts = ["added", "changed", "deleted"].map((kind) => {
        const count = rows.entries.filter((item) => item.kind === kind).length;
        return count ? `${count} ${kind}` : "";
      }).filter(Boolean);
      details.summary = [...counts, rows.reordered ? "Order changed" : ""].filter(Boolean).join(" · ") || "Layout or grouping changed";
      if (definition) details.routes.push(definition.primaryRoute);
    } else {
      const [old, next] = [before, after].map(({ course, ...fields }) => ({ fields, course: readCourse(course) }));
      details.fields = fieldChanges({ ...old.fields, ...courseFields(old.course) }, { ...next.fields, ...courseFields(next.course) });
      details.entries = entryChanges(courseRows(old.course), courseRows(next.course), describeCourseRow).entries;
      const rows = details.entries.length;
      details.summary = [...details.fields.map((field) => field.label), rows ? `${rows} schedule ${rows === 1 ? "change" : "changes"}` : ""]
        .filter(Boolean).join(", ") || "Content changed";
    }
  } catch { details.summary = "Advanced source changed"; }
  for (const path of [change.path, change.oldPath]) {
    const route = routeFor(path);
    if (route) details.routes.push(route);
    if (path.startsWith("posts/")) details.routes.push("/blog");
  }
  if (definition) {
    for (const sources of [baseline.sources, current.sources]) for (const [path, source] of Object.entries(sources)) {
      const route = routeFor(path);
      if (!route) continue;
      const body = path === "home.json" ? (() => { try { return String(JSON.parse(source).bodyMdx || ""); } catch { return ""; } })() : source;
      if (new RegExp(`<${definition.embedTag}\\b`).test(body) ||
          (["works", "teaching"].includes(definition.name) && /<BioExperienceBlock\b/.test(body))) details.routes.push(route);
    }
  }
  // BIO also reads the featured papers through its page presenter, not MDX.
  if ((definition?.name === "publications" || change.path === "pages/publications.mdx" || change.oldPath === "pages/publications.mdx") &&
      (current.sources["pages/bio.mdx"] || baseline.sources["pages/bio.mdx"])) details.routes.push("/bio");
  details.routes = [...new Set(details.routes)].sort();
  return details;
}
