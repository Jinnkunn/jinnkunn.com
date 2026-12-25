import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { publicationSnapshot } from "../../lib/shared/publication-snapshot.mjs";
import { datePublishedFiles, materializePublicationSnapshot, readPublicationSnapshot } from "../../scripts/_lib/publication-snapshot-files.mjs";
import { buildContentIndexes } from "../../scripts/build/prebuild.mjs";
import { writeMarker } from "../../scripts/_lib/release-cache.mjs";
import { stagingReleaseIdentity, verifyStagingRelease } from "../../scripts/_lib/staging-release-verification.mjs";

const worker = { versionId: "worker-v2", deploymentId: "deployment-v2", workerCodeSha: "a".repeat(40), meta: { contentSha: "b".repeat(40) } };
const overlay = {
  publication_sha: "c".repeat(64), baseline_row_sha: "e".repeat(40), status_sha: "f".repeat(40),
  status: { ok: true, env: "staging", workerCodeSha: worker.workerCodeSha,
    snapshotSha: "d".repeat(40), publicationSnapshotSha: "c".repeat(64) },
};
const checks = ["verify:cf:staging", "verify:staging:authenticated", "verify:calendar:staging", "check:staging-visual"];

function temporaryRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "staging-release-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test("staging build reproduces the published sources, including deletions, without reading drafts", (t) => {
  const root = temporaryRoot(t);
  fs.mkdirSync(path.join(root, "content/posts"), { recursive: true });
  fs.writeFileSync(path.join(root, "content/home.json"), '{"title":"Git home"}');
  fs.writeFileSync(path.join(root, "content/posts/removed.mdx"), "Deleted from the published site");
  const baseline = publicationSnapshot({ "home.json": '{"title":"Published home"}', "posts/d1-only.mdx": "Published in staging" });
  assert.throws(() => materializePublicationSnapshot(root, { ...baseline, sha: "bad" }), /checksum mismatch/);
  assert.throws(() => materializePublicationSnapshot(root, publicationSnapshot({ "pages/../../outside.mdx": "no" })), /Invalid path/);
  materializePublicationSnapshot(root, baseline);
  assert.deepEqual(readPublicationSnapshot(root), baseline);
  assert.ok(!fs.existsSync(path.join(root, "content/posts/removed.mdx")));
});

test("a release dates each published file, and so each page, by the save that made its text", (t) => {
  const root = temporaryRoot(t);
  const page = (title, body) => `---\ntitle: ${title}\n---\n\n${body}\n`;
  const HOME = JSON.stringify({ title: "Home", bodyMdx: "Hello." });
  const baseline = publicationSnapshot({
    "home.json": HOME,
    "pages/bio.mdx": page("Bio", "As published."),
    "pages/now.mdx": page("Now", "Now."),
    "pages/news.mdx": page("News", "<NewsBlock />"),
    "components/news.mdx": "An item.\n",
    "pages/imported.mdx": page("Imported", "Never saved in this database."),
  });
  fs.mkdirSync(path.join(root, "content"));
  materializePublicationSnapshot(root, baseline);
  const time = (rel) => fs.statSync(path.join(root, "content", rel)).mtimeMs;
  const written = time("pages/imported.mdx");
  const save = (rel_path, body, day, is_current = 0) => ({
    rel_path, sha: createHash("sha1").update(body).digest("hex"), updated_at: Date.UTC(2026, 10, day, 12), is_current,
  });
  const undated = datePublishedFiles(root, baseline, [
    // The staging database has a row whose time is an ISO date, not milliseconds.
    { ...save("home.json", HOME, 3), updated_at: "2026-11-03T12:00:00.000Z" },
    { ...save("home.json", "{}", 4), updated_at: "not a time" },
    // A draft saved after the published text does not date it.
    save("pages/bio.mdx", page("Bio", "As published."), 5),
    save("pages/bio.mdx", page("Bio", "A later draft."), 9, 1),
    // Saved again unchanged, it is as old as the first of those saves. Changed
    // and put back, it is as old as the putting back.
    save("pages/now.mdx", page("Now", "Now."), 2),
    save("pages/now.mdx", page("Now", "Then."), 4),
    save("pages/now.mdx", page("Now", "Now."), 6),
    save("pages/now.mdx", page("Now", "Now."), 8, 1),
    // A page changes when the list on it does.
    save("pages/news.mdx", page("News", "<NewsBlock />"), 1, 1),
    save("components/news.mdx", "An item.\n", 7),
    save("components/news.mdx", "An item.\n", 7, 1),
    // The same text saved in another file says nothing about this one.
    save("pages/elsewhere.mdx", page("Imported", "Never saved in this database."), 1, 1),
  ]);
  assert.deepEqual(undated, ["pages/imported.mdx"]);
  assert.equal(time("pages/imported.mdx"), written, "a file no save accounts for keeps its time");
  assert.deepEqual(readPublicationSnapshot(root), baseline, "dating a file does not change it");

  const dates = new Map(buildContentIndexes(root).routes.map(({ routePath, lastmod }) => [routePath, lastmod]));
  assert.deepEqual(
    ["/", "/bio", "/now", "/news"].map((routePath) => dates.get(routePath)),
    [3, 5, 6, 7].map((day) => new Date(Date.UTC(2026, 10, day, 12)).toISOString()),
  );
});

test("staging acceptance rejects another environment or mismatched baseline", () => {
  assert.throws(() => stagingReleaseIdentity(worker, null), /no matching/);
  assert.throws(() => stagingReleaseIdentity(worker, { ...overlay, status: { ...overlay.status, env: "production" } }), /no matching/);
  assert.throws(() => stagingReleaseIdentity(worker, { ...overlay, publication_sha: "e".repeat(64) }), /no matching/);
});

test("only full checks for the exact active deployment and overlay can be reused", async (t) => {
  const root = temporaryRoot(t);
  let identity = stagingReleaseIdentity(worker, overlay);
  const runs = [];
  const verify = (options = {}) => verifyStagingRelease({
    root, expected: { codeSha: identity.codeSha }, runCheck: (check) => runs.push(check),
    readIdentity: async () => identity, ...options,
  });
  writeMarker({ repoRoot: root, bucket: "staging-verified", sha: worker.workerCodeSha, payload: { verifyScript: checks[0] } });
  assert.equal((await verify()).cached, false);
  assert.deepEqual(runs.splice(0), checks);
  assert.equal((await verify()).cached, true);
  assert.deepEqual(runs, []);
  for (const field of ["versionId", "deploymentId", "artifactSha", "overlaySha", "publicationSha", "baselineRowSha"]) {
    identity = { ...identity, [field]: `changed-${field}` };
    assert.equal((await verify()).cached, false, field);
    assert.deepEqual(runs.splice(0), checks);
  }
  assert.equal((await verify({ force: true })).cached, false);
  assert.deepEqual(runs, checks);
});

test("skipped or failed checks and concurrent publication changes do not mint acceptance", async (t) => {
  const root = temporaryRoot(t);
  const identity = stagingReleaseIdentity(worker, overlay);
  let observed = identity;
  const verify = (options = {}) => verifyStagingRelease({
    root, expected: { codeSha: identity.codeSha }, runCheck: () => {},
    readIdentity: async () => observed, ...options,
  });
  assert.deepEqual((await verify({ skipVisual: true })).checks, checks.filter((check) => check !== "check:staging-visual"));
  await assert.rejects(verify({ runCheck(check) { if (check === "verify:calendar:staging") throw new Error("failed calendar check"); } }), /failed calendar/);
  await assert.rejects(verify({ runCheck() { observed = { ...identity, overlaySha: "new overlay" }; } }), /changed during/);
  observed = identity;
  assert.equal((await verify()).cached, false);
  assert.equal((await verify()).cached, true);
  await assert.rejects(verify({ force: true, runCheck() { throw new Error("check regressed"); } }), /check regressed/);
  assert.equal((await verify()).cached, false);
});
