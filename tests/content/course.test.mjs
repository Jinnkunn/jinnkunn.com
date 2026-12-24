// The data of a course page. Every course, date and link in here is made up.

import assert from "node:assert/strict";
import test from "node:test";

import {
  addDays, courseCodeSlug, courseDateText, courseFactLine, coursePageTitle, courseProblems, courseRowText,
  courseSlug, courseWeekAt, courseWeeks, isCourseDate, isCourseUrl, mondayOf, parseCourseTerm, readCourse,
  sortCourseRows, storedCourse,
} from "../../packages/content-core/src/course.ts";
import { parsePageFile } from "../../packages/content-core/src/pages-meta.ts";
import { assertPageSlugAvailable } from "../../lib/pages/slug.ts";

const row = (date, topic = "", more = {}) => ({ date, kind: "class", topic, time: "", links: [], ...more });
const course = (fields = {}) => ({
  code: "DEMO 1234", term: "Winter 2027", school: "", details: [], links: [], weeks: [], schedule: [], ...fields,
});

test("course: a page has a course only if its header has one", () => {
  const plain = parsePageFile("teaching/notes", "---\ntitle: Notes\n---\nText").entry;
  assert.equal("course" in plain, false);
  const { entry } = parsePageFile("teaching/demo", "---\ntitle: Demo\ncourse:\n  code: DEMO 1234\n---\n");
  assert.deepEqual(entry.course, course({ term: "" }));
  for (const value of [undefined, null, "DEMO", 1234, ["DEMO"]]) assert.equal(readCourse(value), null);
  assert.deepEqual(readCourse({}), course({ code: "", term: "" }), "an empty one is a course without anything in it");
});

test("course: reads what YAML makes of dates, times and numbers without quotes", () => {
  const { entry } = parsePageFile("teaching/demo", `---
title: Demo
course:
  code: 1234
  term: Winter 2027
  weeks:
    - starts: 2027-01-13
      name: Getting started
    - starts: someday
      name: Lost
    - starts: 2027-02-01
  schedule:
    - date: 2027-01-14
      topic: 2048
    - date: 2027-01-12
      kind: deadline
      topic: Worksheet
      time: 9:30
    - date: 2027-01-11
      kind: party
      topic: Welcome
      time: 23:59
---
`);
  assert.equal(entry.course.code, "1234");
  assert.deepEqual(entry.course.weeks, [{ starts: "2027-01-11", name: "Getting started" }], "a week starts on its Monday");
  assert.deepEqual(entry.course.schedule, [
    row("2027-01-11", "Welcome", { time: "23:59" }),
    row("2027-01-12", "Worksheet", { kind: "deadline", time: "09:30" }),
    row("2027-01-14", "2048"),
  ], "rows are in order, and an unknown kind is a class");
});

test("course: keeps unfinished rows for the editor and puts them last", () => {
  const read = readCourse({ schedule: [{ topic: "No date yet" }, { date: "2027-01-05", links: [{ label: "Slides" }] }, "odd"] });
  assert.deepEqual(read.schedule, [
    row("2027-01-05", "", { links: [{ label: "Slides", url: "" }] }), row("", "No date yet"), row(""),
  ]);
  assert.deepEqual(sortCourseRows([row("2027-01-07", "b"), row("", "z"), row("2027-01-05", "a"), row("2027-01-07", "c")])
    .map(({ topic }) => topic), ["a", "b", "c", "z"], "rows of one day keep their order");
});

test("course: stores only what is filled in, and reads the same back", () => {
  const edited = course({
    school: "  Example University ",
    details: [{ label: "Lectures ", text: " Monday" }, { label: "", text: "" }],
    links: [{ label: "", url: "" }, { label: "Forum", url: " https://example.com/forum " }],
    weeks: [
      { starts: "2027-01-11", name: " Second " },
      { starts: "2027-01-04", name: "First" },
      { starts: "2027-03-01", name: "A week that lost its rows" },
      { starts: "2027-01-11", name: "" },
    ],
    schedule: [
      row("2027-01-12", "Later", { kind: "deadline", time: "23:59" }),
      row("2027-01-05", " First class ", { time: "10:00", links: [{ label: "Slides", url: "/files/a.pdf" }, { label: "", url: "" }] }),
      row("", "", { kind: "exam" }),
      row("2027-01-07", "", { kind: "off", time: "10:00" }),
    ],
  });
  const stored = storedCourse(edited);
  assert.deepEqual(stored, {
    code: "DEMO 1234",
    term: "Winter 2027",
    school: "Example University",
    details: [{ label: "Lectures", text: "Monday" }],
    links: [{ label: "Forum", url: "https://example.com/forum" }],
    weeks: [{ starts: "2027-01-04", name: "First" }, { starts: "2027-01-11", name: "Second" }],
    schedule: [
      { date: "2027-01-05", topic: "First class", links: [{ label: "Slides", url: "/files/a.pdf" }] },
      { date: "2027-01-07", kind: "off" },
      { date: "2027-01-12", kind: "deadline", topic: "Later", time: "23:59" },
    ],
  });
  assert.deepEqual(storedCourse(readCourse(stored)), stored);
  assert.deepEqual(storedCourse(course({ code: "", term: "" })), {});
});

test("course: weeks run from Monday to Sunday, and only weeks of teaching are counted", () => {
  const weeks = courseWeeks(course({
    weeks: [{ starts: "2027-01-04", name: "Getting started" }, { starts: "2027-02-15", name: "Winter break" }],
    schedule: [
      row("2027-02-23", "After the break"),
      row("2027-01-05", "First"),
      row("2027-01-10", "Sunday work", { kind: "deadline" }),
      row("2027-01-20", "Between classes", { kind: "deadline" }),
      row("2027-02-16", "", { kind: "off" }),
      row("2027-03-02", "Midterm", { kind: "exam" }),
      row("2027-03-09", "Last"),
      row("2027-04-12", "Final exam", { kind: "exam" }),
      row("", "Not dated"),
    ],
  }));
  assert.deepEqual(weeks.map(({ starts, ends, number, title }) => [starts, ends, number, title]), [
    ["2027-01-04", "2027-01-10", 1, "Week 1: Getting started"],
    ["2027-01-18", "2027-01-24", null, "Week of January 18"],
    ["2027-02-15", "2027-02-21", null, "Winter break"],
    ["2027-02-22", "2027-02-28", 2, "Week 2"],
    ["2027-03-01", "2027-03-07", 3, "Week 3"],
    ["2027-03-08", "2027-03-14", 4, "Week 4"],
    ["2027-04-12", "2027-04-18", null, "Week of April 12"],
  ]);
  assert.deepEqual(weeks[0].rows.map(({ topic }) => topic), ["First", "Sunday work"]);
  assert.deepEqual(courseWeeks(course()), []);
});

test("course: shows this week, the next one before it starts, and nothing after the last one", () => {
  const weeks = courseWeeks(course({ schedule: [row("2027-01-05"), row("2027-01-19"), row("2027-01-22")] }));
  const at = (today) => {
    const now = courseWeekAt(weeks, today);
    return now && [now.heading, now.week.starts];
  };
  assert.deepEqual(at("2026-12-24"), ["Coming up", "2027-01-04"]);
  assert.deepEqual(at("2027-01-03"), ["Coming up", "2027-01-04"]);
  assert.deepEqual(at("2027-01-04"), ["This week", "2027-01-04"]);
  assert.deepEqual(at("2027-01-10"), ["This week", "2027-01-04"]);
  assert.deepEqual(at("2027-01-11"), ["Coming up", "2027-01-18"], "a week without any rows");
  assert.deepEqual(at("2027-01-24"), ["This week", "2027-01-18"]);
  assert.equal(at("2027-01-25"), null);
});

test("course: says what happens on a day", () => {
  const say = (kind, topic = "", time = "") => courseRowText({ kind, topic, time });
  assert.equal(say("class", "Joining tables"), "Joining tables");
  assert.equal(say("class"), "To be announced");
  assert.equal(say("deadline", "Worksheet 1", "23:59"), "Worksheet 1 due at 23:59");
  assert.equal(say("deadline", "Worksheet 1 is due"), "Worksheet 1 due", "“due” is not said twice");
  assert.equal(say("deadline", "Residue analysis"), "Residue analysis due");
  assert.equal(say("exam", "Midterm", "10:05"), "Midterm at 10:05");
  assert.equal(say("exam", "Midterm", "soon"), "Midterm");
  assert.equal(say("off", "Reading week"), "No class: Reading week");
  assert.equal(say("off"), "No class");
  assert.equal(courseDateText("2027-01-05"), "Tue, Jan 5");
  assert.equal(courseDateText("2027-02-30"), "");
});

test("course: dates are days, whatever the time zone of the computer", () => {
  assert.equal(mondayOf("2027-01-04"), "2027-01-04");
  assert.equal(mondayOf("2027-01-10"), "2027-01-04");
  assert.equal(addDays("2027-03-13", 1), "2027-03-14", "the day the clocks change");
  assert.equal(addDays("2027-12-31", 1), "2028-01-01");
  for (const date of ["2028-02-29", "2027-01-05"]) assert.ok(isCourseDate(date), date);
  for (const date of ["2027-02-29", "2027-1-5", "", "tomorrow", "2027-01-05T10:00"]) assert.equal(isCourseDate(date), false, date);
});

test("course: the address names the course and the term, in an order that sorts", () => {
  assert.equal(courseSlug("DEMO 1234", "Winter 2027"), "teaching/demo1234/2027-winter");
  assert.equal(courseSlug("DEMO 4152/6509", "fall 2025"), "teaching/demo4152-6509/2025-fall");
  assert.equal(courseSlug("DEMO 1234", "Next year"), "");
  assert.equal(courseSlug("数据", "Winter 2027"), "");
  assert.equal(courseCodeSlug("  Demo-1234 A "), "demo-1234a");
  for (const code of ["DEMO 1234", "DEMO 4152/6509"]) assert.doesNotThrow(() => assertPageSlugAvailable(courseSlug(code, "Summer 2027")));
  assert.deepEqual(parseCourseTerm(" winter 2027 "), { season: "Winter", year: 2027 });
  for (const term of ["2027 Winter", "Winter", "Autumn 2027", "Winter 27", ""]) assert.equal(parseCourseTerm(term), null, term);
});

test("course: a title says which course and term it belongs to", () => {
  const facts = course({ school: "Example University" });
  assert.equal(courseFactLine(facts), "DEMO 1234, Winter 2027, Example University");
  assert.equal(courseFactLine(course({ code: "", school: "" })), "Winter 2027");
  assert.equal(coursePageTitle(facts, "Assignments"), "DEMO 1234: Assignments (Winter 2027)");
  assert.equal(coursePageTitle(course({ code: "", term: "" }), "Assignments"), "Assignments");
});

test("course: links go to this site or to a web page", () => {
  for (const url of ["https://example.com/a?b=c#d", "http://example.com", "/teaching/demo", "/", "#schedule"]) assert.ok(isCourseUrl(url), url);
  for (const url of ["", "example.com", "//example.com", "javascript:alert(1)", "mailto:a@example.com", "https://user:secret@example.com", "/a b", "/\\example.com"]) {
    assert.equal(isCourseUrl(url), false, url);
  }
});

test("course: names what is missing, next to the field it belongs to", () => {
  assert.deepEqual(courseProblems(readCourse({})).map(({ field }) => field), ["course.code", "course.term"]);
  assert.deepEqual(courseProblems(course({ schedule: [row("2027-01-05"), row(""), row("2027-01-07", "", { kind: "off" })] })), [],
    "a class may still be without a topic, and an empty row does not count");
  const problems = courseProblems(course({
    code: "数据",
    term: "Winter",
    details: [{ label: "", text: "Monday" }, { label: "Office hours", text: "" }, { label: "", text: "" }],
    links: [{ label: "", url: "https://example.com" }, { label: "Forum", url: "" }, { label: "Chat", url: "example.com" }],
    schedule: [
      row("2027-01-05", "", { kind: "deadline", time: "24:00", links: [{ label: "Slides", url: "javascript:1" }] }),
      row("2027-01-07", "", { kind: "exam", time: "10:05" }),
      row("2027-01-08", "Talk", { time: "late" }),
      row("", "Guest lecture"),
      row("2027-02-30", "Lost day"),
    ],
  }));
  assert.deepEqual(problems.map(({ field, message }) => `${field}: ${message}`), [
    "course.code: Use letters and digits in the course code.",
    "course.term: Choose the term.",
    "course.details.0.label: Name each course detail, for example “Lectures”.",
    "course.details.1.text: Add the text for “Office hours”, or remove it.",
    "course.links.0.label: Course links: name the link.",
    "course.links.1.url: Course links: add the address or the file for “Forum”.",
    "course.links.2.url: Course links: the address of “Chat” is not valid.",
    "course.schedule.0.topic: Tue, Jan 5: say what is due.",
    "course.schedule.0.time: Tue, Jan 5: use a time such as 23:59.",
    "course.schedule.0.links.0.url: Tue, Jan 5: the address of “Slides” is not valid.",
    "course.schedule.1.topic: Thu, Jan 7: name the exam.",
    "course.schedule.3.date: “Guest lecture”: choose a date.",
    "course.schedule.4.date: “Lost day”: choose a date.",
  ]);
});
