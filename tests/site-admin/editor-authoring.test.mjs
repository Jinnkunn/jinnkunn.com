import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import {
  emptyNewDocument, hasNewDocumentEdits, isNewDocument, newDocumentSlug, slugFromTitle, sourceForNewContent,
} from "../../app/site-admin/site-admin-new-document.ts";
import { formFromEditablePayload, publishedDocumentHref } from "../../app/site-admin/site-admin-document-model.ts";
import { documentFieldProblems } from "../../lib/shared/document-fields.ts";
import { isBioLink, readBioTemplate, replaceBioRanges } from "../../lib/site-admin/bio-text-template.ts";
import { announcementColumnPair, announcementProblems, normalizeAnnouncement, setAnnouncementColumn, splitAnnouncementColumns } from "../../lib/shared/announcements.ts";

test("new drafts are initially empty; a change of type alone creates no recovery record", () => {
  const empty = emptyNewDocument("pages", "2026-11-28");
  assert.equal(empty.body, "");
  assert.equal(hasNewDocumentEdits({ ...empty, kind: "posts" }), false);
  assert.equal(hasNewDocumentEdits({ ...empty, body: "\n", title: " " }), false);
  for (const change of [{ title: "测试" }, { body: "一" }, { description: "first" }, { date: "" }, { visible: true }]) {
    assert.ok(hasNewDocumentEdits({ ...empty, ...change }));
    assert.ok(isNewDocument(JSON.parse(JSON.stringify({ ...empty, ...change }))));
  }
  assert.equal(isNewDocument({ ...empty, body: {} }), false);
  assert.equal(slugFromTitle(" A short title! "), "a-short-title");
  const first = slugFromTitle("第一页", "pages");
  assert.match(first, /^page-[a-z0-9]+$/);
  assert.equal(slugFromTitle(" 第一页 ", "pages"), first);
  assert.notEqual(slugFromTitle("第二页", "pages"), first);
  assert.match(slugFromTitle("实验 AI", "posts"), /^ai-[a-z0-9]+$/);
});

test("view live uses the published version even when visibility or the draft path changes", () => {
  const hidden = "---\ntitle: QA\ndraft: true\n---\nlocal";
  const live = "---\ntitle: QA\n---\npublic";
  assert.equal(publishedDocumentHref("/qa", hidden, { before: live, oldPath: "" }), "/qa");
  assert.equal(publishedDocumentHref("/qa", live, { before: hidden, oldPath: "" }), "");
  assert.equal(publishedDocumentHref("/qa", live, { before: "", oldPath: "" }), "");
  assert.equal(publishedDocumentHref("/qa", live, { before: live, oldPath: "posts/old.mdx" }), "/blog/old");
  assert.equal(publishedDocumentHref("/qa", live, { before: live, oldPath: "pages/docs/old guide.mdx" }), "/docs/old%20guide");
  assert.equal(publishedDocumentHref("/qa", hidden), "");
});

test("Bio edits change only the target source ranges, keeping unknown blocks, entities, links and JSX untouched", () => {
  const original = readFileSync(new URL("../../content/pages/bio.mdx", import.meta.url), "utf8").split("---\n").slice(2).join("---\n");
  const source = original.replace('<div className="bio-page">', '<div className="bio-page">\n\n<CustomCard data={42}><p>Protected text</p></CustomCard>');
  const fields = readBioTemplate(source);
  const runs = fields.flatMap(f => f.runs);
  const intro = runs.find(r => r.value === "Researcher, educator, and builder");
  const anchor = runs.find(r => r.link?.value === "https://www.dal.ca/");
  const section = fields.find(f => f.kind === "heading").runs[0];
  assert.ok(intro && anchor && section);
  assert.ok(runs.some(r => r.bold && r.value === "Jinkun Chen"));
  assert.ok(!runs.some(r => r.value.includes("Protected text")));
  assert.equal(replaceBioRanges(source, new Map()), source);
  const next = "研究 {A} & <B> [note]";
  const edits = new Map([[intro.start, { range: intro, value: next }], [anchor.link.start, { range: anchor.link, value: "/articles?q=one&lang=en", url: true }], [section.start, { range: section, value: "New heading" }]]);
  const result = replaceBioRanges(source, edits);
  const check = readBioTemplate(result).flatMap(f => f.runs);
  assert.ok(check.some(r => r.value === next));
  assert.ok(check.some(r => r.link?.value === "/articles?q=one&lang=en"));
  assert.equal(result, source.replace(intro.value, "研究 &#123;A&#125; &#38; &#60;B&#62; &#91;note&#93;").replace(anchor.link.value, "/articles?q=one&#38;lang=en").replace(source.slice(section.start, section.end), "New heading"));
  assert.equal(readBioTemplate("<Other><p>Do not convert</p></Other>"), null);
  assert.equal(readBioTemplate('<div className="bio-page">{missing'), null);
  assert.ok(!replaceBioRanges(source, new Map([[intro.start, { range: intro, value: "" }]])).includes(intro.value));
  assert.ok(isBioLink("https://example.test"));
  assert.ok(isBioLink("#teaching"));
  assert.ok(isBioLink("mailto:person@example.test"));
  assert.ok(!isBioLink("https://"));
  assert.ok(!isBioLink("//not-a-site-path.test"));
  assert.ok(!isBioLink("javascript:void(0)"));
});

test("old announcement separators and new named columns round-trip without confusing a divider with the column boundary", () => {
  const left = "## English\n\nA paragraph.\n\n---\n\nAnother paragraph.";
  const legacy = normalizeAnnouncement({ title: "Test", layout: "columns", bodyMdx: "A\r\n\r\n***\r\n\r\n中文" });
  assert.deepEqual(announcementColumnPair(legacy.bodyMdx), ["A", "中文"]);
  assert.equal(legacy.columnBreakAt, undefined);
  const example = ["```md", "---", "```", "", "***", "", "right"].join("\n");
  assert.deepEqual(announcementColumnPair(example), ["```md\n---\n```", "right"]);
  const edited = setAnnouncementColumn({ ...legacy, columnNames: ["EN", "中文"] }, 0, "  " + left);
  const saved = normalizeAnnouncement(JSON.parse(JSON.stringify(edited)));
  assert.deepEqual(saved.columnNames, ["EN", "中文"]);
  assert.deepEqual(splitAnnouncementColumns(saved.bodyMdx, saved.columnBreakAt), [left, "中文"]);
  const second = setAnnouncementColumn(saved, 1, "第二栏\n\n---\n\n更多");
  assert.deepEqual(announcementColumnPair(second.bodyMdx, second.columnBreakAt), [left, "第二栏\n\n---\n\n更多"]);
  const emptyLeft = normalizeAnnouncement(setAnnouncementColumn(second, 0, ""));
  assert.equal(emptyLeft.columnBreakAt, 0);
  assert.deepEqual(announcementColumnPair(emptyLeft.bodyMdx, emptyLeft.columnBreakAt), ["", "第二栏\n\n---\n\n更多"]);
  const empty = normalizeAnnouncement({ ...setAnnouncementColumn(emptyLeft, 1, ""), status: "published" });
  assert.ok(announcementProblems(empty).some(issue => issue.field === "bodyMdx"));
});

test("a new course gets its address from its code and term, and its page has nothing to repair", () => {
  const empty = emptyNewDocument("courses", "2026-11-28");
  assert.equal(hasNewDocumentEdits(empty), false);
  assert.equal(hasNewDocumentEdits({ ...empty, course: { code: "", term: "", school: "Example University" } }), false, "a suggested school is no edit");
  const form = { ...empty, title: "Information Systems", course: { code: "DEMO 1234", term: "", school: "" } };
  assert.ok(hasNewDocumentEdits(form));
  assert.ok(isNewDocument(JSON.parse(JSON.stringify(form))));
  assert.equal(newDocumentSlug(form), "", "not before the term is chosen");
  form.course.term = "Winter 2027";
  assert.equal(newDocumentSlug(form), "teaching/demo1234/2027-winter");
  assert.equal(newDocumentSlug({ ...form, slug: " teaching/other " }), "teaching/other");
  assert.equal(newDocumentSlug({ ...form, kind: "pages" }), "information-systems");

  const source = sourceForNewContent(form, "2026-12-24");
  assert.match(source, /^---\ntitle: "Information Systems"\n/);
  assert.deepEqual(documentFieldProblems(formFromEditablePayload("pages", "", { source }), "pages"), []);
  assert.equal(formFromEditablePayload("pages", "", { source }).draft, true);
  assert.equal(formFromEditablePayload("pages", "", { source }).course.term, "Winter 2027");
  assert.doesNotMatch(sourceForNewContent({ ...form, kind: "pages" }, "2026-12-24"), /course|date/, "only a course has course details");
  assert.match(sourceForNewContent({ ...form, kind: "posts", date: "" }, "2026-12-24"), /\ndate: 2026-12-24\n/);
});
