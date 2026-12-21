import assert from "node:assert/strict";
import test from "node:test";

import { createProcessor } from "@mdx-js/mdx";
import { toString } from "mdast-util-to-string";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";

import { isPdfFile, pdfLinkText, pdfMarkdownLink } from "../../lib/shared/pdf-assets.ts";

const URL = `https://cdn.jinkunchen.com/uploads/2026/12/${"a".repeat(64)}.pdf`;
// The same Markdown extensions as lib/posts/compile.ts.
const parser = createProcessor({ remarkPlugins: [[remarkFrontmatter, ["yaml"]], remarkGfm, remarkMath] });

test("a PDF link reads as its file name, whatever characters that name has", () => {
  for (const name of [
    "Sample CV 2026.pdf", "论文草稿.pdf", "A {b} <c> $x$.pdf", "Paper [draft] (v2).pdf",
    "50% ~~off~~ & `code` \\ *new*.pdf", "&copy; 2026 !.pdf", "www.example.com.pdf",
  ]) {
    const [paragraph, ...rest] = parser.parse(`See ${pdfMarkdownLink(name, URL)}.\n`).children;
    assert.deepEqual(rest, [], name);
    assert.deepEqual(paragraph.children.map((node) => node.type), ["text", "link", "text"], name);
    assert.equal(paragraph.children[1].url, URL, name);
    assert.equal(toString(paragraph.children[1]), name.slice(0, -".pdf".length), name);
  }
});

test("PDF link text drops the extension and file-name separators", () => {
  assert.equal(pdfLinkText("lecture_notes-week-1.PDF"), "lecture notes week 1");
  assert.equal(pdfLinkText("_.pdf"), "PDF");
});

test("the browser's file type decides which upload path a file takes", () => {
  assert.equal(isPdfFile({ name: "cv.pdf", type: "application/pdf" }), true);
  assert.equal(isPdfFile({ name: "CV.PDF", type: "" }), true);
  assert.equal(isPdfFile({ name: "cv.pdf", type: "image/png" }), false);
  assert.equal(isPdfFile({ name: "photo.png", type: "image/png" }), false);
});
