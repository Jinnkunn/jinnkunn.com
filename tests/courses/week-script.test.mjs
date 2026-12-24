// Runs the script that shows this week on a course page the way a browser does.

import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";

import { COURSE_WEEK_SCRIPT } from "../../lib/courses/week-script.ts";
import { todayInHalifax } from "../../lib/shared/presentation-time.ts";
import { addDays, courseWeekAt, courseWeeks } from "../../packages/content-core/src/course.ts";

const WEEKS = courseWeeks({
  weeks: [],
  schedule: ["2027-01-05", "2027-01-19", "2027-03-09", "2027-03-16"].map((date) => ({ date, kind: "class", topic: "", time: "", links: [] })),
});

/** What a visitor sees at this moment: the heading and the first day of the week, or nothing. */
function shownAt(moment, weeks = WEEKS) {
  const lists = weeks.map(({ starts, ends }) => ({ hidden: true, dataset: { weekStarts: starts, weekEnds: ends } }));
  const heading = { hidden: true, textContent: "This week" };
  class Clock extends Date { constructor() { super(moment); } }
  vm.runInNewContext(COURSE_WEEK_SCRIPT, {
    Date: Clock,
    Intl,
    document: {
      querySelectorAll: (selector) => (assert.equal(selector, "[data-week-ends]"), lists),
      getElementById: (id) => (assert.equal(id, "this-week"), heading),
    },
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
