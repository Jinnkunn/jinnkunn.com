// The order of the courses on the Teaching page. Every course and person in here is made up.

import assert from "node:assert/strict";
import test from "node:test";

import { orderTeaching, teachingHeading } from "../../lib/courses/teaching-list.ts";

const course = (courseCode, term, period = "", role = "Instructor") => ({ courseCode, courseName: "", term, period, role });
const codes = (entries) => entries.map(({ courseCode }) => courseCode);

/** What the page shows: the terms at the top, then the lists by role. */
function shown(entries, today) {
  const { terms, roles, latest } = orderTeaching(entries, today);
  return {
    terms: terms.map((term) => [teachingHeading(term, today), term.term, codes(term.entries)]),
    roles: roles.map(({ heading, entries: list }) => [heading, codes(list)]),
    latest: latest?.courseCode,
  };
}

test("teaching list: the terms that are not over come first, and the others are sorted by role", () => {
  const entries = [
    course("NEXT", "2026/27 Winter Term", "Jan 2027 - Apr 2027"),
    course("NOW", "2026/27 Fall Term", "Sep 2026 - Dec 2026", "TA"),
    course("MARKED", "2024/25 Winter Term", "Jan 2025 - April 2025", "Marker"),
    course("TAUGHT", "2024/25 Fall Term", "Sep 2024 - Dec 2024"),
    course("HELPED", "2023/24 Fall Term", "Sep 2023 - Dec 2023", "Teaching Assistant"),
  ];
  assert.deepEqual(shown(entries, "2026-12-24"), {
    terms: [["Teaching now", "2026/27 Fall Term", ["NOW"]], ["Coming up", "2026/27 Winter Term", ["NEXT"]]],
    roles: [["Instructor", ["TAUGHT"]], ["Teaching assistant and marker", ["MARKED", "HELPED"]]],
    latest: "NEXT",
  });
  assert.deepEqual(shown(entries, "2027-01-01").terms, [["Teaching now", "2026/27 Winter Term", ["NEXT"]]]);
  assert.deepEqual(shown(entries, "2027-01-01").roles[1], ["Teaching assistant and marker", ["NOW", "MARKED", "HELPED"]]);
  assert.deepEqual(shown(entries, "2027-05-01"), {
    terms: [],
    roles: [["Instructor", ["NEXT", "TAUGHT"]], ["Teaching assistant and marker", ["NOW", "MARKED", "HELPED"]]],
    latest: "NEXT",
  });
});

test("teaching list: the name of a term is enough to know its months", () => {
  for (const [term, before, first, last, after] of [
    ["2026/27 Fall Term", "2026-08-31", "2026-09-01", "2026-12-31", "2027-01-01"],
    ["2026/27 Winter Term", "2026-12-31", "2027-01-01", "2027-04-30", "2027-05-01"],
    ["2026/27 Summer", "2027-04-30", "2027-05-01", "2027-08-31", "2027-09-01"],
  ]) {
    // A period that cannot be read, or that has no end, does not decide.
    for (const period of ["", "every Tuesday", "Sep 2020"]) {
      const entries = [course("A", term, period)];
      assert.equal(shown(entries, before).terms[0]?.[0], "Coming up", `${term}, ${before}`);
      assert.equal(shown(entries, first).terms[0]?.[0], "Teaching now", `${term}, ${first}`);
      assert.equal(shown(entries, last).terms[0]?.[0], "Teaching now", `${term}, ${last}`);
      assert.deepEqual(shown(entries, after), { terms: [], roles: [["Instructor", ["A"]]], latest: "A" }, `${term}, ${after}`);
    }
  }
});

test("teaching list: the period decides if a course is shorter or longer than its term", () => {
  const half = course("HALF", "2026/27 Fall Term", "Sep 2026 - Oct 2026");
  const full = course("FULL", "2026/27 Fall Term", "Sep 2026 - Dec 2026");
  const open = course("OPEN", "Reading group", "Mar 2020 - Now");
  assert.deepEqual(shown([half, full, open], "2026-11-15"), {
    terms: [["Teaching now", "Reading group", ["OPEN"]], ["Teaching now", "2026/27 Fall Term", ["FULL"]]],
    roles: [["Instructor", ["HALF"]]],
    latest: "HALF",
  });
  const { terms: [term] } = orderTeaching([half, full], "2026-10-15");
  assert.deepEqual([term.starts, term.ends, codes(term.entries)], ["2026-09", "2026-12", ["HALF", "FULL"]]);
});

test("teaching list: newest first, and in one term the order of the editor", () => {
  const entries = [
    course("WORKSHOP", "Summer school"), course("OLD", "2021/22 Summer Term"), course("SECOND", "2024/25 Winter Term"),
    course("FIRST", "2024/25 Winter Term"), course("FALL", "2024/25 Fall Term"), course("MONTH", "Guest week", "Feb 2023"),
  ];
  assert.deepEqual(shown(entries, "2026-12-24").roles, [["Instructor", ["SECOND", "FIRST", "FALL", "MONTH", "OLD", "WORKSHOP"]]]);
});

test("teaching list: finds the list for a role", () => {
  for (const [role, heading] of [
    ["Instructor", "Instructor"], ["Co-Instructor", "Instructor"], ["Sessional Lecturer", "Instructor"], ["assistant professor", "Instructor"],
    ["TA", "Teaching assistant and marker"], ["Head TA", "Teaching assistant and marker"], ["Teaching Assistant", "Teaching assistant and marker"],
    ["marker", "Teaching assistant and marker"], ["Lab Assistant", "Teaching assistant and marker"],
    ["Guest Lecturer", "Other teaching"], ["Mentor", "Other teaching"], ["Data analyst", "Other teaching"], ["", "Other teaching"],
  ]) assert.deepEqual(orderTeaching([course("A", "2020/21 Fall Term", "", role)], "2026-12-24").roles.map((list) => list.heading), [heading], role);
});

test("teaching list: an empty list", () => {
  assert.deepEqual(orderTeaching([], "2026-12-24"), { terms: [], roles: [], latest: undefined });
});
