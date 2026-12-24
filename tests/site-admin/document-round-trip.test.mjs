import test from "node:test";
import assert from "node:assert/strict";
import matter from "gray-matter";
import { formFromEditablePayload, sourceForEditedContent, restoreDocumentForm } from "../../app/site-admin/site-admin-document-model.ts";

const source = '---\n# Preserve this note\ntitle: Original # keep title note\ndate: 2026-10-26\ndescription: ""\ntags: ["research, methods", ai]\ncustomSeo:\n  canonical: /original\n  flags: [one, two]\n---\n\nA long paragraph that must not become an explicitly empty description.\n\n';
test("opening and saving an untouched document preserves exact source bytes", () => {
  for (const original of [source, source.replace(/\n/g, "\r\n"), "Body without frontmatter\n"]) {
    const form = formFromEditablePayload("posts", "test", { source: original });
    assert.equal(sourceForEditedContent("posts", form), original);
  }
});
test("body edits leave the complete original header intact", () => {
  const form = formFromEditablePayload("posts", "test", { source });
  const updated = sourceForEditedContent("posts", { ...form, body: "New body with trailing spaces.  \n" });
  assert.equal(updated.slice(0, updated.indexOf("New body")), source.slice(0, source.length - form.body.length));
  assert.ok(updated.endsWith("spaces.  \n"));
  assert.deepEqual(matter(updated).data.tags, ["research, methods", "ai"]);
});
test("metadata edits preserve unknown nested fields, comments and empty values", () => {
  const form = formFromEditablePayload("posts", "test", { source });
  const updated = sourceForEditedContent("posts", { ...form, title: "Changed title" });
  assert.equal(matter(updated).data.title, "Changed title");
  assert.deepEqual(matter(updated).data.customSeo, matter(source).data.customSeo);
  assert.equal(matter(updated).data.description, "");
  assert.ok(updated.includes("# Preserve this note")); assert.ok(updated.includes("# keep title note"));
});
test("explicitly empty or missing descriptions never hydrate from computed summaries", () => {
  for (const original of [source, source.replace('description: ""\n', "")]) {
    const form = formFromEditablePayload("posts", "test", { source: original, description: "Computed summary" });
    assert.equal(form.description, "");
    const updated = sourceForEditedContent("posts", { ...form, title: "Edited title" });
    assert.equal(Object.hasOwn(matter(updated).data, "description"), original.includes("description:"));
  }
});
test("clearing optional fields is retained and a new header can be added", () => {
  const page = formFromEditablePayload("pages", "test", { source: '---\ntitle: Page\nupdated: 2026-10-26\ndescription: Before\n---\nBody' });
  const updated = matter(sourceForEditedContent("pages", { ...page, updated: "", description: "" })).data;
  assert.equal(updated.updated, ""); assert.equal(updated.description, "");
  const empty = formFromEditablePayload("posts", "new", { source: "Body" });
  assert.equal(matter(sourceForEditedContent("posts", { ...empty, title: "New", date: "2026-10-26" })).data.title, "New");
});
test("older recovery copies retain their original unknown metadata", () => {
  const form = formFromEditablePayload("posts", "test", { source });
  delete form.sourceBase;
  const restored = restoreDocumentForm("posts", { ...form, title: "Recovered" }, source);
  assert.deepEqual(matter(sourceForEditedContent("posts", restored)).data.customSeo, matter(source).data.customSeo);
});

const course = `---
# Winter
title: Working with Data
course:
  code: "DEMO 1234"
  term: "Winter 2027"
  schedule:
    - date: "2027-01-05"
      topic: "What data can answer"
customSeo: { canonical: /original }
---

Hello.
`;
const edit = (source, change) => {
  const form = formFromEditablePayload("pages", "test", { source });
  return sourceForEditedContent("pages", { ...form, course: change(structuredClone(form.course)) });
};
test("a course is stored with quoted values and leaves the rest of the header alone", () => {
  const url = `https://example.com/${"a-long-path/".repeat(12)}slides.pdf?download=1&name=Week 1: intro`.replaceAll(" ", "%20");
  const updated = edit(course, (value) => {
    value.schedule.push({ date: "2027-01-07", kind: "deadline", topic: 'Read "On tables": part 1 # not a comment', time: "10:05", links: [{ label: "Slides", url }] });
    value.schedule.push({ date: "", kind: "class", topic: "", time: "", links: [] });
    return value;
  });
  assert.equal(updated, course.replace('answer"\n', `answer"
    - date: "2027-01-07"
      kind: "deadline"
      topic: "Read \\"On tables\\": part 1 # not a comment"
      time: "10:05"
      links:
        - label: "Slides"
          url: "${url}"
`));
  const reopened = formFromEditablePayload("pages", "test", { source: updated });
  assert.equal(reopened.course.schedule[1].time, "10:05");
  assert.equal(sourceForEditedContent("pages", reopened), updated, "opening it again changes nothing");
});
test("a course that was not really changed keeps the exact source", () => {
  const unquoted = course.replaceAll(/"(DEMO 1234|Winter 2027|2027-01-05|What data can answer)"/g, "$1");
  for (const source of [course, unquoted, course.replace(/\n/g, "\r\n")]) {
    assert.equal(edit(source, (value) => value), source);
    assert.equal(edit(source, (value) => ({ ...value, code: "DEMO 1234 ", schedule: [...value.schedule, { date: "", kind: "class", topic: " ", time: "", links: [] }] })), source,
      "an empty row is not a change yet");
  }
});
test("a page can become the page of a course, and an ordinary page again", () => {
  const plain = "---\ntitle: Notes\n---\nText\n";
  const empty = { code: "", term: "", school: "", details: [], links: [], weeks: [], schedule: [] };
  assert.equal(formFromEditablePayload("pages", "test", { source: plain }).course, null);
  assert.equal(edit(plain, () => ({ ...empty, code: "DEMO 1234" })), '---\ntitle: Notes\ncourse:\n  code: "DEMO 1234"\n---\nText\n');
  assert.ok(formFromEditablePayload("pages", "test", { source: edit(plain, () => empty) }).course, "it is one even before anything is filled in");
  assert.deepEqual(matter(edit(course, () => null)).data, { title: "Working with Data", customSeo: { canonical: "/original" } });
  assert.equal(edit(edit(plain, () => empty), () => null), plain);
});
test("recovery copies from before courses existed leave the course alone", () => {
  const { course: _, ...form } = formFromEditablePayload("pages", "test", { source: course });
  const restored = restoreDocumentForm("pages", { ...form, title: "Recovered" }, course);
  assert.deepEqual(restored.course.schedule.map(({ topic }) => topic), ["What data can answer"]);
  assert.equal(sourceForEditedContent("pages", restored), course.replace("Working with Data", "Recovered"));
});
test("posts have no course", () => {
  const form = formFromEditablePayload("posts", "test", { source: course });
  assert.equal("course" in form, false);
  assert.equal(sourceForEditedContent("posts", { ...form, title: "Changed" }), course.replace("Working with Data", "Changed"));
});
