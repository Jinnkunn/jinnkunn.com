// The list of courses on the Teaching page, rendered from the component visitors get.
// Every course and person in here is made up. A visitor's page is built for the day of the
// test, so its courses are over for long, never over, or far in the future.

import assert from "node:assert/strict";
import test from "node:test";
import { parseFragment } from "parse5";
import { renderToReadableStream } from "react-dom/server";

import { withPreviewSources } from "../../lib/posts/preview-context.ts";
import { importComponentModule } from "../helpers/component-hooks.mjs";
import { attribute, byClass, byTag, descendants, text } from "../helpers/html.mjs";

const { TeachingBlock, TeachingList } = await importComponentModule("components/posts-mdx/teaching-block.tsx");

const course = (courseCode, term, period, role, more = {}) => ({ courseCode, courseName: "", term, period, role, ...more });
const OLD = course("OLD 1", "2019/20 Winter Term", "Jan 2020 - Apr 2020", "Instructor");
const HELPED = course("HELP 1", "2019/20 Fall Term", "Sep 2019 - Dec 2019", "TA", { instructor: "Dr. Example" });
const ALWAYS = course("OPEN 1", "Reading group", "Mar 2020 - Now", "Instructor");
const LATER = course("LATER 1", "2098/99 Fall Term", "Sep 2098 - Dec 2098", "Instructor");

async function render(element) {
  const stream = await renderToReadableStream(await element);
  await stream.allReady;
  return parseFragment(await new Response(stream).text());
}
const show = (entries, options = {}) => render(TeachingList({ entries, ...options }));

/** The lines of a course, without its notes. */
function lines(item) {
  const label = byClass(item, "teaching-item__label")[0] ?? item;
  return label.childNodes.filter(({ tagName }) => tagName !== "br").map(text);
}
const sections = (html) => byTag(html, "section").map((section) => {
  const [heading] = byTag(section, "h2");
  return [attribute(heading, "hidden") === undefined ? text(heading) : null, byClass(section, "teaching-item").map((item) => lines(item)[0])];
});
const withId = (html, id) => descendants(html).filter((node) => attribute(node, "id") === id);

test("teaching page: the browser is told when each of the first terms starts and ends", async () => {
  const html = await show([LATER, ALWAYS, OLD, HELPED]);
  assert.deepEqual(sections(html), [
    ["Reading group", ["OPEN 1"]], ["2098/99 Fall Term", ["LATER 1"]],
    ["Instructor", ["OLD 1"]], ["Teaching assistant and marker", ["HELP 1"]],
  ]);
  assert.deepEqual(
    byTag(html, "section").map((section) => [attribute(section, "data-teaching-starts"), attribute(section, "data-teaching-ends")]),
    [["2020-03", "9999-12"], ["2098-09", "2098-12"], [undefined, undefined], [undefined, undefined]],
  );
  const [current, ...others] = withId(html, "latest-term");
  assert.equal(others.length, 0);
  assert.equal(byTag(current, "section").length, 2, "a link to the latest term leads to all that are not over");
  assert.equal(byTag(current, "script").length, 1);
  assert.equal(current.childNodes.at(-1).tagName, "script", "it runs as soon as the terms are there");
});

test("teaching page: a preview runs no scripts, so it is told what is taught now", async () => {
  const source = [ALWAYS, course("SECOND 1", "Second group", "Mar 2020 - Now", "Mentor"), LATER, OLD]
    .map((entry) => `<TeachingEntry term="${entry.term}" period="${entry.period}" role="${entry.role}" courseCode="${entry.courseCode}" />`).join("\n\n");
  const html = await withPreviewSources({ "components/teaching.mdx": source }, () => render(TeachingBlock({})));
  assert.deepEqual(sections(html), [
    ["Teaching now", ["OPEN 1"]], [null, ["SECOND 1"]], ["Coming up", ["LATER 1"]], ["Instructor", ["OLD 1"]],
  ], "the same heading is not repeated");
  assert.equal(byTag(html, "script").length, 0);
});

test("teaching page: if every term is over, the latest one is the newest course", async () => {
  const html = await show([HELPED, OLD]);
  assert.deepEqual(sections(html), [["Instructor", ["OLD 1"]], ["Teaching assistant and marker", ["HELP 1"]]]);
  assert.deepEqual(withId(html, "latest-term").map((item) => lines(item)[0]), ["OLD 1"]);
  assert.equal(byTag(html, "script").length, 0);
});

test("teaching page: a course has its name, the role, the term, and a link to its page", async () => {
  const html = await show([
    course("DEMO 1", "2019/20 Winter Term", "Jan 2020 - Apr 2020", "Instructor", { courseName: "Testing", courseUrl: "/teaching/demo1/2020-winter" }),
    course("DEMO 2", "2019/20 Fall Term", "", "instructor", { instructor: "Dr. Example" }),
    course("", "", "Feb 2019", "Sessional Lecturer", { courseName: "Only a name", courseUrl: "https://example.com/course" }),
    course("", "2017/18 Fall Term", "", "Instructor"),
  ]);
  assert.deepEqual(byClass(html, "teaching-item").map(lines), [
    ["DEMO 1 Testing", "2019/20 Winter Term, Jan 2020 - Apr 2020", "Course page"],
    ["DEMO 2", "instructor with Dr. Example", "2019/20 Fall Term"],
    ["Only a name", "Sessional Lecturer", "Feb 2019", "Course page"],
    ["Untitled course", "2017/18 Fall Term"],
  ], "a role that only repeats the heading is left out");
  assert.deepEqual(byTag(html, "a").map((link) => ["aria-label", "href", "target"].map((name) => attribute(link, name))), [
    ["Course page of DEMO 1 Testing", "/teaching/demo1/2020-winter", undefined],
    ["Course page of Only a name (opens in a new tab)", "https://example.com/course", "_blank"],
  ]);
});

test("teaching page: notes open below their course, and a short list leaves them out", async () => {
  const entries = [{ ...HELPED, body: "Two **labs**." }, OLD];
  const [item, other] = byClass(await show([entries[0], { ...HELPED, courseCode: "HELP 2" }]), "teaching-item");
  assert.deepEqual(lines(item), ["HELP 1", "TA with Dr. Example", "2019/20 Fall Term, Sep 2019 - Dec 2019"]);
  assert.equal(attribute(byTag(item, "summary")[0], "aria-label"), "Course notes for HELP 1");
  assert.equal(text(byClass(item, "teaching-item__notes")[0]).trim(), "Two labs.");
  assert.equal(byTag(other, "details").length, 0);

  const short = await show([...entries, ALWAYS], { limit: 2 });
  assert.deepEqual(byClass(short, "teaching-item").map((entry) => lines(entry)[0]), ["HELP 1", "OLD 1"], "in the order of the editor");
  assert.equal(byTag(short, "details", "section", "h2").length, 0);
  assert.match(text(await show([])), /No teaching activities yet/);
});
