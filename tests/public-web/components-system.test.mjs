import test from "node:test";
import assert from "node:assert/strict";
import { parseFragment, serialize } from "parse5";

import {
  SITE_COMPONENT_DEFINITIONS,
  getSiteComponentDefinition,
} from "../../lib/site-admin/component-registry.ts";
import {
  findComponentUsagesInSources,
} from "../../lib/components/usage.ts";
import { parseTeachingComponentDraft, serializeTeachingComponentDraft } from "../../app/site-admin/site-admin-structured-collection-model.ts";
import { renderMdxPreviewHtml } from "../../lib/site-admin/mdx-preview-render.ts";
import {
  parseNewsEntries,
  parseNewsFeedItems,
  parsePublicationsEntries,
  parseTeachingEntries,
  parseWorksEntries,
  summarizeComponentEntries,
} from "../../lib/components/parse.ts";

test("components-system: registry defines the four shared collections", () => {
  assert.deepEqual(
    SITE_COMPONENT_DEFINITIONS.map((item) => item.name),
    ["news", "teaching", "publications", "works"],
  );
  assert.equal(getSiteComponentDefinition("news").embedTag, "NewsBlock");
  assert.equal(getSiteComponentDefinition("works").sourcePath, "content/components/works.mdx");
});

test("components-system: shared parsers extract collection entries", () => {
  const news = parseNewsEntries(`
---
title: "News"
---

<NewsEntry entryId="news-alpha" date="2026-01-02">
Newer
</NewsEntry>

<NewsEntry date="2025-12-31">
Older
</NewsEntry>
`);
  assert.deepEqual(news.map((entry) => entry.dateIso), ["2026-01-02", "2025-12-31"]);
  assert.equal(news[0].entryId, "news-alpha");

  const teaching = parseTeachingEntries(
    '<TeachingEntry entryId="teaching-alpha" term="Fall" period="Sep-Dec" role="Instructor" courseCode="CSCI3141" courseName="Foundations" />',
  );
  assert.equal(teaching[0].courseCode, "CSCI3141");
  assert.equal(teaching[0].entryId, "teaching-alpha");

  const publications = parsePublicationsEntries(
    '<PublicationsEntry data=\'{"entryId":"publication-alpha","title":"Paper","year":"2026","url":"","labels":[]}\' />',
  );
  assert.equal(publications[0].title, "Paper");
  assert.equal(publications[0].entryId, "publication-alpha");

  const works = parseWorksEntries(
    '<WorksEntry entryId="works-alpha" category="passed" role="Researcher" period="2024">Body</WorksEntry>',
  );
  assert.equal(works[0].category, "passed");
  assert.equal(works[0].body, "Body");
  assert.equal(works[0].entryId, "works-alpha");
});

test("components-system: news feed parser preserves entry dividers", () => {
  const items = parseNewsFeedItems(`
---
title: "News"
---

<NewsEntry date="2026-01-02">
Newer
</NewsEntry>

---

<NewsEntry date="2025-12-31">
Older
</NewsEntry>
`);

  assert.deepEqual(
    items.map((item) => item.type),
    ["entry", "divider", "entry"],
  );
  assert.equal(items[0].entry.dateIso, "2026-01-02");
  assert.equal(items[2].entry.dateIso, "2025-12-31");
});

test("teaching notes stay with their course across an editor save and preview", () => {
  const source = [
    '<TeachingEntry entryId="ta" term="Fall" courseCode="NLP">',
    "", "**Lab**: compare both outputs.", "", "</TeachingEntry>",
    "", '<TeachingEntry entryId="marker" term="Winter" courseCode="DB" />',
    "", '<TeachingEntry entryId="instructor" term="Fall" courseCode="DS">',
    "", "Course evaluation: 23 responses.", "", "</TeachingEntry>",
  ].join("\n");
  const draft = parseTeachingComponentDraft(source);
  const reordered = serializeTeachingComponentDraft({ ...draft, items: [...draft.items].reverse() });
  assert.deepEqual(parseTeachingEntries(reordered).map(({ entryId, body }) => [entryId, body]), [
    ["instructor", "Course evaluation: 23 responses."], ["marker", undefined], ["ta", "**Lab**: compare both outputs."],
  ]);
  const rows = parseFragment(renderMdxPreviewHtml(source)).childNodes;
  assert.deepEqual(rows.map((row) => row.tagName), ["div", "p", "div"]);
  assert.match(serialize(rows[1]), /DB/);
  for (const [row, course, notes] of [[rows[0], /NLP/, /<strong>Lab<\/strong>/], [rows[2], /DS/, /23 responses/]]) {
    const [label, disclosure] = row.childNodes;
    assert.match(serialize(label), course);
    assert.equal(disclosure.tagName, "details");
    assert.equal(disclosure.attrs.some(({ name }) => name === "open"), false);
    const [summary, body] = disclosure.childNodes;
    assert.equal(summary.tagName, "summary");
    assert.match(summary.attrs.find(({ name }) => name === "aria-label").value, course);
    assert.match(serialize(summary), /<span class="notion-toggle__trigger_icon" aria-hidden="true"><span>‣<\/span><\/span>/);
    assert.match(serialize(body), notes);
  }
});

test("components-system: usage graph maps embed tags to routes", () => {
  const usage = findComponentUsagesInSources([
    {
      kind: "page",
      sourcePath: "content/pages/news.mdx",
      routePath: "/news",
      title: "News",
      source: "<NewsBlock />",
    },
    {
      kind: "home",
      sourcePath: "content/home.json",
      routePath: "/",
      title: "Home",
      source: "<WorksBlock limit={2} />",
    },
  ]);
  assert.equal(usage.news[0].routePath, "/news");
  assert.equal(usage.works[0].routePath, "/");
  assert.deepEqual(usage.teaching, []);
});

test("components-system: entry summaries stay compact", () => {
  const summary = summarizeComponentEntries(
    "teaching",
    '<TeachingEntry term="Fall" period="Sep-Dec" role="Instructor" courseCode="CSCI3141" courseName="Foundations" courseUrl="/teaching/archive/course" />',
  );
  assert.equal(summary.count, 1);
  assert.equal(summary.rows[0].title, "CSCI3141 · Foundations");
  assert.equal(summary.rows[0].href, "/teaching/archive/course");
});
