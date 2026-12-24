// Runs the scripts that need today's date the way a browser does.

import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";

import { COURSE_WEEK_SCRIPT, TEACHING_NOW_SCRIPT } from "../../lib/courses/date-scripts.ts";
import { teachingHeading } from "../../lib/courses/teaching-list.ts";
import { todayInHalifax } from "../../lib/shared/presentation-time.ts";
import { addDays, courseWeekAt, courseWeeks } from "../../packages/content-core/src/course.ts";

const WEEKS = courseWeeks({
  weeks: [],
  schedule: ["2027-01-05", "2027-01-19", "2027-03-09", "2027-03-16"].map((date) => ({ date, kind: "class", topic: "", time: "", links: [] })),
});

/** Runs a script at this moment, with these things on the page. */
function runAt(moment, script, page) {
  class Clock extends Date { constructor() { super(moment); } }
  vm.runInNewContext(script, { Date: Clock, Intl, document: page });
}

/** What a visitor sees at this moment: the heading and the first day of the week, or nothing. */
function shownAt(moment, weeks = WEEKS) {
  const lists = weeks.map(({ starts, ends }) => ({ hidden: true, dataset: { weekStarts: starts, weekEnds: ends } }));
  const heading = { hidden: true, textContent: "This week" };
  runAt(moment, COURSE_WEEK_SCRIPT, {
    querySelectorAll: (selector) => (assert.equal(selector, "[data-week-ends]"), lists),
    getElementById: (id) => (assert.equal(id, "this-week"), heading),
  });
  const shown = lists.filter(({ hidden }) => !hidden).map(({ dataset }) => dataset.weekStarts);
  assert.ok(shown.length <= 1, "one week at a time");
  assert.equal(heading.hidden, shown.length === 0, "no heading without a week");
  return shown.length ? [heading.textContent, shown[0]] : null;
}

test("course week script: picks the same week as the preview, on every day of the term", () => {
  for (let day = "2026-12-20"; day < "2027-04-01"; day = addDays(day, 1)) {
    const expected = courseWeekAt(WEEKS, day);
    assert.deepEqual(shownAt(`${day}T16:00:00Z`), expected && [expected.heading, expected.week.starts], day);
  }
});

test("course week script: a week ends at midnight in Halifax, in winter and in summer time", () => {
  for (const [moment, shown] of [
    ["2027-01-11T03:59:59Z", ["This week", "2027-01-04"]],
    ["2027-01-11T04:00:00Z", ["Coming up", "2027-01-18"]],
    ["2027-03-15T02:59:59Z", ["This week", "2027-03-08"]],
    ["2027-03-15T03:00:00Z", ["This week", "2027-03-15"]],
    ["2027-03-22T03:00:00Z", null],
  ]) {
    assert.deepEqual(shownAt(moment), shown, moment);
    const preview = courseWeekAt(WEEKS, todayInHalifax(Date.parse(moment)));
    assert.deepEqual(preview && [preview.heading, preview.week.starts], shown, `preview, ${moment}`);
  }
});

test("course week script: shows nothing without a schedule", () => {
  assert.equal(shownAt("2027-01-05T16:00:00Z", []), null);
});

const TERMS = [
  { term: "Fall", starts: "2026-09", ends: "2026-12" },
  { term: "Reading group", starts: "2026-11", ends: "2027-02" },
  { term: "Winter", starts: "2027-01", ends: "2027-04" },
  { term: "Summer", starts: "2027-05", ends: "2027-08" },
];

/** What a visitor sees at the top of the Teaching page: each heading with the terms below it. */
function termsAt(moment, terms = TERMS) {
  const sections = terms.map(({ term, starts, ends }) => {
    const heading = { textContent: term, hidden: false };
    return { term, heading, style: { order: 0 }, dataset: { teachingStarts: starts, teachingEnds: ends }, querySelector: (selector) => (assert.equal(selector, "h2"), heading) };
  });
  runAt(moment, TEACHING_NOW_SCRIPT, { querySelectorAll: (selector) => (assert.equal(selector, "[data-teaching-ends]"), sections) });
  const shown = [];
  for (const { term, heading } of sections.sort((a, b) => a.style.order - b.style.order)) {
    if (heading.hidden) shown.at(-1).push(term);
    else shown.push([heading.textContent, term]);
  }
  return shown;
}

test("teaching script: says what is taught now, and puts what is over below it", () => {
  for (const [moment, shown] of [
    ["2026-10-15T16:00:00Z", [["Teaching now", "Fall"], ["Coming up", "Reading group", "Winter", "Summer"]]],
    ["2026-12-24T16:00:00Z", [["Teaching now", "Fall", "Reading group"], ["Coming up", "Winter", "Summer"]]],
    ["2027-01-15T16:00:00Z", [["Teaching now", "Reading group", "Winter"], ["Coming up", "Summer"], ["Fall", "Fall"]]],
    ["2027-06-15T16:00:00Z", [["Teaching now", "Summer"], ["Winter", "Winter"], ["Reading group", "Reading group"], ["Fall", "Fall"]]],
    ["2027-10-15T16:00:00Z", [["Summer", "Summer"], ["Winter", "Winter"], ["Reading group", "Reading group"], ["Fall", "Fall"]]],
  ]) assert.deepEqual(termsAt(moment), shown, moment);
});

test("teaching script: a term is over when its last month ends in Halifax, as in the preview", () => {
  const [fall, , winter] = TERMS;
  for (const [moment, term, heading] of [
    ["2026-09-01T02:59:59Z", fall, "Coming up"], ["2026-09-01T03:00:00Z", fall, "Teaching now"],
    ["2027-01-01T03:59:59Z", fall, "Teaching now"], ["2027-01-01T04:00:00Z", fall, null],
    ["2027-01-01T03:59:59Z", winter, "Coming up"], ["2027-01-01T04:00:00Z", winter, "Teaching now"],
  ]) {
    assert.deepEqual(termsAt(moment, [term]), [[heading ?? term.term, term.term]], `${term.term}, ${moment}`);
    assert.equal(teachingHeading(term, todayInHalifax(Date.parse(moment))), heading, `preview, ${term.term}, ${moment}`);
  }
});
