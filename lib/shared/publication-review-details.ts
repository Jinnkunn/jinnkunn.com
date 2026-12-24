import matter from "gray-matter";
import { parseComponentEntries } from "../components/parse.ts";
import { SITE_COMPONENT_DEFINITIONS } from "../site-admin/component-registry.ts";
import {
  COURSE_ROW_NAMES, courseDateText, courseRowText, readCourse, type Course, type CourseLink, type CourseRow,
} from "../../packages/content-core/src/course.ts";
import { firstWords, markdownText } from "./markdown-text.ts";
import { todayInHalifax } from "./presentation-time.ts";
import { PAGE_ACCESS_SOURCE } from "./protected-route.ts";
import type { PublicationReview, PublicationSnapshot } from "./publication-snapshot.ts";
import { textChange, type TextChange } from "./text-change.ts";

export type PublicationFieldChange = TextChange & { label: string };
export type PublicationEntryChange = { kind: "added" | "changed" | "deleted"; title: string; fields: PublicationFieldChange[] };
export type PublicationChangeDetails = {
  summary: string;
  fields: PublicationFieldChange[];
  entries: PublicationEntryChange[];
  routes: string[];
  siteWide: boolean;
};

export { PAGE_ACCESS_SOURCE };

const SITE_CONFIG = "filesystem/site-config.json";
/** What the console calls the files that have no title of their own. */
export const SITE_FILE_TITLES: Record<string, string> = {
  "home.json": "Home",
  "now.json": "Now",
  "page-tree.json": "Page order",
  "filesystem/announcements.json": "Announcements",
  [SITE_CONFIG]: "Site settings",
  ...Object.fromEntries(SITE_COMPONENT_DEFINITIONS.map((item) => [item.contentRelPath, item.label])),
};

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

function reviewPageAccessChange(change: PublicationReview["changes"][number]): PublicationReview["changes"][number] {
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
  description: "Description", tags: "Tags", cover: "Cover image", ogImage: "Share image", cvUrl: "CV file",
  period: "Period", category: "Group", role: "Role", affiliation: "Organization", affiliationUrl: "Organization link",
  location: "Location", term: "Term", courseCode: "Course code", courseName: "Course name", courseUrl: "Course link",
  instructor: "Instructor", year: "Year", authors: "Authors", venue: "Venue", url: "Link", doiUrl: "DOI", arxivUrl: "arXiv",
  abstract: "Abstract", slidesUrl: "Slides", posterUrl: "Poster", videoUrl: "Video", externalUrls: "Other links",
  text: "Status", context: "Context", updatedAt: "Updated", at: "Date", links: "Links", compactMdx: "Collapsed content", layout: "Layout",
  scope: "Display scope", routes: "Pages", status: "Status", startsAt: "Starts", endsAt: "Ends", collapsible: "Collapsible",
  initialState: "Initial display", columnBreakAt: "Column break", current: "Current status", history: "History", slugs: "Page order",
  school: "School", courseDetails: "Course details", courseLinks: "Course links", weekNames: "Week names",
  kind: "Kind", topic: "Topic", time: "Time",
  siteName: "Site name", lang: "Language", "seo.title": "SEO title", "seo.description": "SEO description", "seo.favicon": "Favicon",
  "seo.ogImage": "Default share image", "seo.pageOverrides": "SEO page overrides", "integrations.googleAnalyticsId": "Google Analytics ID",
  "appearance.monochrome.enabled": "Monochrome appearance", "appearance.monochrome.scope": "Monochrome scope",
  "appearance.monochrome.desaturateMedia": "Monochrome media", "appearance.monochrome.startsAt": "Monochrome starts",
  "appearance.monochrome.endsAt": "Monochrome ends", "nav.top": "Primary links", "nav.more": "More links",
  "security.contentGithubUsers": "Content GitHub users", "content.sitemapExcludes": "Sitemap excludes",
  "content.sitemapAutoExclude.enabled": "Sitemap automation", "content.sitemapAutoExclude.excludeSections": "Sitemap sections",
  "content.sitemapAutoExclude.maxDepthBySection": "Sitemap max depth",
};
/** Stored words, as the editors call them. */
const VALUE_LABELS: Record<string, Record<string, string>> = {
  category: { recent: "Recent", passed: "Past" },
  status: { draft: "Hidden", published: "Visible", archived: "Archived" },
  scope: { "all-public": "All public pages", home: "Home only", paths: "Selected paths" },
  layout: { prose: "Single flexible flow", columns: "Two columns" },
  initialState: { "route-aware": "Expanded on home, compact elsewhere", expanded: "Always expanded", compact: "Always compact" },
  lang: { en: "English", zh: "Chinese", "en-CA": "English (Canada)" },
};
/** "ogImageAlt" and "content.homePageId" are read as "Og image alt" and "Content home page id". */
function fieldLabel(key: string) {
  const words = key.replace(/[._-]+/g, " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  return FIELD_LABELS[key] ?? `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}
/** Names the field of a problem, unless its message does, or it is the text itself. */
export function problemText({ field, message }: { field: string; message: string }) {
  const label = FIELD_LABELS[field];
  return !label || label === "Content" || message.toLowerCase().includes(label.toLowerCase()) ? message : `${label}: ${message}`;
}
const IGNORED_FIELDS = new Set(["entryId", "id", "slug", "schemaVersion", "version", "updatedAt"]);
type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row => Boolean(value) && typeof value === "object" && !Array.isArray(value) && !(value instanceof Date);
/** YAML reads a date without quotes as midnight in Greenwich. */
const dateText = (value: Date) => value.toJSON()?.replace(/T00:00:00\.000Z$/, "") ?? "";
/** The words of a value, one line for each part of it. */
function valueText(value: unknown, key = ""): string {
  if (value === null || value === undefined || value === "") return "";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (value instanceof Date) return dateText(value);
  if (Array.isArray(value)) return value.map((item) => valueText(item, key)).join(value.some(isRow) ? "\n" : ", ");
  if (!isRow(value)) return VALUE_LABELS[key.split(".").at(-1)!]?.[String(value)] ?? String(value);
  const address = value.href || value.url;
  if (value.label && address) return `${value.label} (${address})${value.enabled === false ? " · hidden" : ""}`;
  return Object.entries(value).map(([name, item]) => [fieldLabel(name), valueText(item, name)]).filter(([, text]) => text)
    .map(([label, text]) => `${label}: ${text}`).join("\n");
}
/** The same for the same content, whatever the order of its keys and the quotes around it. */
function fingerprint(value: unknown): string {
  if (value === null || value === undefined || value === "") return "";
  if (value instanceof Date) return JSON.stringify(dateText(value));
  if (Array.isArray(value)) return value.length ? `[${value.map(fingerprint).join()}]` : "";
  if (!isRow(value)) return JSON.stringify(String(value));
  const parts = Object.keys(value).sort().map((key) => [key, fingerprint(value[key])]).filter(([, text]) => text);
  return parts.length ? `{${parts.map((part) => part.join(":")).join()}}` : "";
}
function fieldChanges(before: Row, after: Row): PublicationFieldChange[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((key) => !IGNORED_FIELDS.has(key) && fingerprint(before[key]) !== fingerprint(after[key]))
    .flatMap((key) => {
      const change = textChange(valueText(before[key], key), valueText(after[key], key));
      return change ? [{ label: fieldLabel(key), ...change }] : [];
    });
}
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
    const natural = naturalIdentity(after[next]);
    const matches = same.length || !natural ? same : candidates.filter((old) =>
      (!before[old].entryId || !after[next].entryId) && naturalIdentity(before[old]) === natural);
    const unique = unmatched.filter((index) => identity(after[index]) === key).length === 1;
    const old = matches.length === 1 && unique ? matches[0] : undefined;
    if (old !== undefined) { remaining.delete(old); pairs.push({ old, next }); }
    report(old === undefined ? "added" : "changed", old === undefined ? undefined : before[old], after[next]);
  }
  for (const old of remaining) report("deleted", before[old]);
  const order = pairs.sort((a, b) => a.next - b.next).map((pair) => pair.old);
  return { entries, reordered: order.some((old, index) => index > 0 && old < order[index - 1]) };
}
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
/** One field for every setting, so that a change does not bring its neighbours along. */
function settingFields(value: Row, prefix = ""): Row {
  return Object.assign({}, ...Object.entries(value).map(([name, item]) => {
    const key = `${prefix}${name}`;
    return isRow(item) && !FIELD_LABELS[key] ? settingFields(item, `${key}.`) : { [key]: item };
  }));
}
function documentFields(path: string, source: string): Row {
  if (!source) return {};
  if (path === "page-tree.json") return { slugs: ((JSON.parse(source).slugs ?? []) as string[]).map((slug) => `/${slug}`).join("\n") };
  if (path.endsWith(".json")) return path === SITE_CONFIG ? settingFields(JSON.parse(source)) : JSON.parse(source) as Row;
  const { data: { draft, ...data }, content } = matter(source);
  return { ...data, visibility: draft === true ? "Hidden" : "Visible", body: content };
}
/** Statuses are saved with a time, but written for a day. */
function savedDay(value: unknown) {
  const time = typeof value === "string" && value.includes("T") ? Date.parse(value) : NaN;
  return Number.isNaN(time) ? value : todayInHalifax(time);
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
        { text: previous.text, context: previous.context, location: previous.location, date: savedDay(previous.updatedAt), links: before.links },
        { text: next.text, context: next.context, location: next.location, date: savedDay(next.updatedAt), links: after.links },
      );
      const history = (document: Row, current: Row) => ((document.updates || []) as Row[])
        .filter((item) => item.text !== current.text || item.at !== current.updatedAt).map((item) => ({ ...item, at: savedDay(item.at) }));
      details.entries = entryChanges(history(before, previous), history(after, next)).entries;
      const rows = details.entries.length;
      details.summary = [...details.fields.map((field) => field.label), rows ? `${rows} history ${rows === 1 ? "change" : "changes"}` : ""].filter(Boolean).join(", ") || "Status updated";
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
      // What goes away cannot be seen any more, however it was set.
      if (!change.after) delete before.visibility;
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
/** A change as the window that publishes it shows it. */
export function presentPublicationChange(change: PublicationReview["changes"][number], current: PublicationSnapshot, baseline: PublicationSnapshot): PublicationReview["changes"][number] {
  if (change.path === PAGE_ACCESS_SOURCE) return reviewPageAccessChange(change);
  return { ...change, title: SITE_FILE_TITLES[change.path] ?? change.title, details: describePublicationChange(change, current, baseline) };
}
