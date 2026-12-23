import assert from "node:assert/strict";
import test from "node:test";
import { describeVersionRestore, formatVersionRange, formatVersionTime } from "../../app/site-admin/site-admin-version-model.ts";

test("version restore shows semantic fields from current editor to earlier draft", () => {
  const current = '---\ntitle: Current\ndescription: ""\ncustom: retained\n---\nCurrent body.';
  const earlier = '---\ntitle: Earlier\ndescription: ""\ncustom: retained\n---\nEarlier body.';
  const [change] = describeVersionRestore("content/posts/example.mdx", current, earlier);
  assert.equal(change.kind, "restore");
  assert.deepEqual(change.details.fields.map((field) => field.label), ["Title", "Content"]);
  assert.deepEqual(change.details.fields[0], { label: "Title", before: "Current", after: "Earlier" });
  assert.deepEqual(change.details.routes, ["/blog", "/blog/example"]);
  assert.deepEqual(describeVersionRestore("content/posts/example.mdx", current, current), []);
});

test("collection restore describes changed entries and Home/Now use their own fields", () => {
  const work = '<WorksEntry entryId="role-one" role="Engineer" period="Jan 2026 - Now">Body.</WorksEntry>';
  const [collection] = describeVersionRestore("content/components/works.mdx", work, work.replace("Engineer", "Researcher"));
  assert.equal(collection.details.entries[0].kind, "changed");
  assert.equal(collection.details.entries[0].fields[0].label, "Role");
  const [home] = describeVersionRestore("content/home.json", '{"title":"Home","bodyMdx":"New"}', '{"title":"Home","bodyMdx":"Old"}');
  assert.equal(home.details.fields[0].label, "Content");
  assert.deepEqual(home.details.routes, ["/"]);
  const [now] = describeVersionRestore("content/now.json", '{"current":{"text":"New"}}', '{"current":{"text":"Old"}}');
  assert.equal(now.details.fields[0].label, "Status");
});

test("restoring announcements names the ones that come back", () => {
  const list = (...titles) => JSON.stringify({ version: 1, items: titles.map((title) => ({ id: title, title })) });
  const [change] = describeVersionRestore("content/filesystem/announcements.json", list("Kept"), list("Deleted", "Kept"));
  assert.deepEqual(change.details.entries.map(({ kind, title }) => [kind, title]), [["added", "Deleted"]]);
});

test("version times show the year unless it is this year", () => {
  const year = new Date().getFullYear();
  assert.equal(formatVersionTime(`${year - 1}-04-02T12:00:00`), `Apr 2, ${year - 1}, 12:00 PM`);
  assert.equal(formatVersionTime(`${year}-04-02T12:00:00`), "Apr 2, 12:00 PM");
  assert.equal(formatVersionTime(`${year}-04-02T12:00:07`, true), "Apr 2, 12:00:07 PM");
  assert.equal(formatVersionTime(null), "Unknown time");
});

test("an edit shows when it started and ended", () => {
  const year = new Date().getFullYear();
  // Ranges use several kinds of space.
  const range = (first, last) => formatVersionRange(first, last).replace(/\s/g, " ");
  assert.equal(range(`${year}-04-02T09:02:11`, `${year}-04-02T09:07:10`), "Apr 2, 9:02 – 9:07 AM");
  assert.equal(range(`${year}-04-02T11:38:00`, `${year}-04-02T12:30:00`), "Apr 2, 11:38 AM – 12:30 PM");
  assert.equal(range(`${year}-04-02T23:41:00`, `${year}-04-03T00:12:00`), "Apr 2, 11:41 PM – Apr 3, 12:12 AM");
  assert.equal(range(`${year - 1}-12-31T23:50:00`, `${year}-01-01T00:20:00`), `Dec 31, ${year - 1}, 11:50 PM – Jan 1, ${year}, 12:20 AM`);
  assert.equal(range(`${year}-04-02T09:02:11`, `${year}-04-02T09:02:50`), "Apr 2, 9:02 AM");
  assert.equal(range(`${year}-04-02T09:02:11`, `${year}-04-02T09:02:11`), "Apr 2, 9:02 AM");
  assert.equal(range(null, null), "Unknown time");
});
