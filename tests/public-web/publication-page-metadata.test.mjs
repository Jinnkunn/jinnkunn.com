import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { citationMetaTags, findPublicationByTitle } from "../../lib/seo/publication-page.ts";
import { buildPublicationPageStructuredData } from "../../lib/seo/structured-data.ts";
import { registerNextModuleHooks } from "../helpers/next-module-hooks.mjs";
import { importServerModule } from "../helpers/server-module-hooks.mjs";

registerNextModuleHooks();
const { loadPagePublication, loadPublicPublications } = await importServerModule("lib/publications/public-entries.ts");

const PREPRINT = {
  title: '"I May Not Have Articulated Myself Clearly": Diagnosing Dynamic Instability',
  year: "2026",
  url: "https://arxiv.org/abs/2602.02863",
  arxivUrl: "https://arxiv.org/abs/2602.02863",
  externalUrls: ["https://github.com/example/code"],
  labels: ["preprint"],
  authorsRich: [
    { name: "J. Chen", isSelf: true },
    { name: "F. Cheng", isSelf: false },
    { name: "V. Keselj", isSelf: false },
  ],
};

test("paper page: Google Scholar tags name every author and leave out what is unknown", () => {
  assert.deepEqual(citationMetaTags(PREPRINT), {
    citation_title: PREPRINT.title,
    citation_author: ["J. Chen", "F. Cheng", "V. Keselj"],
    citation_publication_date: "2026",
    citation_arxiv_id: "2602.02863",
  });
});

test("paper page: Google Scholar tags for a published paper", () => {
  const tags = (type, text) => citationMetaTags({ ...PREPRINT, url: "", arxivUrl: "", venues: [{ type, text }] });
  const shared = {
    citation_title: PREPRINT.title,
    citation_author: ["J. Chen", "F. Cheng", "V. Keselj"],
    citation_publication_date: "2026",
  };
  assert.deepEqual(tags("conference", "Proceedings of Testing, pp. 41–52, doi: 10.1000/test.1"), {
    ...shared,
    citation_conference_title: "Proceedings of Testing",
    citation_firstpage: "41",
    citation_lastpage: "52",
    citation_doi: "10.1000/test.1",
  });
  assert.deepEqual(tags("journal", "Journal of Tests, vol. 3, no. 2, pp. 7"), {
    ...shared,
    citation_journal_title: "Journal of Tests",
    citation_volume: "3",
    citation_issue: "2",
    citation_firstpage: "7",
  });
});

test("paper page: ScholarlyArticle describes the page and credits every author", () => {
  const cfg = { siteName: "Jinkun Chen.", lang: "en", seo: { title: "Jinkun Chen", description: "Personal site." } };
  const pathname = "/publications/dynamic-instability";
  const data = buildPublicationPageStructuredData(cfg, { pathname, description: "An abstract.", publication: PREPRINT });
  const person = data.find((node) => node["@type"] === "Person");
  const article = data.find((node) => node["@type"] === "ScholarlyArticle");
  const pageUrl = new URL(pathname, person.url).href;
  assert.deepEqual(article, {
    "@context": "https://schema.org",
    "@type": "ScholarlyArticle",
    "@id": pageUrl,
    url: pageUrl,
    headline: PREPRINT.title,
    name: PREPRINT.title,
    description: "An abstract.",
    author: [
      { "@id": person["@id"] },
      { "@type": "Person", name: "F. Cheng" },
      { "@type": "Person", name: "V. Keselj" },
    ],
    mainEntityOfPage: { "@type": "WebPage", "@id": pageUrl },
    datePublished: "2026-01-01",
    sameAs: ["https://arxiv.org/abs/2602.02863"],
  });
  const crumbs = data.find((node) => node["@type"] === "BreadcrumbList");
  assert.deepEqual(crumbs.itemListElement.map(({ name }) => name), ["Home", "Publications", PREPRINT.title]);
});

test("paper page: found by title, whatever its case, spacing and punctuation", () => {
  const entries = [{ ...PREPRINT, title: "Another Paper" }, PREPRINT, { ...PREPRINT, title: "???" }];
  assert.equal(findPublicationByTitle(entries, "“I may not have articulated myself clearly” – Diagnosing  Dynamic Instability"), PREPRINT);
  assert.equal(findPublicationByTitle(entries, "Diagnosing Dynamic Instability"), undefined);
  assert.equal(findPublicationByTitle(entries, "!"), undefined);
});

test("paper page: repeats only papers that /publications shows to everyone", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "publication-page-"));
  const cwd = process.cwd();
  t.after(() => {
    process.chdir(cwd);
    fs.rmSync(root, { recursive: true, force: true });
  });
  let saved = Date.now() / 1000;
  const write = (file, content) => {
    const target = path.join(root, "content", file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
    // JSON files are cached by modification time.
    fs.utimesSync(target, (saved += 10), saved);
  };
  const listPage = (frontmatter = "") => write("pages/publications.mdx", `---\ntitle: Publications\n${frontmatter}---\n\n<PublicationsBlock />\n`);
  const protect = (...paths) => write("filesystem/protected-routes.json", JSON.stringify(
    paths.map((route) => ({ id: route, path: route, mode: "prefix", token: "test", auth: "password" })),
  ));
  write("components/publications.mdx", JSON.stringify({
    version: 1, kind: "publications", frontmatter: '---\ntitle: "Publications"\n---', entries: [{ ...PREPRINT, entryId: "preprint" }],
  }));
  const page = { slug: "publications/dynamic-instability", title: PREPRINT.title };
  process.chdir(root);

  listPage();
  protect();
  assert.equal((await loadPagePublication(page))?.entryId, "preprint");
  assert.equal(await loadPagePublication({ ...page, slug: "works/dynamic-instability" }), undefined);

  listPage("draft: true\n");
  assert.deepEqual(await loadPublicPublications(), []);

  listPage();
  protect("/publications");
  assert.deepEqual(await loadPublicPublications(), []);
  assert.equal(await loadPagePublication(page), undefined);
});
