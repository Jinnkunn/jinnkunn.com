// `publish:content:prod:from-staging` used to replace everything production
// publishes without asking. Content is edited on production, so staging is
// usually the older side. These cases run the whole command against two SQLite
// databases and a stand-in for Cloudflare, and check what production serves
// afterwards.
//
// Production takes one of two paths, and both have to be protected: "versioned"
// rebuilds staging's snapshot for the running Worker, "legacy" copies the
// stored pages. The comparison rules have their own cases in
// published-content-guard.test.mjs.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { after, before, describe } from "node:test";
import { pathToFileURL } from "node:url";

import {
  PUBLICATION_BASELINE_PATH,
  publicationSearchSnapshot,
  publicationSnapshot,
} from "../../lib/shared/publication-snapshot.mjs";
import { releaseRefusal } from "../../lib/shared/release-refusal.mjs";
import { activeOverlayTable, STATIC_POLICY_PATH } from "../../lib/shared/static-release.ts";
import { d1DatabaseIdForEnv } from "../../scripts/_lib/wrangler-d1.mjs";

const EARLIER = Date.UTC(2026, 7, 1);
const LATER = Date.UTC(2026, 11, 1);
const ORIGIN = "https://production.test";
const WORKER_VERSIONS = { staging: "staging-worker", production: "production-worker" };
const MIGRATIONS = [
  "001_content_files.sql",
  "002_content_files_history.sql",
  "004_static_shell_overlays.sql",
  "010_static_shell_overlay_active.sql",
];
const sha1 = (body) => createHash("sha1").update(body).digest("hex");
const mdx = (text) => `---\ntitle: Page\n---\n${text}\n`;
const homepage = (sources) =>
  Object.entries(sources)
    .map(([file, body]) => `<article id="${file}">${body}</article>`)
    .join("\n");

// Stands in for the Next build: one page that shows every published source.
// Like the real build, it first lists the pages and dates each by its files.
const FAKE_BUILD = `
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { readPublicationSnapshot } from "./scripts/_lib/publication-snapshot-files.mjs";
import { buildContentIndexes } from "./scripts/build/prebuild.mjs";
const homepage = ${homepage};
fs.mkdirSync(".next/server/app/(classic)", { recursive: true });
fs.mkdirSync("content/generated", { recursive: true });
fs.writeFileSync(".next/server/app/index.html", homepage(readPublicationSnapshot(".").sources));
fs.writeFileSync(".next/server/app/(classic)/page_client-reference-manifest.js", '"static/css/site.css"');
fs.writeFileSync(".next/react-loadable-manifest.json", "{}");
fs.writeFileSync("content/generated/search-index.json", "[]");
fs.writeFileSync("content/generated/routes-manifest.json", "[]");
fs.writeFileSync("content/generated/content-routes.json", JSON.stringify(buildContentIndexes(".").routes));
const { file, sql } = JSON.parse(process.env.DURING_BUILD || "{}");
if (sql) new DatabaseSync(file).exec(sql);
`;

// Stands in for `npm ci`, which would need the registry: takes the packages this
// test runs with, or fails like npm does without a network.
const FAKE_NPM = `#!/bin/sh
if [ "$1" != ci ]; then PATH="\${PATH#*:}" exec npm "$@"; fi
if [ -e "$HOME/offline" ]; then
  echo "npm http fetch GET https://registry.npmjs.org/next attempt 3 failed with ENOTFOUND" >&2
  echo "npm error code ENOTFOUND" >&2
  exit 1
fi
mkdir node_modules
ln -s "${path.resolve("node_modules")}"/* "${path.resolve("node_modules/.package-lock.json")}" node_modules/
`;
const lockfile = (next) => JSON.stringify({ packages: { "node_modules/next": { version: next } } });

// Every run finds the last two in `.env`. They must never count.
const DOT_ENV = `CLOUDFLARE_ACCOUNT_ID=test
CLOUDFLARE_API_TOKEN=test
PRODUCTION_CONTENT_PUBLISH_ORIGIN=${ORIGIN}
CONFIRM_CONTENT_OVERWRITE=1
CONFIRM_CONTENT_PLAN=000000000000
`;

const execute = (file, args, options) =>
  new Promise((resolve) => {
    execFile(file, args, options, (error, stdout, stderr) => {
      resolve({ status: error ? error.code : 0, stderr, stdout });
    });
  });

let checkout;
let codeSha;
let nextVersion;

before(async () => {
  // Resolved, because the script only runs when its own path matches argv.
  checkout = await realpath(await mkdtemp(path.join(tmpdir(), "publish-from-staging-")));
  for (const rel of ["app/site-admin", "cloudflare", "components/publications/labels.ts", "lib", "migrations", "packages", "scripts", "wrangler.toml"]) {
    await cp(rel, path.join(checkout, rel), { recursive: true });
  }
  await cp("content/home.json", path.join(checkout, "content/home.json"));
  await symlink(path.resolve("node_modules"), path.join(checkout, "node_modules"));
  nextVersion = JSON.parse(await readFile("node_modules/next/package.json", "utf8")).version;
  await mkdir(path.join(checkout, ".cache/bin"), { recursive: true });
  await writeFile(path.join(checkout, ".cache/bin/npm"), FAKE_NPM, { mode: 0o755 });
  for (const [name, text] of Object.entries({
    ".env": DOT_ENV,
    ".gitignore": "node_modules\n.env\n.cache\n",
    "fake-build.mjs": FAKE_BUILD,
    "package.json": '{ "scripts": { "build": "node fake-build.mjs" } }',
    "package-lock.json": lockfile(nextVersion),
  })) {
    await writeFile(path.join(checkout, name), text);
  }
  const git = async (...args) => {
    const identity = ["-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false"];
    const result = await execute("git", [...identity, ...args], { cwd: checkout });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  await git("init", "--quiet", "--initial-branch=main");
  await git("add", "--all");
  await git("commit", "--quiet", "--message=code");
  codeSha = await git("rev-parse", "HEAD");
  // main is ahead of the live code and already asks for other packages.
  await writeFile(path.join(checkout, "package-lock.json"), lockfile("0.0.0"));
  await git("commit", "--quiet", "--all", "--message=newer code");
});

after(() => rm(checkout, { recursive: true, force: true }));

async function setup(t, publishPath) {
  const folder = await mkdtemp(path.join(tmpdir(), "publish-from-staging-db-"));
  const writeLog = path.join(folder, "writes.log");
  const databaseFile = (env) => path.join(folder, `${env}.sqlite`);
  const databases = {
    staging: new DatabaseSync(databaseFile("staging")),
    production: new DatabaseSync(databaseFile("production")),
  };
  t.after(async () => {
    for (const db of Object.values(databases)) db.close();
    await rm(folder, { recursive: true, force: true });
  });
  for (const name of MIGRATIONS) {
    const sql = await readFile(path.join("migrations", name), "utf8");
    for (const db of Object.values(databases)) db.exec(sql);
  }

  const overlayKey = (env) =>
    env === "staging" || publishPath === "versioned" ? WORKER_VERSIONS[env] : "";
  let generations = 0;

  function save(env, file, body, updatedAt) {
    const row = [file, body, sha1(body), Buffer.byteLength(body), updatedAt];
    const columns = "(rel_path, body, sha, size, updated_at) VALUES (?, ?, ?, ?, ?)";
    databases[env].prepare(`INSERT OR REPLACE INTO content_files ${columns}`).run(...row);
    databases[env].prepare(`INSERT INTO content_files_history ${columns}`).run(...row);
  }

  const activate = (env, generation) =>
    `INSERT OR REPLACE INTO static_shell_overlay_active (worker_version_id, snapshot_id, updated_at)
     VALUES ('${overlayKey(env)}', '${generation}', 1)`;

  // Stores a publication the way a release does and returns its generation.
  function store(env, sources, { active = true } = {}) {
    const snapshot = publicationSnapshot(sources);
    const search = publicationSearchSnapshot(snapshot, []);
    const status = {
      ok: true,
      env,
      workerCodeSha: codeSha,
      targetBuildId: "live-build",
      snapshotSha: sha1(snapshot.sha),
      publicationSnapshotSha: snapshot.sha,
      fileCount: 2,
    };
    const rows = [
      ["/__static/index.html", homepage(snapshot.sources), "text/html; charset=utf-8"],
      [STATIC_POLICY_PATH, JSON.stringify({ rules: [] }), "application/json; charset=utf-8"],
      [PUBLICATION_BASELINE_PATH, JSON.stringify({ ...snapshot, search }), "application/json; charset=utf-8"],
      ["/__static/content-overlay-status.json", JSON.stringify(status), "application/json; charset=utf-8"],
    ].map(([assetPath, body, type]) => [assetPath, body, type, sha1(body), 1]);
    const db = databases[env];
    const columns = "asset_path, body, content_type, content_sha, updated_at";
    if (!overlayKey(env)) {
      db.exec("DELETE FROM static_shell_overlays");
      const insert = db.prepare(`INSERT INTO static_shell_overlays (${columns}) VALUES (?, ?, ?, ?, ?)`);
      for (const row of rows) insert.run(...row);
      return "";
    }
    const generation = `generation-${(generations += 1)}`;
    const insert = db.prepare(
      `INSERT INTO static_shell_overlay_versions (snapshot_id, ${columns}) VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const row of rows) insert.run(generation, ...row);
    if (active) db.exec(activate(env, generation));
    return generation;
  }

  // Saves and publishes `{ file: [text, saved at] }`.
  function publish(env, files, options) {
    const sources = { "home.json": '{"title":"Home"}' };
    for (const [file, [text, updatedAt]] of Object.entries(files)) {
      sources[file] = mdx(text);
      save(env, file, sources[file], updatedAt);
    }
    return store(env, sources, options);
  }

  const stored = (assetPath) =>
    databases.production
      .prepare(`SELECT body FROM ${activeOverlayTable(overlayKey("production"))} WHERE asset_path = ?`)
      .get(assetPath)?.body;

  // The record production keeps of what it publishes now.
  const record = () => JSON.parse(stored(PUBLICATION_BASELINE_PATH));

  // What production serves now, by source file.
  function served() {
    const { sources } = record();
    assert.equal(stored("/__static/index.html"), homepage(sources), "page and snapshot belong together");
    return sources;
  }

  // `fromStaging: false` publishes what production itself has saved, as Site Admin does.
  // `events` are requests that Cloudflare fails, see tests/helpers/fake-cloudflare.mjs.
  async function run({ args = [], confirmation, duringBuild, events, fromStaging = true, offline, productionCode = codeSha } = {}) {
    if (offline) await writeFile(path.join(folder, "offline"), "");
    const worker = (env, code) => ({
      message: `source=${code} branch=main code=${code}${overlayKey(env) ? " overlay=versioned" : ""}`,
      versionId: WORKER_VERSIONS[env],
    });
    const databaseId = (env) => d1DatabaseIdForEnv({ root: checkout, env });
    const cloudflare = {
      events,
      databases: Object.fromEntries(Object.keys(databases).map((env) => [databaseId(env), databaseFile(env)])),
      site: { database: databaseId("production"), origin: ORIGIN, overlayKey: overlayKey("production") },
      workers: {
        "jinnkunn-site-staging": worker("staging", codeSha),
        "jinnkunn-site": worker("production", productionCode),
      },
      writeLog,
    };
    const result = await execute(
      process.execPath,
      [
        "--no-warnings",
        "--import",
        pathToFileURL(path.resolve("tests/helpers/fake-cloudflare.mjs")).href,
        path.join(checkout, "scripts/content/publish-content.mjs"),
        "--env=production",
        ...(fromStaging ? ["--from-staging"] : []),
        ...args,
      ],
      {
        env: {
          // npm logs to HOME, and the command refuses to run in a changed checkout.
          HOME: folder,
          PATH: [path.join(checkout, ".cache/bin"), path.dirname(process.execPath), process.env.PATH].join(path.delimiter),
          ...(offline ? { RELEASE_PACKAGE_CACHE: path.join(folder, "packages") } : {}),
          FAKE_CLOUDFLARE: JSON.stringify(cloudflare),
          DURING_BUILD: JSON.stringify({ file: databaseFile("production"), sql: duringBuild }),
          ...confirmation,
        },
      },
    );
    return { ...result, planId: /plan ([0-9a-f]{12}) /.exec(result.stdout + result.stderr)?.[1] };
  }

  // Statements that changed something, apart from the lock every real run takes.
  async function writes() {
    const log = await readFile(writeLog, "utf8").catch(() => "");
    const harmless = / (INSERT INTO|DELETE FROM) release_locks | CREATE (TABLE|INDEX) /;
    return log.split("\n").filter((line) => line && !harmless.test(line));
  }

  return { activate, databases, publish, record, run, save, served, writes };
}

const confirm = (planId) => ({ CONFIRM_CONTENT_OVERWRITE: "1", CONFIRM_CONTENT_PLAN: planId });

describe("publish:content:prod:from-staging", { concurrency: 4 }, () => {
  for (const publishPath of ["versioned", "legacy"]) {
    test(`${publishPath}: refuses when production was edited later`, async (t) => {
      const { publish, run, served, writes } = await setup(t, publishPath);
      publish("staging", { "pages/about.mdx": ["old staging text", EARLIER] });
      publish("production", { "pages/about.mdx": ["edited on production", LATER] });
      const before = served();

      const { planId, status, stderr, stdout } = await run();

      assert.equal(status, 1, stderr);
      assert.match(
        stderr,
        /! overwrite {2}pages\/about\.mdx {2}production is newer \(staging 2026-08-01T00:00:00\.000Z, production 2026-12-01T00:00:00\.000Z\)/,
      );
      assert.match(stderr, /refused, nothing was changed: .*\n {2}- newer on production than on staging: 1\n/);
      // Although `.env` holds both variables.
      assert.match(stderr, / {2}- CONFIRM_CONTENT_OVERWRITE=1 is required\n/);
      assert.ok(stderr.includes(`  - CONFIRM_CONTENT_PLAN=${planId} is required\n`), stderr);
      assert.doesNotMatch(stdout, /"ok": true/);
      assert.deepEqual(await writes(), []);
      assert.deepEqual(served(), before);
    });

    test(`${publishPath}: refuses when a page only exists on production`, async (t) => {
      const { publish, run, served, writes } = await setup(t, publishPath);
      publish("staging", { "pages/about.mdx": ["same", EARLIER] });
      // Older than everything on staging: its age is no reason to drop it.
      publish("production", {
        "pages/about.mdx": ["same", EARLIER],
        "pages/only-there.mdx": ["never copied anywhere", EARLIER - 1],
      });
      const before = served();

      const { status, stderr } = await run();

      assert.equal(status, 1, stderr);
      assert.match(stderr, /! delete {5}pages\/only-there\.mdx {2}only on production/);
      assert.match(stderr, / {2}- only on production, would disappear: 1\n/);
      assert.deepEqual(await writes(), []);
      assert.deepEqual(served(), before);
    });

    test(`${publishPath}: runs once the reviewed list is confirmed`, async (t) => {
      const { publish, run, served } = await setup(t, publishPath);
      publish("staging", {
        "pages/about.mdx": ["staging text", EARLIER],
        "pages/new.mdx": ["staging page", EARLIER],
      });
      publish("production", {
        "pages/about.mdx": ["production text", LATER],
        "pages/only-there.mdx": ["production page", LATER],
      });
      const { planId } = await run({ args: ["--dry-run"] });

      const { status, stderr, stdout } = await run({ confirmation: confirm(planId) });

      assert.equal(status, 0, stderr);
      assert.match(stdout, /1 new, 1 overwritten, 1 deleted, 1 unchanged/);
      assert.deepEqual(served(), {
        "home.json": '{"title":"Home"}',
        "pages/about.mdx": mdx("staging text"),
        "pages/new.mdx": mdx("staging page"),
      });
    });

    test(`${publishPath}: a change after the review voids the confirmation`, async (t) => {
      const { publish, run, save, served, writes } = await setup(t, publishPath);
      publish("staging", { "pages/about.mdx": ["staging text", EARLIER] });
      publish("production", { "pages/about.mdx": ["production text", LATER] });
      const changes = {
        "production publishes": () =>
          publish("production", { "pages/about.mdx": ["published after the review", LATER + 1] }),
        "production saves a draft": () =>
          save("production", "pages/about.mdx", mdx("saved after the review"), LATER + 2),
        "staging publishes": () =>
          publish("staging", { "pages/about.mdx": ["not what was reviewed", EARLIER + 1] }),
      };

      let { planId } = await run({ args: ["--dry-run"] });
      for (const [name, change] of Object.entries(changes)) {
        change();
        const before = served();
        const refused = await run({ confirmation: confirm(planId) });
        assert.equal(refused.status, 1, name);
        assert.match(refused.stderr, /CONFIRM_CONTENT_PLAN does not match the current plan/, name);
        assert.deepEqual(served(), before, name);
        planId = refused.planId;
      }
      assert.deepEqual(await writes(), []);
    });

    test(`${publishPath}: needs no confirmation when staging is newer`, async (t) => {
      const { publish, run, served } = await setup(t, publishPath);
      publish("staging", {
        "pages/about.mdx": ["staging text", LATER],
        "pages/new.mdx": ["staging page", LATER],
      });
      publish("production", { "pages/about.mdx": ["production text", EARLIER] });

      const { status, stderr, stdout } = await run();

      assert.equal(status, 0, stderr);
      assert.match(stdout, / {4}overwrite {2}pages\/about\.mdx {2}staging is newer/);
      assert.match(stdout, / {4}create {5}pages\/new\.mdx\n/);
      assert.equal(served()["pages/about.mdx"], mdx("staging text"));
      assert.equal(served()["pages/new.mdx"], mdx("staging page"));
    });

    test(`${publishPath}: a dry run changes nothing and tells what a real run would do`, async (t) => {
      const { publish, run, writes } = await setup(t, publishPath);
      publish("staging", { "pages/about.mdx": ["staging text", EARLIER] });
      publish("production", { "pages/about.mdx": ["production text", LATER] });

      const { planId, status, stderr, stdout } = await run({ args: ["--dry-run"] });
      assert.equal(status, 0, stderr);
      assert.match(stdout, /a real run would be refused: .*\n {2}- newer on production than on staging: 1\n/);
      const summary = JSON.parse(stdout.slice(stdout.indexOf("{")));
      assert.deepEqual([summary.dryRun, summary.guard.ok, summary.plan.id], [true, false, planId]);

      // Different code stops the copy as well. The shared release history is a
      // live table, so a failed dry run must not leave a line there either.
      const mismatch = await run({ args: ["--dry-run"], productionCode: "f".repeat(40) });
      assert.equal(mismatch.status, 1);
      assert.match(mismatch.stdout, /a real run would be refused/);
      assert.match(mismatch.stderr, /Production Worker code does not match/);

      publish("staging", { "pages/about.mdx": ["newer staging text", LATER + 1] });
      const allowed = await run({ args: ["--dry-run"] });
      assert.match(allowed.stdout, /a real run would not be refused/);
      assert.deepEqual(await writes(), []);
    });
  }

  test("versioned: builds the live code with the packages of its own lockfile", async (t) => {
    const { publish, run, served } = await setup(t, "versioned");
    publish("staging", { "pages/about.mdx": ["staging text", LATER] });
    publish("production", { "pages/about.mdx": ["production text", EARLIER] });

    const { status, stderr, stdout } = await run();

    assert.equal(status, 0, stderr);
    const packages = `[publish-content] npm packages for code ${codeSha.slice(0, 12)}: Next ${nextVersion} `;
    assert.ok(stdout.includes(packages), stdout);
    assert.equal(served()["pages/about.mdx"], mdx("staging text"));
  });

  test("versioned: refuses when those packages cannot be installed", async (t) => {
    const { publish, run, served, writes } = await setup(t, "versioned");
    publish("staging", { "pages/about.mdx": ["staging text", LATER] });
    publish("production", { "pages/about.mdx": ["production text", EARLIER] });
    const before = served();

    const { status, stderr, stdout } = await run({ offline: true });

    assert.equal(status, 1);
    // What the release activity shows for the job.
    assert.equal(
      releaseRefusal(stdout + stderr),
      `Refused, nothing was changed: could not install the npm packages for code ${codeSha.slice(0, 12)} (Next ${nextVersion}): the npm registry could not be reached (ENOTFOUND).`,
    );
    assert.deepEqual((await writes()).filter((line) => !line.includes("release_history")), []);
    assert.deepEqual(served(), before);
  });

  test("versioned: content published during the build is not replaced", async (t) => {
    const { activate, publish, run, served } = await setup(t, "versioned");
    publish("staging", { "pages/about.mdx": ["staging text", LATER] });
    publish("production", { "pages/about.mdx": ["production text", EARLIER] });
    const newer = publish(
      "production",
      { "pages/about.mdx": ["published during the build", EARLIER + 1] },
      { active: false },
    );

    const { status, stderr } = await run({ duringBuild: activate("production", newer) });

    assert.equal(status, 1);
    assert.match(stderr, /The active publication changed before activation/);
    assert.equal(served()["pages/about.mdx"], mdx("published during the build"));
  });

  test("versioned: records when staging saved each page, for the sitemaps", async (t) => {
    const { publish, record, run, save } = await setup(t, "versioned");
    publish("staging", {
      "pages/about.mdx": ["staging text", LATER],
      "pages/new.mdx": ["staging page", LATER + 60_000],
    });
    // A draft saved after the published text does not date it.
    save("staging", "pages/about.mdx", mdx("a draft"), LATER + 120_000);
    publish("production", { "pages/about.mdx": ["production text", EARLIER] });

    const { status, stderr, stdout } = await run();

    assert.equal(status, 0, stderr);
    assert.ok(stdout.includes("[publish-content] dated 2 of 3 published files by when they were saved"), stdout);
    // The texts were written on staging. Nothing there records a save of the home page.
    assert.match(stderr, /no save on record for home\.json; the sitemap gives their pages no date/);
    const { sha, sitemap } = record();
    assert.deepEqual(sitemap, {
      version: 1,
      snapshotSha: sha,
      lastmod: { "/about": new Date(LATER).toISOString(), "/new": new Date(LATER + 60_000).toISOString() },
    });
  });

  test("legacy: refuses when what production publishes is not on record", async (t) => {
    const { databases, publish, run, writes } = await setup(t, "legacy");
    publish("staging", { "pages/about.mdx": ["staging text", LATER] });
    publish("production", { "pages/about.mdx": ["production text", EARLIER] });
    databases.production
      .prepare("DELETE FROM static_shell_overlays WHERE asset_path = ?")
      .run(PUBLICATION_BASELINE_PATH);

    const { status, stderr } = await run();

    assert.equal(status, 1);
    assert.match(stderr, / {2}- what production publishes is not on record, so nothing can be compared\n/);
    assert.deepEqual(await writes(), []);
  });
});

// Site Admin publishes what production itself has saved, after the site owner
// reviewed it against what is live.
describe("publish:content:prod", { concurrency: 2 }, () => {
  const HOME = '{"title":"Home"}';
  const reviewed = (live, candidate) => ({
    CONTENT_PUBLICATION_EXPECT_BASELINE: live, CONTENT_PUBLICATION_EXPECT_SNAPSHOT: candidate.sha,
  });

  test("records when each page was saved, for the sitemaps", async (t) => {
    const { publish, record, run, save, served } = await setup(t, "versioned");
    save("production", "home.json", HOME, EARLIER);
    publish("production", { "pages/about.mdx": ["first text", EARLIER], "pages/kept.mdx": ["never touched again", EARLIER] });
    const live = publicationSnapshot(served()).sha;
    // The site owner rewrites a page, saves it twice, and adds a page.
    save("production", "pages/about.mdx", mdx("second text"), LATER);
    save("production", "pages/about.mdx", mdx("second text"), LATER + 30_000);
    save("production", "pages/new.mdx", mdx("a new page"), LATER + 60_000);
    const candidate = publicationSnapshot({
      "home.json": HOME,
      "pages/about.mdx": mdx("second text"),
      "pages/kept.mdx": mdx("never touched again"),
      "pages/new.mdx": mdx("a new page"),
    });

    const { status, stderr, stdout } = await run({ fromStaging: false, confirmation: reviewed(live, candidate) });

    assert.equal(status, 0, stderr);
    assert.ok(stdout.includes("[publish-content] dated 4 of 4 published files by when they were saved"), stdout);
    const { sha, sitemap, sources } = record();
    assert.deepEqual(sources, candidate.sources);
    assert.deepEqual(sitemap, {
      version: 1,
      snapshotSha: sha,
      lastmod: {
        "/": new Date(EARLIER).toISOString(),
        // Saved again unchanged, a text is as old as the first of those saves.
        "/about": new Date(LATER).toISOString(),
        "/kept": new Date(EARLIER).toISOString(),
        "/new": new Date(LATER + 60_000).toISOString(),
      },
    });
  });

  test("a database that cannot say when the pages were saved costs only the dates", async (t) => {
    const { publish, record, run, save, served } = await setup(t, "versioned");
    save("production", "home.json", HOME, EARLIER);
    publish("production", { "pages/about.mdx": ["first text", EARLIER] });
    const live = publicationSnapshot(served()).sha;
    save("production", "pages/about.mdx", mdx("second text"), LATER);
    const candidate = publicationSnapshot({ "home.json": HOME, "pages/about.mdx": mdx("second text") });

    const { status, stderr } = await run({
      fromStaging: false,
      confirmation: reviewed(live, candidate),
      events: [{ match: "FROM content_files_history WHERE rel_path IN", status: 500 }],
    });

    assert.equal(status, 0, stderr);
    assert.match(stderr, /could not read when the published files were saved; the sitemap gives their pages no date/);
    assert.equal(served()["pages/about.mdx"], mdx("second text"));
    // Not the minute in which this run wrote the files out.
    assert.deepEqual(record().sitemap.lastmod, {});
  });
});
