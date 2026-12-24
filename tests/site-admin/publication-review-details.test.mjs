import test from "node:test";
import assert from "node:assert/strict";
import { describePublicationChange, PAGE_ACCESS_SOURCE, reviewPageAccessChange } from "../../lib/shared/publication-review-details.ts";
import { publicationSnapshot, publicationReview } from "../../lib/shared/publication-snapshot.mjs";

function describe(path, before, after, extra = {}) {
  const baseline = publicationSnapshot({ ...extra, [path]: before });
  const current = publicationSnapshot({ ...extra, [path]: after });
  return describePublicationChange(publicationReview(current, baseline).changes[0], current, baseline);
}
test("home and document review exposes field differences, not raw JSON", () => {
  const details = describe("home.json", JSON.stringify({ title: "Home", bodyMdx: "Old biography" }), JSON.stringify({ title: "Home", bodyMdx: "New biography" }));
  assert.deepEqual(details.fields, [{ label: "Content", before: "Old biography", after: "New biography" }]);
  assert.deepEqual(details.routes, ["/"]);
});
test("page access review shows rotation and excludes password verifiers", () => {
  const rule = { id: "guide", path: "/private-guide", auth: "password", mode: "prefix" };
  const snapshot = (token) => publicationSnapshot({ [PAGE_ACCESS_SOURCE]: JSON.stringify([{ ...rule, token }]) });
  const raw = publicationReview(snapshot("fixture-updated-verifier"), snapshot("fixture-prior-verifier")).changes[0];
  const review = reviewPageAccessChange(raw);
  assert.equal(review.title, "Page access");
  assert.deepEqual(review.details.routes, ["/private-guide"]);
  assert.deepEqual(review.details.entries[0].fields, [{ label: "Password", before: "Set", after: "Updated" }]);
  assert.doesNotMatch(JSON.stringify(review), /fixture-(?:updated|prior)-verifier/);
});
test("new News rows are additions even when they share dates with legacy rows", () => {
  const old = '<NewsEntry date="2026-10-24">Existing news</NewsEntry>';
  const details = describe("components/news.mdx", old, `<NewsEntry date="2026-10-24">New news</NewsEntry>\n${old}`,
    { "pages/news.mdx": "<NewsBlock />", "home.json": JSON.stringify({ title: "Home", bodyMdx: "<NewsBlock />" }) });
  assert.equal(details.summary, "1 added");
  assert.equal(details.entries[0].title, "2026-10-24 · New news");
  assert.equal(details.entries[0].fields.find((field) => field.label === "Content").after, "New news");
  assert.deepEqual(details.routes, ["/", "/news"]);
});
test("work category and period changes are field changes, with all component consumers", () => {
  const before = '<WorksEntry entryId="work-1" category="recent" role="Instructor" period="2025 - Now">Teaching</WorksEntry>';
  const after = before.replace('category="recent"', 'category="passed"').replace('2025 - Now', '2025 - 2026');
  const details = describe("components/works.mdx", before, after, { "pages/bio.mdx": "<BioExperienceBlock />" });
  assert.equal(details.summary, "1 changed");
  assert.deepEqual(details.entries[0].fields.map((field) => field.label).sort(), ["Group", "Period"]);
  assert.deepEqual(details.routes, ["/bio", "/works"]);
});
test("adding stable IDs to legacy News does not report every existing row as removed and added", () => {
  const old = '<NewsEntry date="2026-10-24">Existing news</NewsEntry>';
  const next = old.replace("<NewsEntry", '<NewsEntry entryId="existing"');
  const details = describe("components/news.mdx", old, `${next}<NewsEntry entryId="new" date="2026-10-24">New news</NewsEntry>`);
  assert.equal(details.summary, "1 added");
  assert.equal(details.entries.length, 1);
});
test("a News entry is called by its date and its first words", () => {
  const title = (body) => describe("components/news.mdx", "", `<NewsEntry date="2026-10-24">\n${body}\n</NewsEntry>`).entries[0].title;
  assert.equal(title("Read **the paper** in [our list](/publications)."), "2026-10-24 · Read the paper in our list.");
  assert.equal(title("word ".repeat(40)), `2026-10-24 · ${"word ".repeat(18).trim()}…`);
  assert.equal(title("字".repeat(100)), `2026-10-24 · ${"字".repeat(90)}…`, "A text without spaces is cut as well");
  assert.equal(title(""), "2026-10-24 · Untitled update");
});
test("a new abstract and new links of a paper are named the way the editor names them", () => {
  const source = (paper) => JSON.stringify({ version: 1, kind: "publications", frontmatter: "---\ntitle: Papers\n---",
    entries: [{ entryId: "one", title: "One", year: "2026", ...paper }] });
  const details = describe("components/publications.mdx", source({}), source({
    abstract: "We count.", slidesUrl: "https://files.example.com/s.pdf", posterUrl: "https://files.example.com/p.pdf", videoUrl: "https://video.example.com/1",
  }));
  assert.equal(details.summary, "1 changed");
  assert.deepEqual(details.entries[0].fields.map(({ label }) => label).sort(), ["Abstract", "Poster", "Slides", "Video"]);
});
test("reordering is not confused with adding or deleting collection rows", () => {
  const a = '<TeachingEntry courseCode="A" term="2026/27 Fall Term" />';
  const b = '<TeachingEntry courseCode="B" term="2026/27 Fall Term" />';
  const details = describe("components/teaching.mdx", a + b, b + a);
  assert.equal(details.summary, "Order changed");
  assert.deepEqual(details.entries, []);
});
test("announcements review identifies content and display changes by announcement", () => {
  const a = { items: [{ id: "notice", title: "Notice", bodyMdx: "Old", scope: "home" }] };
  const b = { items: [{ ...a.items[0], bodyMdx: "New", scope: "all-public" }] };
  const details = describe("filesystem/announcements.json", JSON.stringify(a), JSON.stringify(b));
  assert.equal(details.siteWide, true);
  assert.equal(details.entries[0].title, "Notice");
  assert.deepEqual(details.entries[0].fields.map((field) => field.label), ["Content", "Display scope"]);
});
test("a new CV file is named as such in the review", () => {
  const cv = (digit) => `https://cdn.jinkunchen.com/uploads/2026/12/${digit.repeat(64)}.pdf`;
  const details = describe("filesystem/site-config.json", JSON.stringify({ siteName: "Site", cvUrl: cv("a") }), JSON.stringify({ siteName: "Site", cvUrl: cv("b") }));
  assert.deepEqual(details.fields, [{ label: "CV file", before: cv("a"), after: cv("b") }]);
});
test("malformed or custom content keeps the advanced source fallback", () => {
  const details = describe("home.json", "not json", "still not json");
  assert.equal(details.summary, "Advanced source changed");
});
test("Now review shows status fields without duplicate current history or internal identifiers", () => {
  const before = { current: { text: "Before", updatedAt: "2026-10-23T12:00:00Z" }, updates: [] };
  const after = { current: { text: "After", updatedAt: "2026-10-24T12:00:00Z" }, links: [], updates: [{ id: "internal-id", text: "After", at: "2026-10-24T12:00:00Z" }] };
  const details = describe("now.json", JSON.stringify(before), JSON.stringify(after));
  assert.deepEqual(details.fields.map((field) => field.label), ["Status", "Date"]);
  assert.deepEqual(details.entries, []);
  assert.equal(JSON.stringify(details).includes("internal-id"), false);
});

const courseSource = (schedule, more = "") => `---
title: Working with Data
course:
  code: "DEMO 1234"
  term: "Winter 2027"
${more}  schedule:
${schedule.map(([date, topic, fields = ""]) => `    - date: "${date}"\n${topic ? `      topic: "${topic}"\n` : ""}${fields}`).join("")}---
`;
const COURSE_PATH = "pages/teaching/demo1234/2027-winter.mdx";
const shownRows = ({ entries }) => entries.map(({ kind, title, fields }) => [kind, title, ...fields.map(({ label, before, after }) => `${label}: ${before || "–"} → ${after || "–"}`)]);
test("changes to a course are shown by day, in the words of the page", () => {
  const due = '      kind: "deadline"\n      time: "23:59"\n';
  const before = courseSource([
    ["2027-01-05", "Tables"], ["2027-01-07", "Charts"], ["2027-01-12", "Maps"], ["2027-01-15", "Worksheet 1", due],
  ], '  details:\n    - label: "Lectures"\n      text: "Room 1"\n');
  const after = courseSource([
    ["2027-01-05", "Tables", '      links:\n        - label: "Slides"\n          url: "/files/a.pdf"\n'],
    ["2027-01-07", "Storm day", '      kind: "off"\n'], ["2027-01-12", "Charts"], ["2027-01-14", "Maps"], ["2027-01-18", "Worksheet 1", due],
  ], '  details:\n    - label: "Lectures"\n      text: "Room 2"\n    - label: "Office hours"\n      text: "[Book a time](https://example.com/book)"\n');
  const details = describe(COURSE_PATH, before, after);
  assert.equal(details.summary, "Course details, 6 schedule changes");
  assert.deepEqual(details.fields, [{
    label: "Course details", before: "Lectures: Room 1", after: "Lectures: Room 2\nOffice hours: Book a time (https://example.com/book)",
  }]);
  assert.deepEqual(shownRows(details), [
    ["changed", "Tue, Jan 5: Tables", "Links: – → Slides (/files/a.pdf)"],
    ["added", "Thu, Jan 7: No class: Storm day", "Date: – → Thu, Jan 7", "Kind: – → No class", "Topic: – → Storm day"],
    ["changed", "Tue, Jan 12: Charts", "Topic: Maps → Charts"],
    ["added", "Thu, Jan 14: Maps", "Date: – → Thu, Jan 14", "Kind: – → Class", "Topic: – → Maps"],
    ["changed", "Mon, Jan 18: Worksheet 1 due at 23:59", "Date: Fri, Jan 15 → Mon, Jan 18"],
    ["deleted", "Thu, Jan 7: Charts", "Date: Thu, Jan 7 → –", "Kind: Class → –", "Topic: Charts → –"],
  ]);
  assert.deepEqual(details.routes, ["/teaching/demo1234/2027-winter"]);
});
test("a course that only got its values quoted has no changes to look at", () => {
  const before = courseSource([["2027-01-05", "Tables"]]);
  const details = describe(COURSE_PATH, before.replace('"2027-01-05"', "2027-01-05").replace('"Tables"', "Tables"), before);
  assert.deepEqual([details.summary, details.fields, details.entries], ["Content changed", [], []]);
});
test("a page that becomes the page of a course shows what it gained", () => {
  const details = describe(COURSE_PATH, "---\ntitle: Working with Data\n---\n", courseSource([["2027-01-05", ""]]));
  assert.equal(details.summary, "Course code, Term, 1 schedule change");
  assert.deepEqual(shownRows(details), [["added", "Tue, Jan 5: To be announced", "Date: – → Tue, Jan 5", "Kind: – → Class"]]);
});
test("an entry with a stable ID is compared with itself, not with an older one that looks alike", () => {
  const source = (first, second) => `<WorksEntry entryId="work-1" role="Instructor">${first}</WorksEntry>\n<WorksEntry role="Instructor">${second}</WorksEntry>`;
  const details = describe("components/works.mdx", source("Spring", "Fall"), source("Spring course", "Fall course"));
  assert.deepEqual(details.entries.map(({ kind, fields }) => [kind, fields.map(({ before, after }) => `${before} → ${after}`)]), [
    ["changed", ["Spring → Spring course"]], ["changed", ["Fall → Fall course"]],
  ]);
});
