// What the course editor does with a schedule. No React here, so each step can be tested
// on its own. Rows are found by their place in the list, which is in order of the dates.

import {
  addDays, COURSE_SEASONS, courseWeeks, isCourseDate, sortCourseRows,
  type Course, type CourseRow, type CourseRowKind, type CourseWeek,
} from "@jinnkunn/content-core/course";

export const EMPTY_COURSE: Course = { code: "", term: "", school: "", details: [], links: [], weeks: [], schedule: [] };

/** In the order of a week. A day is known by its number, and Monday is 1. */
export const COURSE_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
const FRIDAY = 5;
const USUAL_DEADLINE = "23:59";
/** Longer than a term, but short enough that a wrong year does not fill the page. */
const LONGEST_PERIOD_DAYS = 200;

export function newCourseRow(kind: CourseRowKind = "class", date = ""): CourseRow {
  return { date, kind, topic: "", time: "", links: [] };
}

function dayOf(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay() || 7;
}

export function courseDayName(date: string): string {
  return isCourseDate(date) ? COURSE_DAYS[dayOf(date) - 1] : "";
}

/** The two halves of "Winter 2027". One of them can be missing while the term is being chosen. */
export function courseTermParts(term: string): { season: string; year: string } {
  return {
    season: COURSE_SEASONS.find((season) => term.toLowerCase().includes(season.toLowerCase())) ?? "",
    year: /\d{4}/.exec(term)?.[0] ?? "",
  };
}

/** The days of the week with classes, without the day of a single class that was moved. */
export function classDays(schedule: readonly CourseRow[]): number[] {
  const count = new Map<number, number>();
  for (const { kind, date } of schedule) {
    if (kind === "class" && isCourseDate(date)) count.set(dayOf(date), (count.get(dayOf(date)) ?? 0) + 1);
  }
  const most = Math.max(...count.values());
  return [...count].filter(([, classes]) => classes * 2 >= most).map(([day]) => day).sort();
}

export type ClassDates = { dates: string[]; problem: string };

export function classDates(first: string, last: string, days: readonly number[]): ClassDates {
  if (!isCourseDate(first) || !isCourseDate(last) || !days.length) return { dates: [], problem: "" };
  if (last < first) return { dates: [], problem: "The last class is before the first one." };
  if (addDays(first, LONGEST_PERIOD_DAYS) < last) return { dates: [], problem: "These dates are too far apart for one term." };
  const dates = [];
  for (let date = first; date <= last; date = addDays(date, 1)) if (days.includes(dayOf(date))) dates.push(date);
  return { dates, problem: dates.length ? "" : "None of these days is between the two dates." };
}

/** The days that would get a class: not those with a class, an exam, or a note that there is none. */
export function freeClassDates(schedule: readonly CourseRow[], dates: readonly string[]): string[] {
  const taken = new Set(schedule.filter(({ kind }) => kind !== "deadline").map(({ date }) => date));
  return dates.filter((date) => !taken.has(date));
}

export function addClasses(schedule: readonly CourseRow[], dates: readonly string[]): CourseRow[] {
  // Rows of one day keep their order, so a class comes before what is due that day.
  return sortCourseRows([...freeClassDates(schedule, dates).map((date) => newCourseRow("class", date)), ...schedule]);
}

/** The next usual day after the last class, or nothing if there is no class yet. */
export function nextClassDate(schedule: readonly CourseRow[]): string {
  const days = classDays(schedule);
  const last = schedule.filter(({ kind, date }) => kind === "class" && isCourseDate(date)).map(({ date }) => date).sort().at(-1);
  if (!last) return "";
  let date = addDays(last, 1);
  while (!days.includes(dayOf(date))) date = addDays(date, 1);
  return date;
}

/** A deadline in the week of this Monday, on the day and at the time of the one entered last. */
export function newDeadline(schedule: readonly CourseRow[], monday: string): CourseRow {
  const before = schedule.filter(({ kind, date }) => kind === "deadline" && isCourseDate(date));
  const model = before.findLast(({ date }) => date < monday) ?? before[0];
  return {
    ...newCourseRow("deadline", addDays(monday, (model ? dayOf(model.date) : FRIDAY) - 1)),
    time: model ? model.time : USUAL_DEADLINE,
  };
}

/** Deadlines get the usual time, which stays visible in the row and can be removed. */
export function changeKind(schedule: readonly CourseRow[], index: number, kind: CourseRowKind): CourseRow[] {
  return schedule.map((row, place) => place !== index ? row : {
    ...row, kind,
    time: row.time || (kind === "deadline" ? newDeadline(schedule.filter((_, other) => other !== index), "2000-01-03").time : ""),
  });
}

/** One topic for each line of a list that was copied from a document or a spreadsheet. */
export function pastedTopics(text: string): string[] {
  const lines = text.split(/\r\n?|\n/).map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);
  return lines.length > 1 ? lines : [];
}

/** Writes the topics into this row and the next ones of its kind, and adds rows if there are too few. */
export function fillTopics(schedule: readonly CourseRow[], index: number, topics: readonly string[]): CourseRow[] {
  const { kind } = schedule[index];
  const left = [...topics];
  const rows = schedule.map((row, place) => place >= index && row.kind === kind && left.length ? { ...row, topic: left.shift()! } : row);
  for (const topic of left) rows.push({ ...newCourseRow(kind, kind === "class" ? nextClassDate(rows) : ""), topic });
  return sortCourseRows(rows);
}

/** There is no class on this day: its topic goes to the next class, that one's to the class after it, and so on. */
export function postponeTopic(schedule: readonly CourseRow[], index: number): CourseRow[] {
  const rows = [...schedule];
  let { topic, links } = rows[index];
  rows[index] = { ...rows[index], kind: "off", time: "", topic: "", links: [] };
  for (let place = index + 1; place < rows.length && (topic || links.length); place += 1) {
    const row = rows[place];
    if (row.kind !== "class") continue;
    rows[place] = { ...row, topic, links };
    ({ topic, links } = row);
  }
  if (topic || links.length) rows.push({ ...newCourseRow("class", nextClassDate(schedule)), topic, links });
  return sortCourseRows(rows);
}

const USUAL_LINKS: Record<CourseRowKind, string> = { class: "Slides", deadline: "Instructions", exam: "", off: "" };

/** What a new link in this row is most likely called: what the other rows of its kind call theirs. */
export function usualLinkName(schedule: readonly CourseRow[], index: number): string {
  const { kind, links } = schedule[index];
  const usual = USUAL_LINKS[kind];
  const uses = new Map([[usual, 1]]);
  for (const row of schedule) {
    if (row.kind === kind) for (const { label } of row.links) uses.set(label, (uses.get(label) ?? 0) + 1);
  }
  // A name that was used once, such as "Worksheet 1", would be wrong here.
  const names = [...uses].filter(([name, times]) => (name === usual || times > 1) && !links.some(({ label }) => label === name));
  return names.sort(([, a], [, b]) => b - a)[0]?.[0] ?? "";
}

export type CourseListWeek = Pick<CourseWeek, "starts" | "ends" | "number" | "name"> & { rows: number[] };

/** The places of the rows in each week, and at the end those without a date. */
export function courseList(course: Pick<Course, "schedule" | "weeks">): { weeks: CourseListWeek[]; undated: number[] } {
  const place = new Map(course.schedule.map((row, index) => [row, index]));
  return {
    weeks: courseWeeks(course).map(({ starts, ends, number, name, rows }) => ({ starts, ends, number, name, rows: rows.map((row) => place.get(row)!) })),
    undated: course.schedule.flatMap(({ date }, index) => isCourseDate(date) ? [] : [index]),
  };
}

export type RowKeys = { rows: readonly object[]; keys: string[]; next: number };

/** Rows have no ID. A row keeps its key while it moves. A changed row takes over the key of its place, or the one that is left. */
export function rowKeys(rows: readonly object[], before: RowKeys = { rows: [], keys: [], next: 0 }): RowKeys {
  const known = new Map(before.rows.map((row, index) => [row, before.keys[index]]));
  const free = new Set(before.keys);
  for (const row of rows) free.delete(known.get(row) ?? "");
  const take = (key = "") => free.delete(key) ? key : undefined;
  const placed = rows.map((row, index) => known.get(row) ?? take(before.keys[index]));
  let { next } = before;
  return { rows, keys: placed.map((key) => key ?? take([...free][0]) ?? `row-${next++}`), next };
}
