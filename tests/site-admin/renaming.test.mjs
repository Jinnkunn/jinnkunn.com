// Renaming through the real Site Admin routes: what belongs to an address, its
// password and its visitors, follows the page or post to the new one.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test, { beforeEach } from "node:test";

import { hashProtectedRoutePassword, verifyProtectedRoutePassword } from "../../lib/server/protected-route-password.ts";
import { call, client, importFile } from "../helpers/admin-api.mjs";

const moves = {
  pages: await import("../../app/api/site-admin/pages/move/route.ts"),
  posts: await import("../../app/api/site-admin/posts/move/route.ts"),
};

const RULES = "filesystem/protected-routes.json";
const CLASS_PASSWORD = hashProtectedRoutePassword("class-password");
const STAFF_PASSWORD = hashProtectedRoutePassword("staff-password");
const digest = (algorithm, text) => createHash(algorithm).update(text).digest("hex");
const rule = (path, extra) => ({
  id: digest("sha1", `protected:path:${path}`).slice(0, 32),
  auth: "password", key: "path", pageId: "", path, mode: "prefix", token: CLASS_PASSWORD, ...extra,
});
const source = (slug) => `---\ntitle: ${slug}\ndate: 2026-12-24\n---\nText.`;

async function site(slugs, rules = [], kind = "pages") {
  for (const slug of slugs) await importFile(`${kind}/${slug}.mdx`, source(slug));
  await importFile(RULES, JSON.stringify(rules));
}
const rename = (fromSlug, toSlug, { kind = "pages", version = digest("sha1", source(fromSlug)), ...options } = {}) =>
  call(moves[kind].POST, `${kind}/move`, { body: { fromSlug, toSlug, version, ...options } });

async function saved(path) {
  const { rows } = await client.execute({ sql: "SELECT body FROM content_files WHERE rel_path = ?", args: [path] });
  return rows.length > 0 ? JSON.parse(Buffer.from(rows[0].body).toString("utf8")) : null;
}
const savedRules = async () => (await saved(RULES)).sort((a, b) => a.path.localeCompare(b.path));
const protectedPaths = async () => (await savedRules()).map(({ path }) => path);
async function pages() {
  const { rows } = await client.execute("SELECT rel_path FROM content_files WHERE rel_path LIKE 'pages/%' ORDER BY rel_path");
  return rows.map((row) => row.rel_path.slice("pages/".length, -".mdx".length));
}

beforeEach(() => client.execute("DELETE FROM content_files"));

test("a page keeps its password at the new address", async () => {
  await site(["teaching/course"], [rule("/teaching/course")]);
  const renamed = await rename("teaching/course", "teaching/course/2027-winter");
  assert.deepEqual([renamed.status, renamed.data.access], [200, "password"]);
  // The rule covers the pages below its address, so this one is protected as it is.
  assert.deepEqual(await savedRules(), [rule("/teaching/course")]);

  await rename("teaching/course/2027-winter", "winter", { version: renamed.data.version });
  const rules = await savedRules();
  const moved = rules.find(({ path }) => path === "/winter");
  assert.ok(verifyProtectedRoutePassword("class-password", moved.token, moved.path));
  // A new rule at the old address gets the old id, and must not open this page.
  assert.notEqual(moved.id, rule("/teaching/course").id);
  assert.deepEqual(await saved("redirects.json"), {
    pages: { "teaching/course": "winter", "teaching/course/2027-winter": "winter" }, posts: {},
  });
});

test("the pages below a page move along when the console asks for it", async () => {
  await site(
    ["course", "course/assignments", "course/staff", "course-list"],
    [rule("/course"), rule("/course/staff", { token: STAFF_PASSWORD })],
  );
  const renamed = await rename("course", "teaching/course", { withSubpages: true });
  assert.deepEqual([renamed.status, renamed.data.subpages], [200, 2]);
  assert.deepEqual(await pages(), ["course-list", "teaching/course", "teaching/course/assignments", "teaching/course/staff"]);
  assert.deepEqual((await savedRules()).map(({ path, token }) => [path, token]), [
    ["/teaching/course", CLASS_PASSWORD], ["/teaching/course/staff", STAFF_PASSWORD],
  ]);
  assert.deepEqual(await saved("redirects.json"), {
    pages: {
      course: "teaching/course",
      "course/assignments": "teaching/course/assignments",
      "course/staff": "teaching/course/staff",
    },
    posts: {},
  });
});

test("a page that moves alone leaves the pages below it protected", async () => {
  await site(["course", "course/assignments"], [rule("/course")]);
  assert.equal((await rename("course", "teaching/course")).data.subpages, 0);
  assert.deepEqual(await pages(), ["course/assignments", "teaching/course"]);
  assert.deepEqual(await protectedPaths(), ["/course", "/teaching/course"]);
});

test("a page can move below its own address", async () => {
  await site(["course", "course/2027/slides", "course/notes"]);
  await rename("course", "course/2027", { withSubpages: true });
  assert.deepEqual(await pages(), ["course/2027", "course/2027/notes", "course/2027/slides"]);
});

for (const [name, from, to, rules, expected] of [
  ["leaving a protected area takes its password along", "private/a", "a", [rule("/private")], ["/a", "/private"]],
  ["entering one is protection enough", "private/a", "staff/a", [rule("/private"), rule("/staff")], ["/private", "/staff"]],
  ["a password of its own stays with the page", "a", "staff/a", [rule("/a"), rule("/staff")], ["/staff", "/staff/a"]],
  ["a rule at the new address is kept", "a", "b", [rule("/a"), rule("/b", { token: STAFF_PASSWORD })], ["/b"]],
  ["a public page stays public", "a", "b", [rule("/other")], ["/other"]],
]) {
  test(`access after a rename: ${name}`, async () => {
    await site([from], rules);
    const renamed = await rename(from, to);
    assert.deepEqual([renamed.status, renamed.data.access], [200, name === "a public page stays public" ? null : "password"]);
    assert.deepEqual(await protectedPaths(), expected);
    const kept = rules.find(({ path }) => path === `/${to}`);
    if (kept) assert.deepEqual(await savedRules(), [kept]);
  });
}

test("a GitHub rule moves along", async () => {
  await site(["office"], [rule("/office", { auth: "github", token: digest("sha256", "/office\n__github__") })]);
  assert.equal((await rename("office", "desk")).data.access, "github");
  const [{ auth, path, token }] = await savedRules();
  assert.deepEqual([auth, path, token], ["github", "/desk", digest("sha256", "/desk\n__github__")]);
});

test("a password that works only at the old address stops the rename", async () => {
  const older = rule("/course", { token: digest("sha256", "/course\nclass-password") });
  await site(["course", "course/notes"], [older]);
  for (const from of ["course", "course/notes"]) {
    const refused = await rename(from, "new", { withSubpages: true });
    assert.equal(refused.status, 400);
    assert.match(refused.error, /^The password for \/course is saved in an older form.+Set it again under Access/);
  }
  assert.deepEqual(await pages(), ["course", "course/notes"]);
  assert.deepEqual(await savedRules(), [older]);
});

test("a rename that cannot happen changes nothing", async () => {
  const slugs = ["course", "course/a/b", "course/notes", "taken", "teaching/notes"];
  const rules = [rule("/course")];
  await site(slugs, rules);
  for (const [to, options, status, error] of [
    ["taken", {}, 409, /^a page already exists at taken$/],
    ["teaching", {}, 409, /^a page already exists at teaching\/notes$/],
    ["x/y/z", {}, 400, /^The subpage course\/a\/b cannot move along: an address has at most 4 parts\.$/],
    ["new", { version: "0".repeat(40) }, 409, /modified since you last loaded it/],
  ]) {
    const refused = await rename("course", to, { withSubpages: true, ...options });
    assert.equal(refused.status, status, to);
    assert.match(refused.error, error);
  }
  assert.deepEqual(await pages(), slugs);
  assert.deepEqual(await savedRules(), rules);
  assert.equal(await saved("redirects.json"), null);
});

test("every earlier address leads straight to the page", async () => {
  await site(["first"]);
  const version = digest("sha1", source("first"));
  await rename("first", "second");
  await rename("second", "third", { version });
  assert.deepEqual((await saved("redirects.json")).pages, { first: "third", second: "third" });
  await rename("third", "first", { version });
  assert.deepEqual((await saved("redirects.json")).pages, { second: "first", third: "first" });

  // Another page takes over an old address, which leads nowhere else from then on.
  await importFile("pages/other.mdx", source("other"));
  await rename("other", "second");
  assert.deepEqual((await saved("redirects.json")).pages, { other: "second", third: "first" });
});

test("a post keeps its password too", async () => {
  await site(["draft-paper"], [rule("/blog/draft-paper")], "posts");
  const renamed = await rename("draft-paper", "paper", { kind: "posts" });
  assert.deepEqual([renamed.status, renamed.data.access], [200, "password"]);
  assert.deepEqual(await protectedPaths(), ["/blog/paper"]);
  assert.deepEqual(await saved("redirects.json"), { pages: {}, posts: { "draft-paper": "paper" } });
});
