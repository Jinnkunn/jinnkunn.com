import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import {
  isMdxRuntimeCodeGenerationError,
  renderHomePreviewShellHtml,
  renderMdxPreviewHtml,
} from "../../lib/site-admin/mdx-preview-render.ts";

test("site-admin mdx preview renderer handles home columns without runtime eval", () => {
  const html = renderMdxPreviewHtml(
    [
      "---",
      'title: "Home"',
      "---",
      '<Columns count={2} variant="classicIntro">',
      "<Column>",
      "",
      "![Jinkun Chen](https://cdn.jinkunchen.com/avatar.png)",
      "",
      "</Column>",
      "<Column>",
      "",
      "Hello **world** from [Dalhousie](https://www.dal.ca/).",
      "",
      "</Column>",
      "</Columns>",
    ].join("\n"),
  );

  assert.match(html, /home-layout--variant-classicIntro/);
  assert.match(html, /home-layout__column/);
  assert.match(html, /<img src="https:\/\/cdn\.jinkunchen\.com\/avatar\.png" alt="Jinkun Chen"/);
  assert.match(html, /<strong>world<\/strong>/);
  assert.match(html, /class="notion-link link"/);
});

test("site-admin home preview shell includes classic page frame", () => {
  const html = renderHomePreviewShellHtml({
    title: "Hi there!",
    bodyMdx: "Body",
  });

  assert.match(html, /id="main-content"/);
  assert.match(html, /page__index/);
  assert.match(html, /notion-header__title/);
  assert.match(html, /class="mdx-post__body ds-prose"/);
});

test("site-admin mdx preview renderer detects Cloudflare codegen failures", () => {
  assert.equal(
    isMdxRuntimeCodeGenerationError(
      new Error("Code generation from strings disallowed for this context"),
    ),
    true,
  );
  assert.equal(isMdxRuntimeCodeGenerationError(new Error("ordinary MDX syntax error")), false);
});

test("site-admin mdx preview renderer explains the BIO experience shortcode", () => {
  const html = renderMdxPreviewHtml(
    '<BioExperienceBlock teachingLimit={3} worksLimit={3} />',
  );

  assert.match(html, /Teaching and experience summary/);
  assert.doesNotMatch(html, /BioExperienceBlock/);
});

test("site-admin mdx preview renderer shows a course with the same lines as the site", () => {
  const html = renderMdxPreviewHtml(
    '<TeachingEntry term="2026/27 Fall Term" period="Sep 2026 - Dec 2026" role="TA" courseCode="DEMO 1" courseName="Testing" courseUrl="https://example.com/demo" instructor="Dr. Example" />',
  );
  assert.equal(html.replace(/^<p [^>]*>|<\/p>$/g, ""), [
    "<strong>DEMO 1 Testing</strong>",
    "<span>TA with Dr. Example</span>",
    "<span>2026/27 Fall Term, Sep 2026 - Dec 2026</span>",
    '<a class="notion-link link" href="https://example.com/demo">Course page</a>',
  ].join("<br />"));
});

test("site-admin generic mdx preview endpoint prefers the published renderer with a static fallback", () => {
  const source = fs.readFileSync("app/api/site-admin/preview/mdx/route.ts", "utf8");
  assert.ok(source.includes("compilePostMdx"));
  assert.ok(source.includes("postMdxComponents"));
  assert.ok(source.includes("renderMdxPreviewHtml"));
  assert.ok(source.includes("site-admin-mdx-preview"));
  assert.ok(source.includes("MAX_SOURCE_LENGTH"));
  assert.ok(source.includes('renderer: "runtime-mdx-preview"'));
  assert.ok(source.includes('renderer: "static-mdx-preview"'));
  assert.ok(source.includes("isMdxRuntimeCodeGenerationError"));
});

test("site-admin markdown editor requests the generic mdx preview endpoint", () => {
  const source = fs.readFileSync("app/site-admin/site-admin-markdown-editor.tsx", "utf8");
  assert.ok(source.includes('fetch("/api/site-admin/preview/mdx"'));
  assert.ok(source.includes("dangerouslySetInnerHTML"));
  assert.ok(source.includes("Rendering preview"));
  assert.ok(source.includes("Approximate preview"));
});
