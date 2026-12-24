// What a visitor of an old address gets after a page or post was renamed.

import assert from "node:assert/strict";
import test from "node:test";

import { BASELINE_SECURITY_HEADERS } from "../../lib/shared/security-headers.mjs";
import { ORIGIN, publishedSite, reachedNext } from "../helpers/published-site.mjs";

const page = (path) => ({ [`/__static${path}.html`]: `<h1>${path}</h1>` });
const lockedPage = (path) => ({ [`/__admin/password-pages${path}.html`]: `<h1>${path}</h1>` });
const rule = (path, auth = "password") => ({ id: `rule:${path}`, key: "path", path, mode: "prefix", auth });

/** A site with these pages, where the table of renames is saved but never published. */
function site(t, { files, rules = [], pages = {}, posts = {} }) {
  const published = publishedSite(t);
  const publish = (snapshotId, nextFiles, nextRules = []) => published.publish(snapshotId, {}, { rules: nextRules }, nextFiles);
  publish("renamed", files, rules);
  published.save("redirects.json", JSON.stringify({ pages, posts }));
  return { ...published, publish };
}

async function leadsTo(visit, from, to, init) {
  const response = await visit(from, init);
  assert.equal(response.status, 308, from);
  assert.equal(response.headers.get("location"), `${ORIGIN}${to}`, from);
  return response;
}

test("an old address leads to the page as soon as the rename is published", async (t) => {
  const { publish, visit } = site(t, {
    files: { ...page("/course"), ...page("/blog/first") },
    pages: { course: "teaching/course/2027-winter" },
    posts: { first: "second" },
  });
  // The rename is saved, but this publication still has the page at its old address.
  assert.equal(await (await visit("/course")).text(), "<h1>/course</h1>");

  publish("after", { ...page("/teaching/course/2027-winter"), ...page("/blog/second") });
  for (const from of ["/course", "/course/", "/pages/course"]) await leadsTo(visit, from, "/teaching/course/2027-winter");
  await leadsTo(visit, "/course", "/teaching/course/2027-winter", { method: "HEAD" });
  await leadsTo(visit, "/course?from=mail", "/teaching/course/2027-winter?from=mail");
  const response = await leadsTo(visit, "/blog/first", "/blog/second");
  // A browser that kept the answer would never see a new page at the old address.
  assert.equal(response.headers.get("cache-control"), "public, max-age=0, must-revalidate");
  for (const [name, value] of BASELINE_SECURITY_HEADERS) assert.equal(response.headers.get(name), value, name);
  // A page and a post can have the same name.
  for (const other of ["/first", "/blog/course"]) assert.ok(await reachedNext(await visit(other)), other);

  publish("again", { ...page("/course"), ...page("/teaching/course/2027-winter") });
  assert.equal(await (await visit("/course")).text(), "<h1>/course</h1>");
});

test("until a rename is published, every other address leads to where the page still is", async (t) => {
  // It moved from `first` to `second`, and that is published. Then it moved again.
  const { publish, save, visit } = site(t, { files: page("/second"), pages: { first: "third", second: "third" } });
  for (const from of ["/first", "/third"]) await leadsTo(visit, from, "/second");
  assert.equal(await (await visit("/second")).text(), "<h1>/second</h1>");
  publish("after", page("/third"));
  for (const from of ["/first", "/second"]) await leadsTo(visit, from, "/third");

  // And back to its first address.
  save("redirects.json", JSON.stringify({ pages: { second: "first", third: "first" } }));
  for (const from of ["/first", "/second"]) await leadsTo(visit, from, "/third");
  publish("back", page("/first"));
  for (const from of ["/second", "/third"]) await leadsTo(visit, from, "/first");
});

test("no address leads to a page that is not published", async (t) => {
  const { visit } = site(t, { files: page("/other"), pages: { course: "draft-course", other: "elsewhere" } });
  for (const path of ["/course", "/draft-course", "/unknown", "/constructor"]) assert.ok(await reachedNext(await visit(path)), path);
});

test("the password is asked at the new address only", async (t) => {
  const files = lockedPage("/teaching/new");
  // With and without a rule that still covers the old address.
  for (const rules of [[rule("/teaching/new")], [rule("/teaching")], [rule("/teaching/old"), rule("/teaching/new")]]) {
    const { visit } = site(t, { files, rules, pages: { "teaching/old": "teaching/new" } });
    await leadsTo(visit, "/teaching/old", "/teaching/new");
    const prompt = new URL((await visit("/teaching/new")).headers.get("location"));
    assert.deepEqual([prompt.pathname, prompt.searchParams.get("next")], ["/auth", "/teaching/new"]);
  }
});

test("a page behind GitHub sign-in has no published HTML, so its rule decides", async (t) => {
  const { visit } = site(t, { rules: [rule("/office", "github")], pages: { desk: "office/desk", "office/a": "office/b" } });
  await leadsTo(visit, "/desk", "/office/desk");
  // This page may still exist, for people who are signed in.
  assert.equal((await visit("/office/a")).status, 403);
});

test("a link in the site opens the new address with a full page load", async (t) => {
  const { visit } = site(t, { files: page("/new"), pages: { old: "new" } });
  const response = await visit("/old", { headers: { rsc: "1" } });
  assert.deepEqual([response.status, response.headers.get("location")], [409, null]);
});

test("without a readable table of renames an unknown address is only missing", async (t) => {
  const { env, save, visit } = site(t, { files: page("/new"), pages: { old: "new" } });
  save("redirects.json", "{broken");
  assert.ok(await reachedNext(await visit("/old")));
  const { prepare } = env.SITE_ADMIN_DB;
  env.SITE_ADMIN_DB = { prepare: (sql) => {
    if (sql.includes("content_files")) throw new Error("no such table: content_files");
    return prepare(sql);
  } };
  assert.ok(await reachedNext(await visit("/old")));
});
