import assert from "node:assert/strict";
import test from "node:test";

import { unlistedCourses } from "../../app/site-admin/site-admin-teaching-courses.ts";
import { withTeachingTerm } from "../../app/site-admin/site-admin-teaching-term.ts";

const page = (term, more = {}) => ({
  slug: "teaching/demo1/page", title: "Testing", course: { code: "DEMO 1", term }, ...more,
});
const entry = (fields) => ({
  id: "one", term: "2026/27 Winter Term", period: "", role: "TA", courseCode: "DEMO1", courseName: "Testing", ...fields,
});

test("a course page that the Teaching list does not link to is offered as a complete entry", () => {
  assert.deepEqual(unlistedCourses([page("Winter 2027")], []), [{
    name: "DEMO 1, Winter 2027",
    entry: {
      id: "", term: "2026/27 Winter Term", period: "Jan 2027 – Apr 2027", role: "Instructor",
      courseCode: "DEMO 1", courseName: "Testing", courseUrl: "/teaching/demo1/page",
    },
  }]);
  const months = (term) => unlistedCourses([page(term)], []).map((item) => [item.entry.term, item.entry.period])[0];
  assert.deepEqual(months("Fall 2027"), ["2027/28 Fall Term", "Sep 2027 – Dec 2027"]);
  assert.deepEqual(months("Summer 2028"), ["2027/28 Summer Term", "May 2028 – Aug 2028"]);
  assert.deepEqual(months("Spring 2028"), ["Spring 2028", ""], "This list has no spring, so the term stays as it is");
});

test("a course in the list gets only the link, and hidden or linked pages are not offered", () => {
  const offered = (items, more) => unlistedCourses([page("Winter 2027", more)], items).map((item) => item.entry);
  assert.deepEqual(offered([entry()]), [{ ...entry(), courseUrl: "/teaching/demo1/page" }]);
  assert.deepEqual(offered([entry({ term: "2025/26 Winter Term" })]).map(({ id }) => id), [""], "Another term is another course");

  assert.deepEqual(offered([entry({ courseUrl: "https://example.com/course" })]), [], "It has a link of its own");
  assert.deepEqual(offered([entry({ term: "2025/26 Winter Term", courseUrl: "/teaching/demo1/page" })]), []);
  assert.deepEqual(offered([], { draft: true }), []);
  assert.deepEqual(offered([], { course: undefined }), []);
  assert.deepEqual(offered([], { course: { code: "DEMO 1", term: "" } }), [], "It is not finished");
});

test("the usual months of a term go along with it, and other months stay", () => {
  const move = (period, from, to) => {
    const { term, period: next } = withTeachingTerm(entry({ term: from, period }), to);
    assert.equal(term, to);
    return next;
  };
  assert.equal(move("Sep 2026 - Dec 2026", "2026/27 Fall Term", "2026/27 Winter Term"), "Jan 2027 – Apr 2027");
  assert.equal(move("Jan 2025 - April 2025", "2024/25 Winter Term", "2025/26 Winter Term"), "Jan 2026 – Apr 2026");
  assert.equal(move("", "2026/27", "2026/27 Summer Term"), "May 2027 – Aug 2027", "A first course gets its months");

  assert.equal(move("Oct 2026 - Dec 2026", "2026/27 Fall Term", "2026/27 Winter Term"), "Oct 2026 - Dec 2026");
  assert.equal(move("", "2026/27 Fall Term", "2026/27 Winter Term"), "", "Someone left it empty");
  assert.equal(move("One week in May", "Summer school", "2026/27 Summer Term"), "One week in May");
  assert.equal(move("Sep 2026 - Dec 2026", "2026/27 Fall Term", "Summer school"), "Sep 2026 - Dec 2026");

  const unfinished = { start: "2026-09", end: "2026-12", ongoing: false, valid: true };
  assert.equal(withTeachingTerm(entry({ term: "2026/27 Fall Term", period: "Sep 2026 – Dec 2026", periodRange: unfinished }), "2026/27 Winter Term").periodRange, undefined);
});
