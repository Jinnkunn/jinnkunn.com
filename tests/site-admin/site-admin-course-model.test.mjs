// What the course editor does with a schedule. Every course, date and topic in here is made up.

import assert from "node:assert/strict";
import test from "node:test";

import {
  addClasses, changeKind, classDates, classDays, courseDayName, courseList, courseTermParts, EMPTY_COURSE,
  fillTopics, freeClassDates, newDeadline, nextClassDate, pastedTopics, postponeTopic, rowKeys, usualLinkName,
} from "../../app/site-admin/site-admin-course-model.ts";
import { courseProblems, storedCourse } from "../../packages/content-core/src/course.ts";

const row = (date, topic = "", more = {}) => ({ date, kind: "class", topic, time: "", links: [], ...more });
const slides = [{ label: "Slides", url: "/slides.pdf" }];
const short = (rows) => rows.map(({ date, kind, topic }) => `${date} ${kind} ${topic}`.trim());

test("course editor: the term can be chosen one half at a time", () => {
  assert.deepEqual(courseTermParts("Winter 2027"), { season: "Winter", year: "2027" });
  assert.deepEqual(courseTermParts("Winter"), { season: "Winter", year: "" });
  assert.deepEqual(courseTermParts("2027"), { season: "", year: "2027" });
  assert.deepEqual(courseTermParts(""), { season: "", year: "" });
});

test("course editor: classes are added on the chosen days between two dates", () => {
  // Tuesdays and Thursdays. January 5, 2027 is a Tuesday.
  const { dates, problem } = classDates("2027-01-05", "2027-01-19", [2, 4]);
  assert.equal(problem, "");
  assert.deepEqual(dates, ["2027-01-05", "2027-01-07", "2027-01-12", "2027-01-14", "2027-01-19"]);
  assert.equal(courseDayName(dates[0]), "Tue");
  assert.deepEqual(classDates("2027-01-05", "2027-01-05", [7]).problem, "None of these days is between the two dates.");
  assert.match(classDates("2027-01-05", "2026-04-08", [2]).problem, /before the first/);
  assert.match(classDates("2027-01-05", "2072-04-08", [2]).problem, /too far apart/);
  for (const [first, last, days] of [["", "2027-01-19", [2]], ["2027-01-05", "0002-01-19", [2]], ["2027-01-05", "2027-01-19", []]]) {
    assert.deepEqual(classDates(first, last, days), { dates: [], problem: "" }, "nothing to say while it is being filled in");
  }

  const schedule = [
    row("2027-01-05", "Welcome"), row("2027-01-07", "Storm", { kind: "off" }), row("2027-01-12", "Worksheet 1", { kind: "deadline" }),
  ];
  assert.deepEqual(freeClassDates(schedule, dates), ["2027-01-12", "2027-01-14", "2027-01-19"]);
  assert.deepEqual(short(addClasses(schedule, dates)), [
    "2027-01-05 class Welcome", "2027-01-07 off Storm", "2027-01-12 class", "2027-01-12 deadline Worksheet 1",
    "2027-01-14 class", "2027-01-19 class",
  ], "a day keeps its class, its exam or its note, and the class comes before what is due that day");
  assert.deepEqual(addClasses(addClasses(schedule, dates), dates), addClasses(schedule, dates), "a second time changes nothing");
});

test("course editor: the next class falls on the usual day", () => {
  const schedule = addClasses([], classDates("2027-01-05", "2027-01-14", [2, 4]).dates);
  assert.equal(nextClassDate(schedule), "2027-01-19", "after a Thursday comes the next Tuesday");
  assert.equal(nextClassDate(schedule.slice(0, 3)), "2027-01-14", "also while the first weeks are being filled in");
  assert.equal(nextClassDate([]), "");
  assert.deepEqual(classDays([]), []);
  const longer = [...addClasses([], classDates("2027-01-05", "2027-01-21", [2, 4]).dates), row("2027-01-29")];
  assert.deepEqual(classDays(longer), [2, 4], "one moved class is not a usual day");
  assert.equal(nextClassDate(longer), "2027-02-02", "and the class after it falls on a usual one again");
});

test("course editor: a new deadline is like the one before it", () => {
  assert.deepEqual(newDeadline([], "2027-01-11"), row("2027-01-15", "", { kind: "deadline", time: "23:59" }), "Friday night");
  const before = [row("2027-01-13", "A1", { kind: "deadline", time: "17:00" }), row("2027-02-01", "A2", { kind: "deadline", time: "" })];
  assert.deepEqual(newDeadline(before, "2027-01-25"), row("2027-01-27", "", { kind: "deadline", time: "17:00" }), "Wednesday at five");
  assert.deepEqual(newDeadline(before, "2027-02-08"), row("2027-02-08", "", { kind: "deadline", time: "" }), "Monday without a time");
});

test("course editor: a class that turns into a deadline gets the usual time", () => {
  const schedule = [row("2027-01-13", "A1", { kind: "deadline", time: "17:00" }), row("2027-01-14", "A2")];
  assert.equal(changeKind(schedule, 1, "deadline")[1].time, "17:00");
  assert.equal(changeKind([row("2027-01-14", "A1")], 0, "deadline")[0].time, "23:59");
  assert.equal(changeKind(schedule, 1, "exam")[1].time, "");
  const back = changeKind(schedule, 0, "class");
  assert.equal(back[0].time, "17:00", "kept in case it was a slip");
  assert.equal(storedCourse({ ...EMPTY_COURSE, schedule: back }).schedule[0].time, undefined, "but not saved for a class");
});

test("course editor: a copied list fills the topics from the row it is pasted into", () => {
  assert.deepEqual(pastedTopics("Arrays\r\n  Linked   lists \n\nStacks\n"), ["Arrays", "Linked lists", "Stacks"]);
  assert.deepEqual(pastedTopics("Arrays"), [], "one line is an ordinary paste");
  assert.deepEqual(pastedTopics("Arrays\n"), []);
  const schedule = [
    row("2027-01-05", "Welcome"), row("2027-01-07"), row("2027-01-08", "A1", { kind: "deadline", time: "23:59" }), row("2027-01-12"),
  ];
  assert.deepEqual(short(fillTopics(schedule, 1, ["Arrays", "Linked lists", "Stacks"])), [
    "2027-01-05 class Welcome", "2027-01-07 class Arrays", "2027-01-08 deadline A1", "2027-01-12 class Linked lists",
    "2027-01-14 class Stacks",
  ], "the deadline keeps its text, and the last topic gets a new class");
  assert.deepEqual(short(fillTopics(schedule, 2, ["A1", "A2"])).at(-1), "deadline A2", "a new deadline has no date yet");
});

test("course editor: without a class, its topic moves to the next one", () => {
  const schedule = [
    row("2027-01-05", "Welcome"), row("2027-01-07", "Arrays", { links: slides }), row("2027-01-08", "A1", { kind: "deadline" }),
    row("2027-01-12", "Linked lists"), row("2027-01-14"), row("2027-01-19", "Stacks"),
  ];
  const moved = postponeTopic(schedule, 1);
  assert.deepEqual(short(moved), [
    "2027-01-05 class Welcome", "2027-01-07 off", "2027-01-08 deadline A1", "2027-01-12 class Arrays",
    "2027-01-14 class Linked lists", "2027-01-19 class Stacks",
  ], "an empty class takes up the topic, so the later ones stay");
  assert.deepEqual(moved[3].links, slides, "the slides go along");
  assert.deepEqual(moved[1].links, []);
  const last = postponeTopic([row("2027-01-05", "Welcome"), row("2027-01-07", "Arrays"), row("2027-01-12", "Stacks")], 1);
  assert.deepEqual(short(last), ["2027-01-05 class Welcome", "2027-01-07 off", "2027-01-12 class Arrays", "2027-01-14 class Stacks"],
    "a class is added if there are too few");
  assert.equal(postponeTopic([row("2027-01-05")], 0).length, 1, "no class is added for an empty topic");
});

test("course editor: a new link gets the name that such links have", () => {
  const named = (date, ...labels) => row(date, "", { links: labels.map((label) => ({ label, url: "/file.pdf" })) });
  assert.equal(usualLinkName([row("2027-01-05")], 0), "Slides");
  assert.equal(usualLinkName([row("2027-01-05", "", { kind: "deadline" })], 0), "Instructions");
  assert.equal(usualLinkName([row("2027-01-05", "", { kind: "exam" })], 0), "");
  const once = [named("2027-01-05", "Slides", "Worksheet 1"), named("2027-01-07", "Slides"), row("2027-01-12")];
  assert.equal(usualLinkName(once, 2), "Slides");
  assert.equal(usualLinkName(once, 1), "", "a name with a number in it belongs to one row");
  const notes = [named("2027-01-05", "Notes"), named("2027-01-07", "Notes"), row("2027-01-12"), row("2027-01-13", "", { kind: "deadline" })];
  assert.equal(usualLinkName(notes, 2), "Notes", "the names of this course come first");
  assert.equal(usualLinkName(notes, 3), "Instructions", "but not those of another kind");
});

test("course editor: the list has the same weeks as the page, and every row once", () => {
  const schedule = [row("2027-01-05", "Welcome"), row("2027-01-07"), row("2027-01-12"), row("", "Guest talk"), row("0002-01-19", "Half typed")];
  const { weeks, undated } = courseList({ schedule, weeks: [{ starts: "2027-01-11", name: "Lists" }] });
  assert.deepEqual(weeks, [
    { starts: "2027-01-04", ends: "2027-01-10", number: 1, name: "", rows: [0, 1] },
    { starts: "2027-01-11", ends: "2027-01-17", number: 2, name: "Lists", rows: [2] },
  ]);
  assert.deepEqual(undated, [3, 4]);
  assert.deepEqual(courseProblems({ ...EMPTY_COURSE, code: "DEMO 1", term: "Winter 2027", schedule }).map(({ field }) => field),
    ["course.schedule.3.date", "course.schedule.4.date"], "a half-typed year is reported, not published");
});

test("course editor: a row keeps its key when it moves or changes", () => {
  const [a, b, c] = [row("2027-01-05", "a"), row("2027-01-07", "b"), row("2027-01-12", "c")];
  const first = rowKeys([a, b, c]);
  assert.equal(new Set(first.keys).size, 3);
  const typed = { ...b, topic: "bb" };
  assert.deepEqual(rowKeys([a, typed, c], first).keys, first.keys, "typing keeps the row, and so the cursor");
  const moved = rowKeys([a, c, b], first);
  assert.deepEqual(moved.keys, [first.keys[0], first.keys[2], first.keys[1]]);
  const redated = rowKeys([a, c, { ...b, date: "2027-01-14" }], first);
  assert.deepEqual(redated.keys, moved.keys, "a new date that moves the row keeps the cursor in it");
  const added = rowKeys([row("2027-01-04"), a, b, c], first);
  assert.deepEqual(added.keys.slice(1), first.keys);
  assert.equal(new Set(added.keys).size, 4);
  const removed = rowKeys([a, c], first);
  assert.deepEqual(removed.keys, [first.keys[0], first.keys[2]]);
  assert.equal(new Set(rowKeys([a, c, row("2027-01-14")], removed).keys).size, 3, "a key is not used again");
});
