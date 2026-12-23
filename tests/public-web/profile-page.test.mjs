// What search engines read about the owner of the site.

import assert from "node:assert/strict";
import test from "node:test";

import { profileFacts } from "../../lib/seo/profile-page.ts";
import { buildHomeStructuredData, buildProfilePageStructuredData } from "../../lib/seo/structured-data.ts";
import { PAGE_ACCESS_SOURCE } from "../../lib/shared/protected-route.ts";
import { onServer, publishedSite } from "../helpers/published-site.mjs";

const { loadPersonProfile } = await import("../../lib/seo/person-profile.ts");

const BIO = `<dl className="bio-facts">
  <div>
    <dt>Based in</dt>
    <dd>Halifax, Nova Scotia</dd>
  </div>
  <div>
    <dt>Academic home</dt>
    <dd><a href="https://university.test/">Example
      University</a></dd>
  </div>
</dl>

<p>My Chinese name is <strong><span lang="zh-Hans">陈晋坤</span></strong> (<span lang="zh-Latn-pinyin">chén jìn kūn</span>).</p>
`;
const CONFIG = { siteName: "Jinkun Chen.", lang: "en", seo: { title: "Jinkun Chen", description: "Personal site." } };

test("profile page: the facts are the ones a visitor reads", () => {
  assert.deepEqual(profileFacts(BIO), { affiliation: "Example University", alternateName: "陈晋坤" });
  assert.deepEqual(profileFacts("I study language models."), { affiliation: undefined, alternateName: undefined });
  assert.deepEqual(profileFacts("<dt>Academic home</dt>\n<dd> </dd>"), { affiliation: undefined, alternateName: undefined });
});

test("profile page: describes the person that the other pages refer to", () => {
  const profile = { sameAs: ["https://orcid.org/0000-0000-0000-0000"] };
  const page = { pathname: "/bio", title: "BIO", description: "A researcher.", ...profileFacts(BIO) };
  const [data] = buildProfilePageStructuredData(CONFIG, page, profile);
  assert.equal(data["@type"], "ProfilePage");
  assert.equal(new URL(data.url).pathname, "/bio");
  const [person] = buildHomeStructuredData(CONFIG, profile);
  assert.deepEqual(data.mainEntity, {
    ...person,
    alternateName: "陈晋坤",
    description: "A researcher.",
    affiliation: { "@type": "Organization", name: "Example University" },
  });

  const [bare] = buildProfilePageStructuredData(CONFIG, { pathname: "/bio", title: "BIO", description: null });
  assert.deepEqual(Object.keys(bare.mainEntity), ["@context", "@type", "@id", "name", "url", "image"], "nothing is invented");
});

test("profile links: come from the published pages that everyone can read", async (t) => {
  const source = (title, account, frontmatter = "") => `---\ntitle: ${title}\n${frontmatter}---\n\n[GitHub](https://github.com/${account})\n`;
  const rule = { id: "rule", key: "path", path: "/publications", mode: "prefix", auth: "password", token: "test" };
  const linksOf = async (sources) => (await onServer(publishedSite(t, { sources }), loadPersonProfile)).sameAs;
  const connect = { "pages/connect.mdx": source("Connect", "published") };
  const papers = { "pages/publications.mdx": source("Publications", "listed") };
  assert.deepEqual(await linksOf({ ...connect, ...papers, [PAGE_ACCESS_SOURCE]: "[]" }), ["https://github.com/published", "https://github.com/listed"]);
  assert.deepEqual(await linksOf({ ...connect, ...papers, [PAGE_ACCESS_SOURCE]: JSON.stringify([rule]) }), ["https://github.com/published"]);
  assert.deepEqual(await linksOf({ "pages/connect.mdx": source("Connect", "unfinished", "draft: true\n"), [PAGE_ACCESS_SOURCE]: "[]" }), []);
});
