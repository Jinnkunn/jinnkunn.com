import { nextPresentationBoundary, presentationTimestamp } from "./presentation-time.ts";

export type AnnouncementStatus = "draft" | "published" | "archived";
export type AnnouncementScope = "home" | "all-public" | "paths";
export type AnnouncementLayout = "prose" | "columns";
export type AnnouncementInitialState = "route-aware" | "expanded" | "compact";

export type SiteAnnouncement = {
  id: string;
  title: string;
  status: AnnouncementStatus;
  scope: AnnouncementScope;
  routes: string[];
  layout: AnnouncementLayout;
  initialState: AnnouncementInitialState;
  collapsible: boolean;
  compactMdx: string;
  bodyMdx: string;
  columnBreakAt?: number;
  columnNames?: [string, string];
  startsAt: string;
  endsAt: string;
  updatedAt: string;
};

export type AnnouncementsDocument = {
  version: 1;
  items: SiteAnnouncement[];
};

export function announcementVisibleOnRoute(announcement: Pick<SiteAnnouncement, "scope" | "routes">, pathname: string): boolean {
  if (announcement.scope === "home") return pathname === "/";
  if (announcement.scope === "paths") return announcement.routes.some((route) => {
    const normalized = route === "/" ? "/" : route.replace(/\/+$/, "");
    return normalized === "/" ? pathname === "/" : pathname === normalized || pathname.startsWith(`${normalized}/`);
  });
  return true;
}

export function announcementInitiallyExpanded(announcement: Pick<SiteAnnouncement, "initialState">, isHome: boolean): boolean {
  if (announcement.initialState === "expanded") return true;
  if (announcement.initialState === "compact") return false;
  return isHome;
}

export function announcementProblems(announcement: SiteAnnouncement): { field: string; message: string }[] {
  const issues: { field: string; message: string }[] = [];
  if (!announcement.title.trim()) issues.push({ field: "title", message: "Add an announcement title." });
  if (announcement.status === "published" && !announcementHasBody(announcement)) issues.push({ field: "bodyMdx", message: "Add expanded content before making the announcement visible." });
  if (announcement.scope === "paths" && (!announcement.routes.length || announcement.routes.some((route) => !/^\/(?!\/)[^?#\s]*$/.test(route)))) issues.push({ field: "routes", message: "Choose valid site paths for this announcement." });
  for (const field of ["startsAt", "endsAt"] as const) {
    const date = announcement[field];
    const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(date);
    if (date && (dateOnly ? !Number.isFinite(Date.parse(`${date}T00:00:00Z`)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date : !/^\d{4}-\d{2}-\d{2}T/.test(date) || !Number.isFinite(Date.parse(date)))) issues.push({ field, message: "Choose a valid date." });
  }
  const start = presentationTimestamp(announcement.startsAt);
  const end = presentationTimestamp(announcement.endsAt, true);
  if (start !== null && end !== null && end < start) issues.push({ field: "endsAt", message: "End date must not be before the start date." });
  return issues;
}

const CURRENT_ANNOUNCEMENT: SiteAnnouncement = {
  id: "shigatse-gyirong-2026",
  title: "Shigatse · Gyirong remembrance",
  status: "published",
  scope: "all-public",
  routes: [],
  layout: "columns",
  initialState: "route-aware",
  collapsible: true,
  compactMdx:
    "Shigatse · Gyirong / 日喀则 · 吉隆\n\n[Latest Updates](https://so.news.cn/?lang=en#search/0/Gyirong/1/) · [最新消息](https://so.news.cn/#search/0/%E6%97%A5%E5%96%80%E5%88%99/1/0)",
  bodyMdx: `## Shigatse · Gyirong

### In memory of those who lost their lives in the Gyirong mudslide.

On August 26, 2026, a mudslide struck the Gyirong Port area in Gyirong County, Shigatse.

May those who lost their lives rest in peace. May those still missing return safely. May the search and rescue proceed safely, and may everyone taking part return home safe.

Our thoughts are also with those who work and serve at Gyirong Port, and with everyone affected by the disaster and their families.

Rescue efforts are ongoing. Please refer to official updates for the latest information.

[Latest Updates](https://so.news.cn/?lang=en#search/0/Gyirong/1/)

---

## 日喀则 · 吉隆

### 谨悼日喀则吉隆泥石流灾害遇难者。

2026年8月26日，日喀则市吉隆县吉隆口岸区域发生泥石流灾害。

愿逝者安息。愿失联者早日平安归来，也愿搜救顺利，所有参与救援的人平安。

也牵挂那些在吉隆口岸工作和驻守的人们，以及所有受灾群众和他们的家人。愿他们平安。

救援仍在进行，相关信息请以官方通报为准。

[最新消息](https://so.news.cn/#search/0/%E6%97%A5%E5%96%80%E5%88%99/1/0)`,
  startsAt: "2026-08-29",
  endsAt: "",
  updatedAt: "2026-08-29T12:00:00-03:00",
};

export const DEFAULT_ANNOUNCEMENTS_DOCUMENT: AnnouncementsDocument = {
  version: 1,
  items: [CURRENT_ANNOUNCEMENT],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown, maxLength = 100_000): string {
  return typeof value === "string" ? value.slice(0, maxLength).trim() : "";
}

function normalizeRoutes(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return Array.from(
    new Set(
      value
        .map((item) => text(item, 300))
        .filter(Boolean)
        .map((item) => (item.startsWith("/") ? item : `/${item}`)),
    ),
  ).slice(0, 30);
}

export function normalizeAnnouncement(
  value: unknown,
  fallbackId = "announcement",
): SiteAnnouncement | null {
  if (!isRecord(value)) return null;
  const id = text(value.id, 120) || fallbackId;
  const title = typeof value.title === "string" ? text(value.title, 240) : "Untitled announcement";
  const status: AnnouncementStatus =
    value.status === "published" || value.status === "archived"
      ? value.status
      : "draft";
  const scope: AnnouncementScope =
    value.scope === "home" || value.scope === "paths" ? value.scope : "all-public";
  const layout: AnnouncementLayout = value.layout === "columns" ? "columns" : "prose";
  const rawBody = typeof value.bodyMdx === "string" ? value.bodyMdx.slice(0, 100_000) : "";
  const bodyMdx = rawBody.trim();
  const at = typeof value.columnBreakAt === "number" ? value.columnBreakAt - (rawBody.length - rawBody.trimStart().length) : -1;
  const initialState: AnnouncementInitialState =
    value.initialState === "expanded" || value.initialState === "compact"
      ? value.initialState
      : "route-aware";
  return {
    id,
    title,
    status,
    scope,
    routes: normalizeRoutes(value.routes),
    layout,
    initialState,
    collapsible: value.collapsible !== false,
    compactMdx: text(value.compactMdx, 4_000),
    bodyMdx,
    ...(validBreak(bodyMdx, at) ? { columnBreakAt: at } : {}),
    ...(Array.isArray(value.columnNames) && value.columnNames.some(n => text(n)) ?
      { columnNames: [text(value.columnNames[0], 80), text(value.columnNames[1], 80)] as [string, string] } : {}),
    startsAt: text(value.startsAt, 40),
    endsAt: text(value.endsAt, 40),
    updatedAt: text(value.updatedAt, 80),
  };
}

export function normalizeAnnouncementsDocument(value: unknown): AnnouncementsDocument {
  if (!isRecord(value) || !Array.isArray(value.items)) {
    return structuredClone(DEFAULT_ANNOUNCEMENTS_DOCUMENT);
  }
  const seen = new Set<string>();
  const items: SiteAnnouncement[] = [];
  value.items.forEach((item, index) => {
    const normalized = normalizeAnnouncement(item, `announcement-${index + 1}`);
    if (!normalized || seen.has(normalized.id)) return;
    seen.add(normalized.id);
    items.push(normalized);
  });
  return { version: 1, items };
}

export function isAnnouncementActive(
  announcement: SiteAnnouncement,
  now: Date = new Date(),
): boolean {
  if (announcement.status !== "published" || !announcementHasBody(announcement)) return false;
  const nowMs = now.getTime();
  const startsAt = presentationTimestamp(announcement.startsAt);
  const endsAt = presentationTimestamp(announcement.endsAt, true);
  if (startsAt !== null && nowMs < startsAt) return false;
  if (endsAt !== null && nowMs > endsAt) return false;
  return true;
}

export function getActiveAnnouncement(
  document: AnnouncementsDocument,
  now: Date = new Date(),
): SiteAnnouncement | null {
  return document.items.find((item) => isAnnouncementActive(item, now)) ?? null;
}

export function getAnnouncementSchedule(document: AnnouncementsDocument, now = new Date()) {
  const published = document.items.filter((item) => item.status === "published" && announcementHasBody(item));
  return {
    announcement: published.find((item) => isAnnouncementActive(item, now)) ?? null,
    refreshAt: nextPresentationBoundary(published, now.getTime()),
  };
}

function validBreak(source: string, at: number) {
  return Number.isInteger(at) && at >= 0 && (at === 0 || source[at - 1] === "\n") &&
    source.slice(at, at + 3) === "---" && (at + 3 === source.length || /^[\r\n]/.test(source[at + 3]));
}

export function announcementColumnPair(source: string, at?: number): [string, string] {
  function pair(start: number, end: number): [string, string] {
    return [source.slice(0, start).replace(/(?:\r?\n){1,2}$/, ""), source.slice(end).replace(/^(?:\r?\n){1,2}/, "")];
  }
  if (at !== undefined && validBreak(source, at)) return pair(at, at + 3);
  // Old documents used the first Markdown rule; ignore rules in fenced examples.
  let fence = "";
  for (const line of source.matchAll(/[^\r\n]+/g)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line[0]);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (!marker[2].trim() && marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = "";
      continue;
    }
    if (!fence && /^[ \t]{0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(line[0])) return pair(line.index!, line.index! + line[0].length);
  }
  return [source, ""];
}

export function setAnnouncementColumn(item: SiteAnnouncement, side: 0 | 1, content: string): SiteAnnouncement {
  const pair = announcementColumnPair(item.bodyMdx, item.columnBreakAt);
  pair[side] = content;
  return { ...item, bodyMdx: pair.join("\n\n---\n\n"), columnBreakAt: pair[0].length + 2 };
}

export function splitAnnouncementColumns(source: string, at?: number): string[] {
  return announcementColumnPair(source, at).map(part => part.trim()).filter(Boolean);
}

function announcementHasBody(item: SiteAnnouncement) {
  return item.layout === "columns" ? splitAnnouncementColumns(item.bodyMdx, item.columnBreakAt).length > 0 : Boolean(item.bodyMdx.trim());
}
