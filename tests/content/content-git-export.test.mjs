// This repository is public, so what a D1 export writes into content/ must be
// fit to publish: no password-protected pages and no password verifiers.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  ACCESS_RULES_PATH,
  assertGitCopyCanPublish,
  assertNoAccessRulesInTree,
  assertUntrackedTarget,
  splitRowsForGit,
} from "../../scripts/_lib/content-git-export.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const VERIFIER = "fixture-verifier";
const rule = (rulePath, extra = {}) => ({ id: rulePath, path: rulePath, mode: "prefix", auth: "password", token: VERIFIER, ...extra });
const row = (relPath, body = relPath) => ({ relPath, bytes: Buffer.from(body) });
const withRules = (rules, ...relPaths) => [row(ACCESS_RULES_PATH, JSON.stringify(rules)), ...relPaths.map((relPath) => row(relPath))];

function tempDir(t, prefix = "git-export-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function write(root, relPath, body = relPath) {
  const file = path.join(root, relPath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}

test("git export withholds protected pages, their children and every verifier", () => {
  const { rows, withheld } = splitRowsForGit(withRules(
    [rule("/teaching/course"), rule("/resources", { mode: "exact" }), rule("/blog/private"), rule("/office", { auth: "github" })],
    "pages/teaching.mdx", "pages/teaching/course.mdx", "pages/teaching/course/notes.mdx", "pages/teaching/course-list.mdx",
    "pages/resources.mdx", "pages/resources/links.mdx", "pages/office.mdx", "posts/private.mdx", "posts/public.mdx", "home.json",
  ));
  assert.deepEqual(withheld, [
    "pages/teaching/course.mdx", "pages/teaching/course/notes.mdx", "pages/resources.mdx", "pages/resources/links.mdx",
    "pages/office.mdx", "posts/private.mdx",
  ]);
  assert.deepEqual(rows.map(({ relPath }) => relPath), [
    ACCESS_RULES_PATH, "pages/teaching.mdx", "pages/teaching/course-list.mdx", "posts/public.mdx", "home.json",
  ]);
  assert.equal(rows[0].bytes.toString(), "[]\n");
  assert.equal(rows.some(({ bytes }) => bytes.includes(VERIFIER)), false);
});

test("git export follows the route forms a rule can be written in", () => {
  for (const rulePath of ["/pages/course", "course", "/course/", "/Course"]) {
    assert.deepEqual(splitRowsForGit(withRules([rule(rulePath)], "pages/course.mdx")).withheld, ["pages/course.mdx"], rulePath);
  }
  assert.deepEqual(splitRowsForGit(withRules([rule("/blog/list/draft")], "posts/draft.mdx")).withheld, ["posts/draft.mdx"]);
});

test("git export withholds data and components behind a protected page", () => {
  const { withheld } = splitRowsForGit(withRules(
    [rule("/now"), rule("/calendar"), rule("/works")],
    "now.json", "calendar-public.json", "components/works.mdx", "components/news.mdx", "pages/course/slides.pdf",
  ));
  assert.deepEqual(withheld, ["now.json", "calendar-public.json", "components/works.mdx"]);
  assert.deepEqual(splitRowsForGit(withRules([rule("/course")], "pages/course/slides.pdf")).withheld, ["pages/course/slides.pdf"]);
});

test("git export stops when protected pages cannot be identified", () => {
  assert.throws(() => splitRowsForGit([row("pages/course.mdx")]), /D1 has no filesystem\/protected-routes\.json/);
  assert.throws(() => splitRowsForGit([row(ACCESS_RULES_PATH, "{broken"), row("pages/course.mdx")]), /not a readable list/);
  assert.throws(() => splitRowsForGit([row(ACCESS_RULES_PATH, "{}"), row("pages/course.mdx")]), /not a readable list/);
  assert.throws(() => splitRowsForGit(withRules([rule("")], "pages/course.mdx")), /has no path/);
  assert.deepEqual(splitRowsForGit([]), { rows: [], withheld: [] });
});

test("full content may only be written where git cannot track it", (t) => {
  const repo = tempDir(t);
  assert.equal(spawnSync("git", ["init", "--quiet", repo]).status, 0);
  write(repo, ".gitignore", "/.cache/\n");
  assert.throws(() => assertUntrackedTarget(path.join(repo, "content")), /this repository is public/);
  assert.doesNotThrow(() => assertUntrackedTarget(path.join(repo, ".cache/release/snapshots/one/content")));
  assert.doesNotThrow(() => assertUntrackedTarget(path.join(tempDir(t), "content")));
});

test("the git copy is not published where that would drop protected pages", () => {
  assert.doesNotThrow(() => assertGitCopyCanPublish("[]\n", "staging"));
  assert.throws(() => assertGitCopyCanPublish(JSON.stringify([rule("/course")]), "staging"), /leaves out staging's protected pages/);
  assert.throws(() => assertGitCopyCanPublish(undefined, "staging"), /not a readable list/);
});

test("automatic content commits refuse access rules left in the tree", (t) => {
  const root = tempDir(t);
  const file = `content/${ACCESS_RULES_PATH}`;
  assert.throws(() => assertNoAccessRulesInTree(root), /must be an empty list/);
  write(root, file, JSON.stringify([rule("/course")]));
  assert.throws(() => assertNoAccessRulesInTree(root), /must be an empty list/);
  write(root, file, "[]\n");
  assert.doesNotThrow(() => assertNoAccessRulesInTree(root));
});

// Runs the real command with a stand-in for `npx wrangler`.
function runDump(t, rows, args) {
  const bin = tempDir(t, "git-export-bin-");
  const payload = JSON.stringify([{ results: rows.map(({ relPath, bytes }) => ({ rel_path: relPath, hex: bytes.toString("hex") })) }]);
  fs.writeFileSync(path.join(bin, "payload.json"), payload);
  fs.writeFileSync(path.join(bin, "npx"), `#!/bin/sh\ncat "${path.join(bin, "payload.json")}"\n`, { mode: 0o755 });
  return spawnSync(process.execPath, [path.join(repoRoot, "scripts/content/dump-content-from-db.mjs"), "--local", ...args], {
    cwd: repoRoot, encoding: "utf8", env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
  });
}

test("dump command: default output is safe to commit, full output is opt-in", (t) => {
  const rows = withRules([rule("/course")], "pages/course.mdx", "pages/open.mdx");
  const target = tempDir(t);
  // Exported before the page became protected.
  write(target, "pages/course.mdx", "old public copy");

  const preview = runDump(t, rows, [`--target=${target}`, "--diff-only", "--json"]);
  assert.equal(preview.status, 0, preview.stderr);
  const { summary, removed } = JSON.parse(preview.stdout);
  assert.deepEqual(summary, { added: 2, modified: 0, removed: 1, unchanged: 0, protected: 1 });
  assert.deepEqual(removed, [{ relPath: "pages/course.mdx" }]);

  const safe = runDump(t, rows, [`--target=${target}`, "--quiet"]);
  assert.equal(safe.status, 0, safe.stderr);
  assert.match(safe.stdout, /removed pages\/course\.mdx \(password-protected\)/);
  assert.equal(fs.existsSync(path.join(target, "pages/course.mdx")), false);
  assert.equal(fs.readFileSync(path.join(target, "pages/open.mdx"), "utf8"), "pages/open.mdx");
  assert.equal(fs.readFileSync(path.join(target, ACCESS_RULES_PATH), "utf8"), "[]\n");
  assert.equal(`${preview.stdout}${safe.stdout}${safe.stderr}`.includes(VERIFIER), false);

  const full = runDump(t, rows, [`--target=${target}`, "--quiet", "--prune", "--include-protected"]);
  assert.equal(full.status, 0, full.stderr);
  assert.equal(fs.readFileSync(path.join(target, "pages/course.mdx"), "utf8"), "pages/course.mdx");
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(target, ACCESS_RULES_PATH), "utf8")), [rule("/course")]);
});

test("dump command: refuses full content in a tracked folder before reading D1", (t) => {
  const repo = tempDir(t);
  assert.equal(spawnSync("git", ["init", "--quiet", repo]).status, 0);
  const result = runDump(t, withRules([rule("/course")], "pages/course.mdx"), [`--target=${path.join(repo, "content")}`, "--include-protected"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /refusing to write protected content/);
  assert.equal(fs.existsSync(path.join(repo, "content")), false);
});

test("only builds and checks of shipped content ask for protected content", () => {
  const read = (file) => fs.readFileSync(path.join(repoRoot, file), "utf8");
  const between = (source, start, end) => source.slice(source.indexOf(start), source.indexOf(end));
  assert.match(between(read("scripts/content/publish-content.mjs"), "function syncD1ToContent", "function buildStaticShells"), /"--include-protected"/);
  assert.match(read("scripts/content/validate-publication.mjs"), /"--include-protected"/);
  for (const file of ["scripts/release/release-cloudflare.mjs", ".github/workflows/snapshot-staging-d1.yml", "scripts/build/prebuild.mjs", "package.json"]) {
    assert.doesNotMatch(read(file), /--include-protected/, `${file} exports into a tracked tree`);
  }
  const publish = read("scripts/content/publish-content.mjs");
  assert.ok(publish.indexOf("assertGitCopyCanPublish((await") < publish.indexOf("contentAutoCommit = autoCommitContent("), "check before committing or building the git copy");
  for (const file of ["scripts/content/publish-content.mjs", "scripts/release/release-cloudflare.mjs"]) {
    assert.match(read(file), /assertNoAccessRulesInTree\(ROOT\);\n(?: {2}try \{\n)? +run\("git", \["add", "--", "content"\]/, `${file} must check before committing content`);
  }
});
