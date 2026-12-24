// The course a page describes: its code and term, the facts about it, and the schedule
// of the whole term. It is stored under `course` in the page's header. No IO and no
// React here, so the site, the editor and the checks before publishing read it alike.

export const COURSE_SEASONS = ["Winter", "Spring", "Summer", "Fall"] as const;
export const COURSE_ROW_KINDS = ["class", "deadline", "exam", "off"] as const;

export type CourseRowKind = (typeof COURSE_ROW_KINDS)[number];
export const COURSE_ROW_NAMES: Record<CourseRowKind, string> = {
  class: "Class", deadline: "Deadline", exam: "Exam", off: "No class",
};
export type CourseLink = { label: string; url: string };
/** The text is Markdown, so it can hold links. */
export type CourseDetail = { label: string; text: string };
/** The name of the week that starts on this Monday. */
export type CourseWeekName = { starts: string; name: string };
/** The time belongs to deadlines and exams. The other kinds have none. */
export type CourseRow = { date: string; kind: CourseRowKind; topic: string; time: string; links: CourseLink[] };
export type Course = {
  code: string;
  term: string;
  school: string;
  details: CourseDetail[];
  links: CourseLink[];
  weeks: CourseWeekName[];
  schedule: CourseRow[];
};
export type CourseWeek = {
  /** Monday and Sunday. */
  starts: string;
  ends: string;
  /** Only weeks of teaching are counted: not a break, and not the exams after the last class. */
  number: number | null;
  name: string;
  title: string;
  rows: CourseRow[];
};
export type CourseProblem = { field: string; message: string };

const DAY_MS = 86_400_000;

function dayTime(date: string): number {
  const time = /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(`${date}T00:00:00Z`) : Number.NaN;
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(date) ? time : Number.NaN;
}

/** Browsers report the year 0002 while someone is still typing 2027. */
export function isCourseDate(date: string): boolean {
  return Number.isFinite(dayTime(date)) && date >= "2000";
}

export function addDays(date: string, days: number): string {
  return new Date(dayTime(date) + days * DAY_MS).toISOString().slice(0, 10);
}

export function mondayOf(date: string): string {
  return addDays(date, -((new Date(dayTime(date)).getUTCDay() + 6) % 7));
}

function formatDate(date: string, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" }).format(dayTime(date));
}

/** "Tue, Jan 5" */
export function courseDateText(date: string): string {
  return isCourseDate(date) ? formatDate(date, { weekday: "short", month: "short", day: "numeric" }) : "";
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Without quotes, YAML reads 2027-01-05 as a date and 3141 as a number. */
function text(value: unknown): string {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString().slice(0, 10) : "";
  return typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
}

/** Without quotes, YAML reads 10:05 as the number 605. */
function clock(value: unknown): string {
  if (typeof value === "number" && Number.isInteger(value) && value >= 60 && value < 1440) {
    return [Math.floor(value / 60), value % 60].map((part) => String(part).padStart(2, "0")).join(":");
  }
  return text(value).replace(/^\d:/, "0$&");
}

function list<Item>(value: unknown, read: (item: Record<string, unknown>) => Item): Item[] {
  return Array.isArray(value) ? value.map((item) => read(record(item))) : [];
}

const readLinks = (value: unknown) => list(value, (item) => ({ label: text(item.label), url: text(item.url) }));

/** Rows without a date come last. Rows of one day keep their order. */
export function sortCourseRows<Row extends { date: string }>(rows: readonly Row[]): Row[] {
  return [...rows].sort((a, b) => (a.date || "9999").localeCompare(b.date || "9999"));
}

/** Reads what a page's header holds. Unfinished rows stay, so the editor can show them. */
export function readCourse(value: unknown): Course | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const data = record(value);
  return {
    code: text(data.code),
    term: text(data.term),
    school: text(data.school),
    details: list(data.details, (item) => ({ label: text(item.label), text: text(item.text) })),
    links: readLinks(data.links),
    weeks: list(data.weeks, (item) => ({ starts: text(item.starts), name: text(item.name) }))
      .filter((week) => isCourseDate(week.starts) && week.name)
      .map((week) => ({ ...week, starts: mondayOf(week.starts) })),
    schedule: sortCourseRows(list(data.schedule, (item) => ({
      date: text(item.date),
      kind: COURSE_ROW_KINDS.find((kind) => kind === item.kind) ?? "class",
      topic: text(item.topic),
      time: clock(item.time),
      links: readLinks(item.links),
    }))),
  };
}

export function rowHasTime(kind: CourseRowKind): boolean {
  return kind === "deadline" || kind === "exam";
}

function filled(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => (Array.isArray(value) ? value.length > 0 : value)));
}

const notEmpty = (item: Record<string, unknown>) => Object.keys(item).length > 0;

/** What the page's header stores: only what is filled in, with the rows in order of their dates. */
export function storedCourse(course: Course): Record<string, unknown> {
  const links = (items: CourseLink[]) =>
    items.map((link) => filled({ label: link.label.trim(), url: link.url.trim() })).filter(notEmpty);
  const mondays = new Set(course.schedule.filter((row) => isCourseDate(row.date)).map((row) => mondayOf(row.date)));
  return filled({
    code: course.code.trim(),
    term: course.term.trim(),
    school: course.school.trim(),
    details: course.details.map((item) => filled({ label: item.label.trim(), text: item.text.trim() })).filter(notEmpty),
    links: links(course.links),
    weeks: course.weeks
      .filter((week) => week.name.trim() && mondays.has(week.starts))
      .sort((a, b) => a.starts.localeCompare(b.starts))
      .map((week) => ({ starts: week.starts, name: week.name.trim() })),
    schedule: sortCourseRows(course.schedule)
      .map((row) => ({
        kind: row.kind,
        fields: { date: row.date, topic: row.topic.trim(), time: rowHasTime(row.kind) ? row.time : "", links: links(row.links) },
      }))
      .filter(({ fields }) => notEmpty(filled(fields)))
      .map(({ kind, fields: { date, ...rest } }) => filled({ date, kind: kind === "class" ? "" : kind, ...rest })),
  });
}

export function parseCourseTerm(term: string): { season: (typeof COURSE_SEASONS)[number]; year: number } | null {
  const [, name, year] = /^(\p{L}+) (\d{4})$/u.exec(term.trim()) ?? [];
  const season = COURSE_SEASONS.find((item) => item.toLowerCase() === name?.toLowerCase());
  return season ? { season, year: Number(year) } : null;
}

/** "CSCI 3141" becomes "csci3141", "CSCI 4152/6509" becomes "csci4152-6509". */
export function courseCodeSlug(code: string): string {
  return code.toLowerCase().replace(/\s+/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

/** The address of a course in one term. It does not change when the term is over. */
export function courseSlug(code: string, term: string): string {
  const parsed = parseCourseTerm(term);
  const codeSlug = courseCodeSlug(code);
  return parsed && codeSlug ? `teaching/${codeSlug}/${parsed.year}-${parsed.season.toLowerCase()}` : "";
}

/** "CSCI 3141, Winter 2027, Dalhousie University" */
export function courseFactLine(course: Pick<Course, "code" | "term" | "school">): string {
  return [course.code, course.term, course.school].filter(Boolean).join(", ");
}

/** The title in a browser tab or a search result, where the page itself is not in view. */
export function coursePageTitle(course: Pick<Course, "code" | "term">, title: string): string {
  return `${course.code ? `${course.code}: ` : ""}${title}${course.term ? ` (${course.term})` : ""}`;
}

/** What a row says about its day. */
export function courseRowText(row: Pick<CourseRow, "kind" | "topic" | "time">): string {
  const time = isClock(row.time) ? ` at ${row.time}` : "";
  if (row.kind === "deadline") return `${row.topic.replace(/\s+(?:is\s+)?due$/i, "")} due${time}`.trim();
  if (row.kind === "exam") return `${row.topic}${time}`;
  if (row.kind === "off") return row.topic ? `No class: ${row.topic}` : "No class";
  return row.topic || "To be announced";
}

function isClock(time: string): boolean {
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time);
}

/** The weeks that have something in them, in order. Rows without a date belong to none. */
export function courseWeeks(course: Pick<Course, "schedule" | "weeks">): CourseWeek[] {
  const byMonday = new Map<string, CourseRow[]>();
  for (const row of sortCourseRows(course.schedule.filter((item) => isCourseDate(item.date)))) {
    const monday = mondayOf(row.date);
    byMonday.set(monday, [...(byMonday.get(monday) ?? []), row]);
  }
  const has = (rows: CourseRow[], kind: CourseRowKind) => rows.some((row) => row.kind === kind);
  const lastClassWeek = [...byMonday].findLast(([, rows]) => has(rows, "class"))?.[0] ?? "";
  let count = 0;
  return [...byMonday].map(([starts, rows]) => {
    // A midterm in place of the classes is still a week of the course.
    const number = has(rows, "class") || (has(rows, "exam") && starts < lastClassWeek) ? ++count : null;
    const name = course.weeks.find((week) => week.starts === starts)?.name ?? "";
    const title = number === null
      ? name || `Week of ${formatDate(starts, { month: "long", day: "numeric" })}`
      : `Week ${number}${name ? `: ${name}` : ""}`;
    return { starts, ends: addDays(starts, 6), number, name, title, rows };
  });
}

/** The week to put on top of the page: the one that today is in, or else the next one. */
export function courseWeekAt(weeks: CourseWeek[], today: string): { week: CourseWeek; heading: "This week" | "Coming up" } | null {
  const week = weeks.find((item) => item.ends >= today);
  return week ? { week, heading: week.starts <= today ? "This week" : "Coming up" } : null;
}

export function isCourseUrl(value: string): boolean {
  if (/^(?:\/(?!\/)|#)[^\s\\]*$/.test(value)) return true;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

/** What has to be filled in before a course can be published. */
export function courseProblems(course: Course): CourseProblem[] {
  const problems: CourseProblem[] = [];
  const add = (field: string, message: string) => problems.push({ field: `course.${field}`, message });
  const checkLinks = (links: CourseLink[], field: string, where: string) => links.forEach((link, index) => {
    if (!link.label && !link.url) return;
    if (!link.label) add(`${field}.${index}.label`, `${where}: name the link.`);
    else if (!link.url) add(`${field}.${index}.url`, `${where}: add the address or the file for “${link.label}”.`);
    else if (!isCourseUrl(link.url)) add(`${field}.${index}.url`, `${where}: the address of “${link.label}” is not valid.`);
  });

  if (!course.code) add("code", "Add the course code.");
  else if (!courseCodeSlug(course.code)) add("code", "Use letters and digits in the course code.");
  if (!parseCourseTerm(course.term)) add("term", "Choose the term.");
  course.details.forEach((detail, index) => {
    if (detail.text && !detail.label) add(`details.${index}.label`, "Name each course detail, for example “Lectures”.");
    if (detail.label && !detail.text) add(`details.${index}.text`, `Add the text for “${detail.label}”, or remove it.`);
  });
  checkLinks(course.links, "links", "Course links");
  course.schedule.forEach((row, index) => {
    if (!row.date && !row.topic && !row.links.some((link) => link.label || link.url)) return;
    const field = `schedule.${index}`;
    const dated = isCourseDate(row.date);
    const where = dated ? courseDateText(row.date) : row.topic ? `“${row.topic}”` : "Schedule";
    if (!dated) add(`${field}.date`, `${where}: choose a date.`);
    if (!row.topic && row.kind === "deadline") add(`${field}.topic`, `${where}: say what is due.`);
    if (!row.topic && row.kind === "exam") add(`${field}.topic`, `${where}: name the exam.`);
    if (row.time && rowHasTime(row.kind) && !isClock(row.time)) add(`${field}.time`, `${where}: use a time such as 23:59.`);
    checkLinks(row.links, `${field}.links`, where);
  });
  return problems;
}
