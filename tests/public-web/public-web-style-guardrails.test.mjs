import test from "node:test";
import assert from "node:assert/strict";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import {
  parseNewsEntries,
  parsePublicationsEntries,
  parseTeachingEntries,
} from "../../lib/components/parse.ts";

const ROOT = process.cwd();
const ICON_LINK_REGISTRY = JSON.parse(
  fsSync.readFileSync(path.join(ROOT, "lib/shared/icon-link-registry.json"), "utf8"),
);

async function read(relPath) {
  return await fs.readFile(path.join(ROOT, relPath), "utf8");
}

test("public-web-style-guardrails: shared footer keeps logo and socials without a mascot or reserved row", async () => {
  const footer = await read("components/site-footer.tsx");
  const css = await read("app/(classic)/runtime-polish.css");
  assert.doesNotMatch(footer, /super-footer__mascot|jinnkunn-footer-mascot/);
  assert.doesNotMatch(css, /mascot/);
  assert.match(footer, /super-footer__logo/);
  assert.match(footer, /super-footer__icons/);
  assert.match(css, /grid-template-areas:\s*"logo logo logo"\s*"icons icons icons";/);
});

function assertIncludes(source, expected, label) {
  assert.ok(source.includes(expected), `${label} should include ${expected}`);
}

function assertExcludes(source, forbidden, label) {
  assert.ok(!source.includes(forbidden), `${label} should not include ${forbidden}`);
}

async function collectFiles(dirPath, predicate) {
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const entryPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(entryPath, predicate)));
      continue;
    }
    if (predicate(entryPath)) {
      files.push(entryPath);
    }
  }

  return files;
}

async function collectEditableContentSources() {
  const sources = [
    {
      relPath: "content/home.json",
      source: JSON.parse(await read("content/home.json")).bodyMdx ?? "",
    },
  ];

  for (const dir of ["content/pages", "content/components", "content/posts"]) {
    const absDir = path.join(ROOT, dir);
    const files = await collectFiles(absDir, (filePath) => filePath.endsWith(".mdx"));
    for (const filePath of files) {
      sources.push({
        relPath: path.relative(ROOT, filePath),
        source: await fs.readFile(filePath, "utf8"),
      });
    }
  }

  return sources;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matcherToRegExp(matcher) {
  if (matcher.kind === "contains") {
    return new RegExp(escapeRegExp(matcher.value));
  }
  if (matcher.kind === "prefix") {
    return new RegExp(`^${escapeRegExp(matcher.value)}`);
  }
  return new RegExp(`^${escapeRegExp(matcher.value).replace(/\/$/, "")}\\/?(?:[#?].*)?$`);
}

const KNOWN_ICON_LINK_TARGETS = ICON_LINK_REGISTRY.flatMap((entry) =>
  entry.matchers.map(matcherToRegExp),
);

function hrefSelector(matcher) {
  if (matcher.kind === "contains") return `href*="${matcher.value}"`;
  if (matcher.kind === "prefix") return `href^="${matcher.value}"`;
  return `href="${matcher.value}"`;
}

function explicitIconSelector(entry) {
  const preferred =
    entry.matchers.find((matcher) => matcher.value.startsWith("https://www.")) ??
    entry.matchers.find((matcher) => matcher.kind === "exact") ??
    entry.matchers[0];
  return `span[data-link-style="icon"] > a[${hrefSelector(preferred)}].notion-link.link:before`;
}

test("public-web-style-guardrails: public content links keep Notion link classes", async () => {
  const richTextRenderer = await read("scripts/content/notion-sync/render-rich-text.mjs");
  const mdxComponents = await read("components/posts-mdx/components.tsx");
  const classicLink = await read("components/classic/classic-link.tsx");

  assertIncludes(
    richTextRenderer,
    'class="notion-link link"',
    "Notion sync rich-text renderer",
  );
  assertIncludes(
    mdxComponents,
    'joinClassNames("notion-link link", className)',
    "MDX link component",
  );
  assertIncludes(
    classicLink,
    'className = "notion-link link"',
    "ClassicLink default class",
  );
});

test("public-web-style-guardrails: static public navigation uses document requests", async () => {
  const sources = await Promise.all([
    read("components/site-nav.tsx"),
    read("components/ui/nav-item.tsx"),
    read("components/blog-index/blog-index-list.tsx"),
    read("components/classic/classic-breadcrumbs.tsx"),
    read("components/posts-mdx/post-view.tsx"),
    read("components/posts-mdx/page-view.tsx"),
    // The links of the not-found, error, and password pages.
    read("components/ui/button.tsx"),
  ]);

  for (const source of sources) {
    assertExcludes(source, 'from "next/link"', "Public static navigation");
  }
});

test("public-web-style-guardrails: no key adds something to an address", async () => {
  // The HTML repeats the keys of server components, and Google visits whatever
  // looks like an address there: "/now-0" and "/blog:1" were reported as missing.
  const files = await Promise.all(["components", "app"].map((dir) => fs.readdir(path.join(ROOT, dir), { recursive: true })
    .then((names) => names.filter((name) => name.endsWith(".tsx")).map((name) => path.join(dir, name)))));
  for (const file of files.flat()) {
    if (file.includes("site-admin")) continue;
    assert.doesNotMatch(await read(file), /\bkey=\{`\$\{[^}]*\b(?:href|url|route|path|pathname)\b[^}]*\}[^`]/i, file);
  }
});

test("public-web-style-guardrails: monochrome text contract follows the accessible design token", async () => {
  const css = await read("app/design-system.css");
  const script = await read("scripts/qa/production-style-regression.mjs");
  const token = css.match(/--ds-monochrome-text-muted:\s*([^;]+);/)?.[1];
  const expected = script.match(/const MONOCHROME_NOTION_GRAY_TEXT_COLOR = "([^"]+)"/)?.[1];
  assert.ok(token);
  assert.equal(expected, token);
});

test("public-web-style-guardrails: visual contracts cover the public route matrix", async () => {
  const classicContract = await read("scripts/qa/classic-style-contract.mjs");
  const productionContract = await read("scripts/qa/production-style-regression.mjs");
  const requiredRoutes = [
    "/",
    "/news",
    "/publications",
    "/works",
    "/teaching",
    "/blog",
    "/bio",
    "/connect",
    "/chen",
  ];

  for (const route of requiredRoutes) {
    assertIncludes(classicContract, `path: "${route}"`, `Classic style contract route ${route}`);
    assertIncludes(
      productionContract,
      `path: "${route}"`,
      `Production style regression route ${route}`,
    );
  }

  for (const expected of [
    "LINK_STYLE_PROBES",
    "CLASSIC_LINK_OPACITY",
    "gray text color drifted from the Notion gray mark contract",
    "Homepage body paragraphs should use the standard 12px gap",
    "Text block",
    "Bulleted list item",
    "Toggle block",
    "News inline link",
    "Works internal link",
    "bio-intro__links a",
    "Connect profile link",
  ]) {
    assertIncludes(productionContract, expected, "Production style regression probes");
  }
});

test("public-web-style-guardrails: classic list pages keep production Notion markup", async () => {
  const sources = {
    // News rendering lives on the per-entry `<NewsEntry>` MDX component
    // since `content/pages/news.mdx` is the source of truth — `<NewsBlock />`
    // re-uses the same entry component for embeds (e.g. Home top-N).
    news: await read("components/posts-mdx/news-entry.tsx"),
    works: await read("components/posts-mdx/works-entry.tsx"),
    publications: await read("components/publications/publication-list.tsx"),
    blog: await read("components/blog-index/blog-index-list.tsx"),
  };

  assertIncludes(sources.news, "news-entry__body mdx-post__body", "News entry");
  assertIncludes(sources.works, "notion-toggle closed works-toggle", "Works entry");
  assertIncludes(sources.publications, 'className="pub-entry"', "Publications page");
  assertExcludes(
    sources.publications,
    "notion-toggle",
    "Publications page, which shows the authors without a click",
  );
  assertIncludes(sources.blog, "notion-collection inline", "Blog index");
  assertIncludes(
    sources.blog,
    "notion-collection-list__item",
    "Blog index collection item",
  );

  for (const [name, source] of Object.entries(sources)) {
    assertExcludes(source, "@/components/ui/list-row", `${name} page`);
    assertExcludes(source, "@/components/ui/card", `${name} page`);
    assertExcludes(source, "ListRow", `${name} page`);
    assertExcludes(source, "<Card", `${name} page`);
  }
});

test("public-web-style-guardrails: data-page entry components keep legacy Notion markup", async () => {
  // After the news / works / teaching / publications panel-to-MDX
  // migration, each row on those pages renders through a per-entry
  // server component. The component source is the contract the
  // existing CSS in app/(classic)/{news,works,teaching,publications}.css
  // hangs off — keep the class strings load-bearing so a future
  // refactor that drops one breaks here, not in production.
  const newsEntry = await read("components/posts-mdx/news-entry.tsx");
  // The date label demoted from <h3> to <div> (a date is not a document
  // heading) and gained `news-entry__date`, which carries the margin-top the
  // h3 tag used to supply. The two legacy classes still have to be there.
  assertIncludes(
    newsEntry,
    'className="notion-heading notion-semantic-string news-entry__date"',
    "NewsEntry date label",
  );
  assertIncludes(
    newsEntry,
    'className="news-entry__body mdx-post__body"',
    "NewsEntry body wrapper",
  );

  const worksEntry = await read("components/posts-mdx/works-entry.tsx");
  assertIncludes(
    worksEntry,
    'className="notion-toggle closed works-toggle"',
    "WorksEntry toggle wrapper",
  );
  assertIncludes(
    worksEntry,
    'className="mdx-post__body works-toggle__body"',
    "WorksEntry body class",
  );
  assertIncludes(
    worksEntry,
    'className="highlighted-background bg-yellow"',
    "WorksEntry affiliation highlight",
  );

  const teachingEntry = await read("components/posts-mdx/teaching-entry.tsx");
  assertIncludes(
    teachingEntry,
    'className="notion-list-item notion-semantic-string teaching-item"',
    "TeachingEntry list item",
  );
  assertIncludes(
    teachingEntry,
    'className="highlighted-color color-gray"',
    "TeachingEntry muted spans",
  );

  const teachingLinks = await read("components/posts-mdx/teaching-links.tsx");
  assertIncludes(
    teachingLinks,
    'className="teaching-link-divider"',
    "TeachingLinks divider class",
  );
  assertIncludes(
    teachingLinks,
    'className="notion-text notion-text__content notion-semantic-string teaching-footer-links"',
    "TeachingLinks footer wrapper",
  );

  const teachingPage = await read("content/pages/teaching.mdx");
  assertIncludes(teachingPage, "<TeachingBlock", "Teaching page teaching block");
  assertExcludes(
    teachingPage,
    "<TeachingLinks",
    "Teaching page legacy link-row component",
  );

  const publicationsEntry = await read("components/publications/publication-list.tsx");
  assertIncludes(
    publicationsEntry,
    'className="pub-title-line notion-semantic-string"',
    "PublicationsEntry title line",
  );
  assertIncludes(
    publicationsEntry,
    'className="pub-details notion-semantic-string"',
    "PublicationsEntry lines below the title",
  );
  assertIncludes(
    publicationsEntry,
    'className="pub-authors highlighted-color color-gray"',
    "PublicationsEntry authors",
  );
  assertIncludes(
    publicationsEntry,
    'className="pub-type-tag" variant="outline"',
    "PublicationsEntry uses neutral type badges",
  );
  assertIncludes(
    publicationsEntry,
    "PublicationHighlightBadge",
    "PublicationsEntry highlight badge",
  );
  assertIncludes(
    publicationsEntry,
    'className="pub-venue-line highlighted-color color-gray"',
    "PublicationsEntry additional venue metadata",
  );

  const profileLinks = await read("components/posts-mdx/publications-profile-links.tsx");
  assertIncludes(
    profileLinks,
    'className="highlighted-background bg-yellow"',
    "PublicationsProfileLinks highlight",
  );
  assertIncludes(
    profileLinks,
    'className="teaching-link-divider"',
    "PublicationsProfileLinks divider (shared with teaching)",
  );
});

test("public-web-style-guardrails: data-page entry components are registered for MDX use", async () => {
  // The page MDX (`content/pages/{news,works,teaching,publications}.mdx`)
  // can only render `<NewsEntry>` etc. if the matching component is
  // exposed via postMdxComponents; otherwise MDX falls through to the
  // raw HTML element name and we lose all the per-entry rendering.
  const components = await read("components/posts-mdx/components.tsx");
  for (const symbol of [
    "NewsEntry",
    "WorksEntry",
    "TeachingEntry",
    "TeachingLinks",
    "PublicationsEntry",
    "PublicationsProfileLinks",
  ]) {
    assertIncludes(
      components,
      `import { ${symbol} }`,
      `postMdxComponents imports ${symbol}`,
    );
    // The literal string `\n  Foo,` is how the component is registered
    // in the exported map (one symbol per line, two-space indent).
    assertIncludes(components, `\n  ${symbol},`, `postMdxComponents registers ${symbol}`);
  }
});

test("public-web-style-guardrails: bio experience summary uses shared structured data", async () => {
  const bio = await read("content/pages/bio.mdx");
  const components = await read("components/posts-mdx/components.tsx");
  const block = await read("components/posts-mdx/bio-experience-block.tsx");

  assertIncludes(bio, "<BioExperienceBlock", "BIO embeds the experience summary");
  assertIncludes(
    components,
    'import { BioExperienceBlock }',
    "postMdxComponents imports BioExperienceBlock",
  );
  assertIncludes(
    components,
    "\n  BioExperienceBlock,",
    "postMdxComponents registers BioExperienceBlock",
  );
  assertIncludes(block, "loadTeachingEntries()", "BIO summary loads Teaching data");
  assertIncludes(block, "loadWorksEntries()", "BIO summary loads Works data");
});

test("public-web-style-guardrails: data-page files split between pages (shortcode) and components (entries)", async () => {
  // After the Components migration: each public route page MDX
  // contains a single `<{Name}Block />` shortcode (no inline entries),
  // and the matching `content/components/{name}.mdx` holds the entries.
  // Publications may use the structured JSON format at the same path.
  const news = await read("content/pages/news.mdx");
  assertIncludes(news, "<NewsBlock", "news.mdx embeds the NewsBlock shortcode");
  assertIncludes(news, 'title: "News"', "news.mdx frontmatter title");
  const newsComponent = await read("content/components/news.mdx");
  assert.ok(
    parseNewsEntries(newsComponent).length > 0,
    "components/news.mdx contains dated NewsEntry blocks",
  );

  const works = await read("content/pages/works.mdx");
  assertIncludes(works, "<WorksBlock", "works.mdx embeds the WorksBlock shortcode");
  // The "Recent Works" / "Past Works" headings are now emitted by
  // WorksBlock itself; verify the block source carries them so the
  // visual output stays identical.
  const worksBlock = await read("components/posts-mdx/works-block.tsx");
  assertIncludes(worksBlock, "Recent Works", "works-block emits Recent Works heading");
  assertIncludes(worksBlock, "Past Works", "works-block emits Past Works heading");
  const worksComponent = await read("content/components/works.mdx");
  assertIncludes(
    worksComponent,
    "<WorksEntry",
    "components/works.mdx contains WorksEntry blocks",
  );
  assertIncludes(
    worksComponent,
    'category="',
    "components/works.mdx categorizes WorksEntry blocks",
  );

  const teaching = await read("content/pages/teaching.mdx");
  assertIncludes(
    teaching,
    "<TeachingBlock",
    "teaching.mdx embeds the TeachingBlock shortcode",
  );
  // The legacy `<ul className="notion-bulleted-list teaching-list">`
  // wrapper is now emitted by TeachingBlock itself.
  const teachingBlock = await read("components/posts-mdx/teaching-block.tsx");
  assertIncludes(
    teachingBlock,
    'className="notion-bulleted-list teaching-list"',
    "teaching-block wraps entries in the legacy <ul>",
  );
  const teachingComponent = await read("content/components/teaching.mdx");
  assert.ok(
    parseTeachingEntries(teachingComponent).some((entry) => entry.term),
    "components/teaching.mdx contains TeachingEntry blocks with a term",
  );

  const publications = await read("content/pages/publications.mdx");
  assertIncludes(
    publications,
    "<PublicationsBlock",
    "publications.mdx embeds the PublicationsBlock shortcode",
  );
  assertIncludes(
    publications,
    'data-link-style="icon"',
    "publications.mdx contains inline icon profile links",
  );
  assertExcludes(
    publications,
    "<PublicationsProfileLinks",
    "publications.mdx legacy profile links block",
  );
  const publicationsComponent = await read("content/components/publications.mdx");
  assert.ok(
    parsePublicationsEntries(publicationsComponent).length > 0,
    "components/publications.mdx contains readable publication entries",
  );
});

test("public-web-style-guardrails: publication highlights render as badges, not raw bracket text", async () => {
  const highlightBadge = await read("components/publications/publication-highlight-badge.tsx");
  const publicationsEntry = await read("components/posts-mdx/publications-entry.tsx");
  const publicationList = await read("components/publications/publication-list.tsx");
  const publicationsCss = await read("app/(classic)/publications.css");

  assertIncludes(highlightBadge, "Oral presentation", "Publication highlight oral label");
  assertIncludes(highlightBadge, "ds-status-marker--tone-warning", "Publication highlight tone");
  assertIncludes(
    highlightBadge,
    "pub-highlight-dot ds-status-marker__dot",
    "Publication highlight subtle marker",
  );
  assertIncludes(
    highlightBadge,
    'className="pub-highlight-badge ds-status-marker ds-status-marker--tone-warning"',
    "Publication highlight CSS hook",
  );

  assertIncludes(publicationsEntry, "<PublicationRow", "Inline entries share the publication row");
  assertIncludes(publicationList, "PublicationHighlightBadge", "Shared row highlight component");
  assertIncludes(publicationList, "hasMetadata", "Shared row metadata gate");
  assertExcludes(publicationList, "[{highlight}]", "No raw highlight brackets");

  assertIncludes(publicationsCss, ".pub-highlight-badge", "Publication highlight badge CSS");
  assertIncludes(publicationsCss, ".pub-meta-line", "Publication metadata line CSS");
  assertIncludes(publicationsCss, "--ds-status-marker-dot-size", "Publication highlight marker token");
});

test("public-web-style-guardrails: data-page embed blocks read from components, not pages or legacy JSON", async () => {
  // The four `<NewsBlock />` / `<WorksBlock />` / `<TeachingBlock />` /
  // `<PublicationsBlock />` MDX components must read entries from
  // `content/components/{name}.mdx` (the dedicated component file
  // edited via the admin Components panel). Catch any regression that
  // re-points at the public page MDX or re-imports the deleted JSON.
  const directBlocks = {
    news: await read("components/posts-mdx/news-block.tsx"),
    publications: await read("components/posts-mdx/publications-block.tsx"),
  };
  for (const [name, source] of Object.entries(directBlocks)) {
    assertIncludes(
      source,
      `readComponentSource("${name}")`,
      `${name}-block reads its source path from the component registry`,
    );
    assertIncludes(
      source,
      "@/lib/components/parse",
      `${name}-block uses the shared component parser`,
    );
    assertExcludes(
      source,
      `@/content/${name}.json`,
      `${name}-block must not import the deleted JSON`,
    );
  }

  const sharedSource = await read("lib/components/source.ts");
  const sharedBlocks = {
    works: await read("components/posts-mdx/works-block.tsx"),
    teaching: await read("components/posts-mdx/teaching-block.tsx"),
  };
  for (const [name, source] of Object.entries(sharedBlocks)) {
    const loader = `load${name[0].toUpperCase()}${name.slice(1)}Entries`;
    assertIncludes(source, loader, `${name}-block uses the shared component source`);
    assertIncludes(
      sharedSource,
      `getSiteComponentDefinition(name).sourcePath`,
      `${name}-block resolves its source through the component registry`,
    );
    assertIncludes(
      sharedSource,
      `parse${name[0].toUpperCase()}${name.slice(1)}Entries`,
      `${name}-block uses the shared component parser`,
    );
    assertExcludes(
      source,
      `@/content/${name}.json`,
      `${name}-block must not import the deleted JSON`,
    );
  }
});

test("public-web-style-guardrails: public calendar toolbar uses shared control primitives", async () => {
  const calendarView = await read("components/calendar/public-calendar-view.tsx");
  const calendarClient = await read("components/calendar/public-calendar-client.tsx");
  const calendarCss = await read("app/(classic)/calendar.css");
  const designSystemCss = await read("app/design-system.css");

  assertIncludes(calendarView, "public-calendar__toolbar ds-control-toolbar", "Calendar toolbar DS class");
  assertIncludes(calendarView, "ds-control-button ds-control-button--icon", "Calendar nav DS control");
  assertIncludes(
    calendarView,
    "public-calendar__time-zone-select ds-select-pill",
    "Calendar timezone DS select",
  );
  assertIncludes(
    calendarView,
    'className="public-calendar__subscribe ds-control-button"',
    "Calendar subscribe uses the quiet DS control",
  );
  assertIncludes(
    calendarView,
    "public-calendar__view-switch--audience ds-control-group",
    "Calendar featured/all scope control",
  );
  assertIncludes(calendarView, 'audience = "all"', "Calendar defaults to all public events");
  assertIncludes(
    calendarClient,
    'params.get(SCOPE_QUERY_KEY) === "featured" ? "featured" : "all"',
    "Calendar URL scope defaults to all unless Featured is explicit",
  );
  assertExcludes(calendarView, "Last updated", "Calendar does not expose internal refresh copy");
  assertExcludes(calendarView, "Calendar data is older", "Calendar does not expose stale sync copy");
  assertExcludes(calendarCss, "public-calendar__sync-note", "Calendar removed public sync-note chrome");
  assertIncludes(calendarCss, "--ds-control-toolbar-columns", "Calendar toolbar DS variables");
  assertIncludes(calendarCss, "--ds-select-pill-bg", "Calendar select DS variables");
  assertIncludes(designSystemCss, ".ds-control-toolbar", "Design system calendar control primitive");
  assertIncludes(designSystemCss, ".ds-select-pill", "Design system select primitive");
});

test("public-web-style-guardrails: Now page is content-managed and discoverable", async () => {
  const nowPage = await read("content/pages/now.mdx");
  const nowData = JSON.parse(await read("content/now.json"));
  const pageTree = JSON.parse(await read("content/page-tree.json"));
  const siteConfig = JSON.parse(await read("content/filesystem/site-config.json"));
  const siteConfigSource = await read("lib/site-config.ts");
  const siteOverview = await read("apps/workspace/src/surfaces/site-admin/SiteOverviewCard.tsx");
  const statusPanel = await read("apps/workspace/src/surfaces/site-admin/StatusPanel.tsx");
  const nowComposer = await read("apps/workspace/src/surfaces/site-admin/NowStatusComposer.tsx");
  const syncOnWrite = await read("apps/workspace/src/surfaces/site-admin/sync-on-write.ts");
  const nowApi = await read("app/api/site-admin/now/route.ts");
  const publicNowApi = await read("app/api/public/now/route.ts");
  const nowFeed = await read("components/posts-mdx/now-feed.tsx");
  const nowFeedClient = await read("components/posts-mdx/now-feed-client.tsx");

  assertIncludes(nowPage, 'title: "Now"', "Now page frontmatter");
  assertIncludes(nowPage, "<NowFeed />", "Now page should render the lightweight status feed");
  assert.ok(nowData.current?.text, "Now status should have a current text");
  assert.ok(Array.isArray(nowData.updates) && nowData.updates.length > 0, "Now status should have updates");
  assert.ok(pageTree.slugs.includes("now"), "Now page should appear in Site Admin page order");
  const nowNavItem = siteConfig.nav.top.find((item) => item.href === "/now" && item.label === "Now");
  assert.ok(nowNavItem, "Now nav row should remain content-managed");
  assert.equal(nowNavItem.enabled, false, "Now nav row should be temporarily hidden from public navigation");
  assertIncludes(siteConfigSource, "it.enabled === false", "Public nav should skip disabled nav rows");
  assertIncludes(siteOverview, 'target: "pages:now"', "Site Admin overview Now shortcut");
  assertIncludes(statusPanel, "NowStatusComposer", "Site Admin should expose a quick Now updater");
  assertIncludes(nowComposer, 'type="date"', "Now composer should allow date-only editing");
  assertIncludes(nowComposer, '"update-history"', "Now composer should edit history entries");
  assertIncludes(nowComposer, '"delete-history"', "Now composer should delete history entries");
  assertIncludes(syncOnWrite, '"/api/site-admin/now"', "Now updates should refresh local D1 mirrors");
  assertIncludes(nowApi, "appendSiteAdminNowUpdate", "Now updates should use the source-store API");
  assertIncludes(nowApi, "updateSiteAdminNowHistory", "Now API should support history edits");
  assertIncludes(nowApi, "deleteSiteAdminNowHistory", "Now API should support history deletes");
  assertIncludes(nowFeed, "NowFeedClient", "Now page should keep a static shell with client hydration");
  assertIncludes(nowFeedClient, 'fetch("/api/public/now"', "Now page should refresh runtime data without rebuild");
  assertIncludes(publicNowApi, 'loadPublishedSource("now.json")', "Public Now API must read published content, not unreviewed drafts");
  assertIncludes(publicNowApi, "stale-while-revalidate", "Public Now API should stay lightweight and cache briefly");
});

test("public-web-style-guardrails: classic list page CSS does not reintroduce card borders", async () => {
  const cssFiles = [
    "app/(classic)/news.css",
    "app/(classic)/publications.css",
    "app/(classic)/works.css",
    "app/(classic)/teaching.css",
    "app/(classic)/blog-index.css",
  ];

  for (const relPath of cssFiles) {
    const source = await read(relPath);
    assert.doesNotMatch(
      source,
      /\bborder\s*:\s*1px\s+solid\b/i,
      `${relPath} should preserve the borderless production Notion list style`,
    );
    assert.doesNotMatch(
      source,
      /\bbox-shadow\s*:/i,
      `${relPath} should not add card shadows to public Notion list pages`,
    );
  }
});

test("public-web-style-guardrails: classic icon links are explicit variants of Notion links", async () => {
  const publicInlineCss = await read("public/styles/super-inline.css");
  const iconContract = await read("scripts/_lib/classic-link-icons.mjs");
  const { CLASSIC_LINK_ICON_CONTRACT } = await import(
    new URL("../../scripts/_lib/classic-link-icons.mjs", import.meta.url)
  );
  const blogIndexView = await read("components/blog-index/blog-index-view.tsx");

  const explicitIconSelectors = ICON_LINK_REGISTRY.map(explicitIconSelector);
  const runtimeSelectors = new Set(
    CLASSIC_LINK_ICON_CONTRACT.map((item) => item.selector),
  );

  assertIncludes(publicInlineCss, "a.notion-link.link {", "Shared Notion link style");
  assertIncludes(
    iconContract,
    "icon-link-registry.json",
    "Classic icon contract source of truth",
  );
  assertIncludes(publicInlineCss, "background-image:", "Shared Notion link style");
  assertIncludes(
    publicInlineCss,
    "color: inherit;",
    "Shared Notion link default state",
  );
  assertIncludes(
    publicInlineCss,
    "opacity: 0.7;",
    "Shared Notion link default opacity mask",
  );
  assertIncludes(publicInlineCss, "opacity: 1;", "Shared Notion link hover state");
  assert.doesNotMatch(
    publicInlineCss,
    /a\.notion-link\.link\s*\{[^}]*color:\s*var\(--color-text-(?:gray|default)\);/,
    "Shared Notion links should inherit user-set text color instead of forcing gray/black",
  );
  assertIncludes(
    publicInlineCss,
    "Icon-prefixed links: only the icon slot differs",
    "Inline icon link contract",
  );
  assertIncludes(
    publicInlineCss,
    "top: calc((1lh - var(--link-icon-size)) / 2);",
    "Inline icon links should align to the first line when text wraps",
  );
  assertIncludes(
    publicInlineCss,
    "transform: none;",
    "Inline icon links should not vertically center against a multi-line link box",
  );
  assertExcludes(
    publicInlineCss,
    "white-space: nowrap;",
    "Inline icon links should not force long labels to overflow the content column",
  );
  assertExcludes(
    publicInlineCss,
    "transform: translateY(-52%);",
    "Inline icon links should not drift when text wraps",
  );
  assertIncludes(publicInlineCss, "data-link-icon", "Custom inline icon link contract");
  assertIncludes(publicInlineCss, "--link-icon-image", "Custom inline icon link contract");
  assertIncludes(blogIndexView, 'data-link-style="icon"', "Blog RSS link");
  assert.doesNotMatch(
    publicInlineCss,
    /(^|,)\s*a\[href[^\n,{]*\.notion-link\.link::?before/m,
    "Public icon CSS should not turn links into icons by URL alone",
  );
  assert.doesNotMatch(
    iconContract,
    /selector:\s*['"]a\[href/,
    "Runtime icon contract should query explicit icon links, not every matching URL",
  );

  for (const selector of explicitIconSelectors) {
    assertIncludes(publicInlineCss, selector, "Explicit inline icon selectors");
    assert.ok(
      runtimeSelectors.has(selector.replace(":before", "")),
      `Classic link icon runtime contract should include ${selector}`,
    );
  }
});

test("public-web-style-guardrails: known icon links use explicit inline icon marks", async () => {
  const sources = await collectEditableContentSources();
  const missingMarks = [];
  const markdownLinkPattern =
    /(<span\s+data-link-style="icon">\s*)?\[([^\]\n]+)\]\(([^)\n]+)\)(\s*<\/span>)?/g;

  for (const { relPath, source } of sources) {
    for (const match of source.matchAll(markdownLinkPattern)) {
      const [, openingMark, label, href, closingMark] = match;
      const shouldBeIconLink = KNOWN_ICON_LINK_TARGETS.some((pattern) => pattern.test(href));
      const isMarked = Boolean(openingMark && closingMark);
      if (shouldBeIconLink && !isMarked) {
        missingMarks.push(`${relPath}: ${label} -> ${href}`);
      }
    }
  }

  assert.deepEqual(missingMarks, []);
});

test("public-web-style-guardrails: CDN home media bypasses Next image optimizer", async () => {
  // Home rendering moved to a single MDX document — the CDN-bypass
  // guard moved with the profile image into HeroBlock, which is the
  // component that actually mounts <Image> on the public Home now.
  const heroBlock = await read("components/posts-mdx/hero-block.tsx");

  assertIncludes(heroBlock, "function isCdnMediaSrc", "HeroBlock CDN media guard");
  assertIncludes(heroBlock, 'src.startsWith("https://cdn.jinkunchen.com/")', "HeroBlock CDN media guard");
  assertIncludes(heroBlock, "unoptimized={isCdnMediaSrc(imageUrl)}", "HeroBlock CDN media guard");
});

test("public-web-style-guardrails: classic gray text is content-level, not page-level", async () => {
  const bridgeCss = await read("app/(classic)/design-system-bridge.css");
  const homeCss = await read("app/(classic)/home.css");
  const mdxCss = await read("app/(classic)/posts-mdx.css");
  const newsCss = await read("app/(classic)/news.css");
  const worksCss = await read("app/(classic)/works.css");
  const teachingCss = await read("app/(classic)/teaching.css");
  const notionBlocksCss = await read("app/(classic)/notion-blocks.css");
  const homeContent = JSON.parse(await read("content/home.json")).bodyMdx ?? "";

  assertIncludes(
    bridgeCss,
    "--color-text-gray: var(--ds-color-text-gray)",
    "Classic design-system bridge",
  );
  assertIncludes(notionBlocksCss, 'span[data-color="gray"]', "Classic inline gray mark CSS");
  assertIncludes(
    homeCss,
    ".page__index .home-layout--variant-classicIntro .home-section__body strong,\n.page__index .home-rich-text--variant-classicBody .home-section__body strong {\n  color: var(--color-text-default);",
    "Homepage emphasized copy",
  );
  assertIncludes(
    mdxCss,
    ".mdx-post__body strong,",
    "MDX emphasized copy",
  );
  assertIncludes(
    mdxCss,
    ".mdx-post__body > span[data-color]",
    "MDX direct inline color block",
  );
  assertIncludes(
    mdxCss,
    "p, span[data-color], .notion-text, .notion-color",
    "Standard prose includes standalone color blocks",
  );
  for (const [label, source] of [
    ["Homepage CSS", homeCss],
    ["MDX CSS", mdxCss],
    ["News CSS", newsCss],
    ["Works CSS", worksCss],
    ["Teaching CSS", teachingCss],
  ]) {
    assertExcludes(
      source,
      "color: var(--color-text-default-light);",
      `${label} page-level copy color`,
    );
  }
  assertIncludes(homeContent, 'data-color="gray"', "Home content explicit gray mark");
});

test("public-web-style-guardrails: icon links use the same underline token as content links", async () => {
  const designCss = await read("app/design-system.css");
  const superInlineCss = await read("public/styles/super-inline.css");
  const notionBlocksCss = await read("app/(classic)/notion-blocks.css");

  assertIncludes(designCss, "--ds-link-underline:", "Design tokens");
  assertIncludes(designCss, "--ds-link-underline-hover:", "Design tokens");
  assertIncludes(
    superInlineCss,
    "text-decoration-color: var(--ds-link-underline, rgba(55, 53, 47, 0.55));",
    "Classic content links",
  );
  assertIncludes(
    superInlineCss,
    "text-decoration-color: var(--ds-link-underline-hover, rgba(55, 53, 47, 0.78));",
    "Classic content links hover",
  );
  assertIncludes(
    notionBlocksCss,
    "text-decoration-color: var(--ds-link-underline);",
    "Classic icon links",
  );
  assertIncludes(
    notionBlocksCss,
    "text-decoration-color: var(--ds-link-underline-hover);",
    "Classic icon links hover",
  );
  assertExcludes(
    notionBlocksCss,
    "text-decoration-color: var(--ds-toc-underline);",
    "Classic icon links",
  );
});

test("public-web-style-guardrails: MDX heading links inherit heading color", async () => {
  const postsCss = await read("app/(classic)/posts-mdx.css");

  assert.doesNotMatch(
    postsCss,
    /\.mdx-post__body\s+:is\(p,\s*li,\s*blockquote\)\s+a\.notion-link\.link/,
    "MDX body links should inherit the shared Blog RSS link baseline",
  );
  assert.doesNotMatch(
    postsCss,
    /\.mdx-post__body\s+:is\(strong,\s*b\)\s+a\.notion-link\.link/,
    "Bold MDX links should inherit the shared Blog RSS link baseline",
  );
  assertIncludes(
    postsCss,
    ".mdx-post__body :is(h1, h2, h3, h4, h5, h6) a",
    "MDX heading link CSS",
  );
  assertIncludes(postsCss, ".mdx-post__body .notion-heading__anchor-link", "MDX heading link CSS");
  assertIncludes(postsCss, "color: inherit;", "MDX heading link CSS");
  assertIncludes(postsCss, "background-image: none;", "MDX heading link CSS");
  assertIncludes(postsCss, "text-decoration: none;", "MDX heading link CSS");
  assertIncludes(postsCss, "text-decoration-color: currentColor;", "MDX heading link CSS");
});

test("public-web-style-guardrails: native MDX blockquotes use Notion quote styling", async () => {
  const components = await read("components/posts-mdx/components.tsx");
  const notionCss = await read("public/styles/notion.css");

  assertIncludes(components, "function MdxBlockquote", "MDX blockquote component");
  assertIncludes(components, 'blockquote: MdxBlockquote', "MDX blockquote component");
  assertIncludes(components, '"notion-quote"', "MDX blockquote class");
  assertIncludes(notionCss, ".notion-quote", "Notion quote CSS");
  assertIncludes(notionCss, "border-inline-start: var(--quote-border);", "Notion quote border");
});

test("public-web-style-guardrails: blog post metadata renders as a distinct Notion-style strip", async () => {
  const postView = await read("components/posts-mdx/document-layouts.tsx");
  const postsCss = await read("app/(classic)/posts-mdx.css");
  const notionBlocksCss = await read("app/(classic)/notion-blocks.css");

  assertIncludes(
    postView,
    'className="notion-page__properties mdx-post__meta ds-property-strip"',
    "Blog post metadata strip markup",
  );
  assertIncludes(
    postView,
    'className="notion-property__date-icon"',
    "Blog post date property icon markup",
  );
  assertIncludes(
    postView,
    'className="mdx-post__reading-icon"',
    "Blog post reading-time icon markup",
  );
  assertIncludes(
    notionBlocksCss,
    "--notion-property-date-icon:",
    "Blog post date property icon CSS",
  );
  assertIncludes(
    notionBlocksCss,
    ".notion-property__date-icon",
    "Blog post date property icon CSS",
  );
  assertIncludes(
    notionBlocksCss,
    "mask: var(--notion-property-date-icon) center / 15px 15px no-repeat;",
    "Blog post date property icon CSS",
  );
  assertIncludes(postsCss, ".super-content .mdx-post__meta", "Metadata strip CSS of posts and pages");
  assertIncludes(postsCss, "--ds-property-strip-margin", "Blog post metadata strip CSS");
  assertIncludes(postsCss, "--mdx-post-reading-icon:", "Blog post reading-time icon CSS");
  assertIncludes(
    postsCss,
    "mask: var(--mdx-post-reading-icon) center / 15px 15px no-repeat;",
    "Blog post reading-time icon CSS",
  );
});

test("public-web-style-guardrails: MDX long links cannot widen mobile pages", async () => {
  const postsCss = await read("app/(classic)/posts-mdx.css");

  assertIncludes(postsCss, ".mdx-post__body a", "MDX long link wrapping CSS");
  assertIncludes(postsCss, "overflow-wrap: anywhere;", "MDX long link wrapping CSS");
  assertIncludes(postsCss, "word-break: break-word;", "MDX long link wrapping CSS");
});

test("public-web-style-guardrails: MDX toggles and code blocks keep Notion interactions", async () => {
  const components = await read("components/posts-mdx/components.tsx");
  const postsCss = await read("app/(classic)/posts-mdx.css");
  const toggles = await read("lib/client/notion/toggles.ts");

  assertIncludes(components, "function MdxPre", "MDX code copy component");
  assertIncludes(components, 'className="notion-code no-wrap mdx-code"', "MDX code copy component");
  assertIncludes(components, 'className="notion-code__copy-button"', "MDX code copy component");
  assertIncludes(components, "pre: MdxPre", "MDX code copy component");
  assertIncludes(
    await read("components/posts-mdx/toggle.tsx"),
    "notion-toggle mdx-toggle",
    "MDX toggle legacy Notion markup",
  );
  assertIncludes(postsCss, ".mdx-code .notion-code__copy-button", "MDX code copy component");
  assertIncludes(postsCss, "pointer-events: all;", "MDX code copy component");
  assertIncludes(toggles, "toggle instanceof HTMLDetailsElement", "MDX native details toggle support");
  assertIncludes(toggles, "toggle.open = open;", "MDX native details toggle support");
});

test("public-web-style-guardrails: migrated MDX keeps Notion toggles semantic", async () => {
  const postsDir = path.join(ROOT, "content/posts");
  const files = (await fs.readdir(postsDir)).filter((file) => file.endsWith(".mdx"));

  for (const file of files) {
    const source = await fs.readFile(path.join(postsDir, file), "utf8");
    assert.doesNotMatch(
      source,
      /(?:^|\n)\s*‣\s*(?:\n|$)/,
      `${file} should not contain orphan Notion toggle markers`,
    );
    assert.doesNotMatch(
      source,
      /(?:^|\n)\s*Copy\s*\n+```/,
      `${file} should not contain copied Notion code-button text before code fences`,
    );
  }

  const orderSensitivity = await read(
    "content/posts/context-order-and-reasoning-drift-measuring-order-sensitivity-from-token-probabilities.mdx",
  );
  assertIncludes(
    orderSensitivity,
    '<Toggle title="Implementation sketch">',
    "Order-sensitivity implementation sketch toggle",
  );
});
