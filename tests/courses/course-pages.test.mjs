// The page of a course and the pages below it, rendered from the components visitors
// get. Every course, date and link in here is made up.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parse } from "parse5";
import { renderToReadableStream } from "react-dom/server";

import { courseContext, courseDescription, courseTrailLabel, titleInCourse } from "../../lib/courses/course-pages.ts";
import { resolvePagePreviewDocument } from "../../lib/site-admin/page-preview-document.ts";
import { buildContentIndexes } from "../../scripts/build/prebuild.mjs";
import { importComponentModule } from "../helpers/component-hooks.mjs";
import { attribute, byClass, byTag, text, texts } from "../helpers/html.mjs";

const pages = await importComponentModule("app/(classic)/[...slug]/page.tsx");

const COURSE = `---
title: "Working with Data"
course:
  code: "DEMO 1234"
  term: "Winter 2027"
  school: "Example University"
  details:
    - label: "Lectures"
      text: "Tuesday and Thursday, Room 1"
    - label: "Office hours"
      text: "Wednesday, or [book a time](https://example.com/book)"
    - label: "Not written yet"
  links:
    - label: "Forum"
      url: "https://example.com/forum"
  weeks:
    - starts: "2027-01-04"
      name: "Getting started"
  schedule:
    - date: "2027-01-05"
      topic: "What data can answer"
      links:
        - label: "Slides"
          url: "/files/week-1.pdf"
        - label: "Broken"
          url: "javascript:alert(1)"
    - date: "2027-01-07"
    - date: "2027-01-15"
      kind: "deadline"
      topic: "Worksheet 1"
      time: "23:59"
    - date: "2027-01-12"
      kind: "off"
      topic: "Storm day"
    - date: "2027-01-14"
      topic: "Cleaning tables"
---

You need one course in **programming**.
`;
const page = (title, more = "") => `---\ntitle: "${title}"\n${more}---\n\nText of ${title}.\n`;
const HOME = "teaching/demo1234/2027-winter";

/** A site with these pages. */
function useSite(t, sources, protect = []) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "course-pages-"));
  const cwd = process.cwd();
  t.after(() => {
    process.chdir(cwd);
    fs.rmSync(root, { recursive: true, force: true });
  });
  const write = (file, content) => {
    const target = path.join(root, "content", file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  };
  write("filesystem/protected-routes.json", JSON.stringify(
    protect.map(([route, mode]) => ({ id: route, path: route, mode, token: "test", auth: "password" })),
  ));
  for (const [slug, source] of Object.entries(sources)) write(`pages/${slug}.mdx`, source);
  process.chdir(root);
}

const props = (slug) => ({ params: Promise.resolve({ slug: slug.split("/") }) });

async function visit(slug) {
  const stream = await renderToReadableStream(await pages.default(props(slug)));
  await stream.allReady;
  return parse(await new Response(stream).text());
}

const navigation = (html) => byClass(html, "course-nav__link").map((link) => [text(link), attribute(link, "href"), attribute(link, "aria-current")]);
const breadcrumbs = (html) => texts(byClass(html, "notion-breadcrumb__title"));
const rows = (list) => byTag(list, "li").map((row) => [
  text(byClass(row, "course-row__date")[0]),
  text(byClass(row, "course-row__text")[0]),
  ...byTag(row, "a").map((link) => `${text(link)} ${attribute(link, "href")}`),
]);

test("course page: names the course, then this week, the facts, the text and the whole term", async (t) => {
  useSite(t, { teaching: page("Teaching"), [HOME]: COURSE });
  const html = await visit(HOME);
  assert.deepEqual(texts(byTag(html, "h1")), ["Working with Data"]);
  assert.deepEqual(texts(byClass(html, "course-header__facts")), ["DEMO 1234, Winter 2027, Example University"]);
  assert.deepEqual(breadcrumbs(html), ["Home", "Teaching", "DEMO 1234", "Winter 2027"]);
  assert.deepEqual(navigation(html), [
    ["Overview", `/${HOME}`, "page"], ["Forum", "https://example.com/forum", undefined],
  ]);
  assert.deepEqual(
    byTag(html, "h2", "h3").map((heading) => [attribute(heading, "id"), text(heading)]),
    [["this-week", "This week"], ["schedule", "Schedule"], ["week-1", "Week 1: Getting started"], ["week-2", "Week 2"]],
  );

  const weeks = [
    [
      ["Tue, Jan 5", "What data can answer", "Slides /files/week-1.pdf"],
      ["Thu, Jan 7", "To be announced"],
    ],
    [
      ["Tue, Jan 12", "No class: Storm day"],
      ["Thu, Jan 14", "Cleaning tables"],
      ["Fri, Jan 15", "Worksheet 1 due at 23:59"],
    ],
  ];
  const lists = byClass(html, "course-rows");
  assert.deepEqual(lists.map(rows), [...weeks, ...weeks], "each week is there for the top of the page and in the schedule");
  assert.deepEqual(lists.map((list) => attribute(list, "data-week-ends")), ["2027-01-10", "2027-01-17", undefined, undefined]);
  assert.deepEqual(lists.map((list) => attribute(list, "hidden") !== undefined), [true, true, false, false]);
  assert.notEqual(attribute(byTag(html, "h2")[0], "hidden"), undefined, "the browser shows the heading with the right week");

  assert.deepEqual(byClass(html, "course-details__item").map((item) => texts(byTag(item, "dt", "dd"))), [
    ["Lectures", "Tuesday and Thursday, Room 1"], ["Office hours", "Wednesday, or book a time"],
  ]);
  assert.deepEqual(byTag(byClass(html, "course-details")[0], "a").map((link) => attribute(link, "href")), ["https://example.com/book"]);
  assert.match(text(html), /book a time\s*You need one course in programming\.\s*Schedule/, "the page's own text is between the facts and the schedule");
});

test("course page: tells search engines the course and the term", async (t) => {
  useSite(t, { [HOME]: COURSE, [`${HOME}/assignments`]: page("Assignments"), about: page("About") });
  const course = await pages.generateMetadata(props(HOME));
  assert.equal(course.title, "DEMO 1234: Working with Data (Winter 2027)");
  assert.equal(course.description, "Working with Data (DEMO 1234), Winter 2027, Example University: schedule and course materials.");
  assert.equal((await pages.generateMetadata(props(`${HOME}/assignments`))).title, "DEMO 1234: Assignments (Winter 2027)");
  assert.equal((await pages.generateMetadata(props("about"))).title, "About");
});

test("course page: the pages below it belong to the course", async (t) => {
  useSite(t, {
    [HOME]: COURSE,
    [`${HOME}/syllabus`]: page("Syllabus"),
    [`${HOME}/assignments`]: page("Assignments"),
    [`${HOME}/solutions`]: page("Solutions", "draft: true\n"),
    "teaching/demo1234/2026-winter": page("Last year"),
  });
  const html = await visit(`${HOME}/assignments`);
  assert.deepEqual(breadcrumbs(html), ["Home", "teaching", "DEMO 1234", "Winter 2027", "Assignments"]);
  assert.deepEqual(navigation(html), [
    ["Overview", `/${HOME}`, undefined],
    ["Assignments", `/${HOME}/assignments`, "page"],
    ["Syllabus", `/${HOME}/syllabus`, undefined],
    ["Forum", "https://example.com/forum", undefined],
  ]);
  assert.deepEqual(byClass(html, "course-rows"), [], "the schedule is on the page of the course only");
  assert.deepEqual(byClass(await visit("teaching/demo1234/2026-winter"), "course-header"), [], "a page next to it is no part of it");
});

test("course page: a page behind a password is not named on a page without it", async (t) => {
  const sources = { [HOME]: COURSE, [`${HOME}/readings`]: page("Readings"), [`${HOME}/solutions`]: page("Solutions") };
  const labels = async (slug) => navigation(await visit(slug)).map(([label]) => label);
  await t.test("one page is protected", async (t) => {
    useSite(t, sources, [[`/${HOME}/solutions`, "exact"]]);
    const html = await visit(HOME);
    assert.deepEqual(navigation(html).map(([label]) => label), ["Overview", "Readings", "Forum"]);
    assert.doesNotMatch(text(html), /Solutions/);
    assert.deepEqual(await labels(`${HOME}/solutions`), ["Overview", "Readings", "Solutions", "Forum"]);
    assert.doesNotMatch(JSON.stringify(buildContentIndexes().searchIndex), /Solutions/);
  });
  await t.test("the whole course is protected", async (t) => {
    useSite(t, sources, [[`/${HOME}`, "prefix"]]);
    assert.deepEqual(await labels(HOME), ["Overview", "Readings", "Solutions", "Forum"]);
    assert.deepEqual(buildContentIndexes().searchIndex, []);
  });
});

test("course page: search finds what is in the schedule and tells the terms apart", (t) => {
  useSite(t, {
    [HOME]: COURSE,
    "teaching/demo1234/2026-winter": COURSE.replaceAll("2027", "2026"),
    [`${HOME}/assignments`]: page("Assignments"),
  });
  const { searchIndex, routes } = buildContentIndexes();
  const found = new Map(searchIndex.map((item) => [item.routePath, item]));
  assert.deepEqual([...found.values()].map(({ title }) => title).sort(), [
    "DEMO 1234: Assignments (Winter 2027)",
    "DEMO 1234: Working with Data (Winter 2026)",
    "DEMO 1234: Working with Data (Winter 2027)",
  ]);
  const item = found.get(`/${HOME}`);
  assert.deepEqual(item.headings, ["Week 1: Getting started"]);
  assert.equal(item.text, [
    "You need one course in programming.",
    "DEMO 1234, Winter 2027, Example University.",
    "Lectures: Tuesday and Thursday, Room 1.",
    "Office hours: Wednesday, or book a time.",
    "Tue, Jan 5: What data can answer.",
    "Tue, Jan 12: No class: Storm day.",
    "Thu, Jan 14: Cleaning tables.",
    "Fri, Jan 15: Worksheet 1 due at 23:59.",
  ].join("\n"));
  assert.equal(routes.find(({ routePath }) => routePath === `/${HOME}`).title, "DEMO 1234: Working with Data (Winter 2027)");
});

test("course page: without a schedule there is no empty section", async (t) => {
  useSite(t, { [HOME]: page("Working with Data", 'course:\n  code: "DEMO 1234"\n') });
  const html = await visit(HOME);
  assert.deepEqual(byTag(html, "h2", "h3", "dl", "ol", "nav").filter((node) => /^(?:course|this-week|schedule)/.test(attribute(node, "class") ?? attribute(node, "id") ?? "")), []);
  assert.deepEqual(texts(byClass(html, "course-header__facts")), ["DEMO 1234"]);
  assert.deepEqual(byTag(html, "script").filter((script) => text(script).includes("this-week")), []);
});

test("course page: it needs no text of its own", async (t) => {
  useSite(t, { [HOME]: COURSE.slice(0, COURSE.indexOf("You need one course")) });
  const html = await visit(HOME);
  assert.deepEqual(texts(byClass(html, "course-header__facts")), ["DEMO 1234, Winter 2027, Example University"]);
  assert.equal(byClass(html, "course-rows").length, 4);
  assert.equal(buildContentIndexes().searchIndex[0].headings[0], "Week 1: Getting started");
});

test("course navigation: a link written by hand takes the place of the automatic one", () => {
  const course = (links = []) => ({ code: "DEMO 1234", term: "Winter 2027", school: "", details: [], links, weeks: [], schedule: [] });
  const site = (links) => [
    { slug: "teaching", title: "Teaching" },
    { slug: HOME, title: "Working with Data", course: course(links) },
    { slug: `${HOME}/a`, title: "Assignments" },
    { slug: `${HOME}/b`, title: "Before you start" },
    { slug: `${HOME}/b/c`, title: "Deeper" },
  ];
  const links = [
    { label: "Read this first", url: `/${HOME}/b/` }, { label: "", url: "/x" }, { label: "No address", url: "" }, { label: "Odd", url: "ftp://example.com" },
  ];
  assert.deepEqual(courseContext(HOME, site(links), []).navigation, [
    { label: "Overview", href: `/${HOME}`, current: "page" },
    { label: "Assignments", href: `/${HOME}/a` },
    { label: "Read this first", href: `/${HOME}/b/` },
  ]);
  assert.deepEqual(
    courseContext(`${HOME}/b/c`, site(), []).navigation.map(({ label, current }) => [label, current]),
    [["Overview", undefined], ["Assignments", undefined], ["Before you start", "true"]],
    "a page further down belongs to the entry above it",
  );
  assert.equal(courseContext("teaching", site(), []), undefined);
  assert.equal(courseContext("teaching/demo1234", site(), []), undefined);
  assert.deepEqual(courseContext(HOME, site().slice(0, 2), []).navigation, [], "a single page needs no navigation");
});

test("course names: short in the breadcrumbs, complete where the page is not in view", () => {
  const home = (slug, fields = {}) => ({
    home: { slug, title: "Working with Data", course: { code: "DEMO 1234", term: "Winter 2027", school: "", details: [], links: [], weeks: [], schedule: [], ...fields } },
    navigation: [],
  });
  const standard = home(HOME);
  assert.equal(courseTrailLabel("teaching", standard), "");
  assert.equal(courseTrailLabel("teaching/demo1234", standard), "DEMO 1234");
  assert.equal(courseTrailLabel(HOME, standard), "Winter 2027");
  assert.equal(courseTrailLabel(`${HOME}/a`, standard), "");
  const elsewhere = home("teaching/archive/demo");
  assert.equal(courseTrailLabel("teaching/archive", elsewhere), "");
  assert.equal(courseTrailLabel("teaching/archive/demo", elsewhere), "DEMO 1234, Winter 2027");
  assert.equal(courseTrailLabel(HOME, home(HOME, { term: "" })), "DEMO 1234");
  assert.equal(courseTrailLabel(HOME, undefined), "");
  assert.equal(titleInCourse("Assignments", standard), "DEMO 1234: Assignments (Winter 2027)");
  assert.equal(titleInCourse("Assignments", undefined), "Assignments");
  assert.equal(courseDescription("Working with Data", home(HOME, { code: "", term: "" }).home.course), "Working with Data: schedule and course materials.");
});

test("course preview: shows the edited page next to the published ones", () => {
  const sources = {
    "pages/teaching.mdx": page("Teaching"),
    [`pages/${HOME}.mdx`]: COURSE,
    [`pages/${HOME}/assignments.mdx`]: page("Assignments"),
    [`pages/${HOME}/hidden.mdx`]: page("Hidden", "draft: true\n"),
    [`pages/${HOME}/solutions.mdx`]: page("Solutions"),
    [`pages/${HOME}/broken.mdx`]: "---\ntitle: [\n---\n",
    "filesystem/protected-routes.json": JSON.stringify([{ path: `/${HOME}/solutions`, mode: "exact" }]),
  };
  const preview = (slug, source) => resolvePagePreviewDocument({ title: "", source: "", document: { kind: "pages", slug, source } }, sources);
  const course = preview(HOME, COURSE.replace("Winter 2027", "Winter 2028"));
  assert.equal(course.entry.course.term, "Winter 2028");
  assert.deepEqual(course.course.navigation.map(({ label }) => label), ["Overview", "Assignments", "Forum"]);
  assert.deepEqual(course.trail.map(({ label }) => label), ["Teaching", "DEMO 1234", "Winter 2028"]);
  const below = preview(`${HOME}/new-page`, page("New page", "draft: true\n"));
  assert.deepEqual(below.course.navigation.map(({ label, current }) => [label, current]), [
    ["Overview", undefined], ["Assignments", undefined], ["New page", "page"], ["Forum", undefined],
  ]);
  assert.deepEqual(below.trail.map(({ label }) => label), ["Teaching", "DEMO 1234", "Winter 2027", "New page"]);
  assert.equal(preview("about", page("About")).course, undefined);
});
