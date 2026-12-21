// The mirror used to overwrite and delete the target's content without asking.
// Content is edited per environment, so the target is often the newer side:
// these cases run the whole command against two SQLite databases with the real
// schema and check what survives.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { createClient } from "@libsql/client";

import { createDbDocumentRepository } from "../../lib/server/db-content-store.ts";
import { copyContentDb } from "../../scripts/content/copy-content-db.mjs";

const EARLIER = Date.UTC(2026, 7, 1);
const LATER = Date.UTC(2026, 11, 1);
const COLUMNS = ["rel_path", "body", "is_binary", "sha", "size", "updated_at", "updated_by"];

function file(relPath, body, updatedAt, overrides = {}) {
  const bytes = Buffer.from(body);
  return {
    rel_path: relPath,
    body: bytes,
    is_binary: 0,
    sha: createHash("sha1").update(bytes).digest("hex"),
    size: bytes.byteLength,
    updated_at: updatedAt,
    updated_by: "editor",
    ...overrides,
  };
}

async function makeDatabase(files, { history = true } = {}) {
  const client = createClient({ url: ":memory:" });
  const migrations = ["001_content_files.sql"];
  if (history) migrations.push("002_content_files_history.sql");
  for (const name of migrations) {
    await client.executeMultiple(await readFile(path.join("migrations", name), "utf8"));
  }
  for (const row of files) {
    await client.execute({
      sql: `INSERT INTO content_files (${COLUMNS.join(", ")}) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      args: COLUMNS.map((column) => row[column]),
    });
  }
  return client;
}

async function readTable(client, table) {
  const { rows } = await client.execute(
    `SELECT rel_path, hex(body) AS body, is_binary, sha, size, updated_at, updated_by
       FROM ${table} ORDER BY rel_path, updated_at`,
  );
  return rows.map((row) => ({ ...row, body: Buffer.from(row.body, "hex") }));
}

async function setup({ production, productionHistory = true, staging }) {
  const databases = {
    staging: await makeDatabase(staging),
    production: await makeDatabase(production, { history: productionHistory }),
  };
  const events = [];
  let failOn = null;
  async function query({ env, sql, params = [] }) {
    assert.ok(params.length <= 100, "D1 binds at most 100 parameters per query");
    if (failOn?.test(sql)) throw new Error("connection lost");
    if (!/^\s*SELECT\b/i.test(sql)) events.push(`write ${env}`);
    return (await databases[env].execute({ sql, args: params })).rows;
  }
  async function run({ confirmation, ...args } = {}) {
    const printed = { stderr: [], stdout: [] };
    const printer = (stream) => (text) => {
      events.push(stream);
      printed[stream].push(text);
    };
    events.length = 0;
    const summary = await copyContentDb({
      args: {
        dryRun: false,
        json: false,
        only: [],
        quiet: false,
        sourceEnv: "staging",
        targetEnv: "production",
        ...args,
      },
      confirmation,
      query,
      stderr: printer("stderr"),
      stdout: printer("stdout"),
    });
    return {
      events: [...events],
      stderr: printed.stderr.join("\n"),
      stdout: printed.stdout.join("\n"),
      summary,
    };
  }
  return {
    content: (env) => readTable(databases[env], "content_files"),
    databases,
    failOn: (pattern) => {
      failOn = pattern;
    },
    history: (env) => readTable(databases[env], "content_files_history"),
    run,
  };
}

const confirm = (planId) => ({ overwrite: true, planId });

test("copy guard: refuses to overwrite a file the target saved later", async () => {
  const production = [file("pages/about.mdx", "edited on production", LATER)];
  const { content, history, run } = await setup({
    staging: [file("pages/about.mdx", "old staging copy", EARLIER)],
    production,
  });

  const { events, stderr, stdout, summary } = await run();

  assert.equal(summary.ok, false);
  assert.equal(summary.copied, 0);
  assert.deepEqual(summary.guard.risks, ["newer on production than on staging: 1"]);
  assert.match(
    stderr,
    /! overwrite {2}pages\/about\.mdx {2}production is newer \(staging 2026-08-01T00:00:00\.000Z, production 2026-12-01T00:00:00\.000Z\)/,
  );
  assert.match(stderr, /refused, nothing was changed/);
  assert.equal(stdout, "");
  assert.deepEqual(events, ["stderr"], "a refusal must not write anything");
  assert.deepEqual(await content("production"), production);
  assert.deepEqual(await history("production"), []);
});

test("copy guard: refuses to delete a file only the target has", async () => {
  const shared = file("pages/about.mdx", "same on both sides", EARLIER);
  // Older than everything on the source: its age is no reason to drop it.
  const onlyThere = file("posts/only-there.mdx", "never copied anywhere", EARLIER - 1);
  const { content, run } = await setup({
    staging: [shared],
    production: [shared, onlyThere],
  });

  const { events, stderr, summary } = await run();

  assert.equal(summary.ok, false);
  assert.deepEqual(summary.guard.risks, ["only on production, would be deleted: 1"]);
  assert.match(stderr, /! delete {5}posts\/only-there\.mdx {2}only on production/);
  assert.deepEqual(events, ["stderr"]);
  assert.deepEqual(await content("production"), [shared, onlyThere]);
});

test("copy guard: runs once exactly the reviewed plan is confirmed", async () => {
  const staging = [
    file("pages/about.mdx", "staging about", EARLIER),
    file("posts/new.mdx", "staging post", EARLIER),
  ];
  const { content, run } = await setup({
    staging,
    production: [
      file("pages/about.mdx", "production about", LATER),
      file("posts/only-there.mdx", "production post", LATER),
    ],
  });
  const { id } = (await run({ dryRun: true })).summary.plan;

  const incomplete = [
    [{ overwrite: true, planId: "" }, `CONFIRM_CONTENT_PLAN=${id} is required`],
    [{ overwrite: false, planId: id }, "CONFIRM_CONTENT_OVERWRITE=1 is required"],
    [confirm("000000000000"), `CONFIRM_CONTENT_PLAN does not match the current plan ${id}`],
  ];
  for (const [confirmation, reason] of incomplete) {
    const { events, stderr, summary } = await run({ confirmation });
    assert.equal(summary.ok, false);
    assert.deepEqual(summary.guard.reasons, [reason]);
    assert.ok(stderr.includes(reason));
    assert.deepEqual(events, ["stderr"]);
  }

  const { events, stdout, summary } = await run({ confirmation: confirm(id) });

  assert.equal(summary.ok, true);
  assert.equal(summary.copied, 2);
  assert.equal(summary.deleted, 1);
  assert.equal(events[0], "stdout", "the list is printed before the first write");
  assert.match(stdout, /! overwrite {2}pages\/about\.mdx[\s\S]*copied 2 of 2 content_files rows/);
  assert.deepEqual(await content("production"), staging);
});

test("copy guard: an edit saved after the review voids the confirmation", async () => {
  const { content, databases, run } = await setup({
    staging: [file("pages/about.mdx", "staging", EARLIER)],
    production: [file("pages/about.mdx", "production", LATER)],
  });
  const { id } = (await run({ dryRun: true })).summary.plan;
  await createDbDocumentRepository({ executor: databases.production }).writeText(
    "pages/about.mdx",
    "saved after the review",
  );

  const { summary } = await run({ confirmation: confirm(id) });

  assert.equal(summary.ok, false);
  assert.notEqual(summary.plan.id, id);
  assert.equal((await content("production"))[0].body.toString(), "saved after the review");
});

test("copy guard: replaced and deleted versions are kept in the target's history", async () => {
  const replaced = file("pages/about.mdx", "production about", LATER, { updated_by: "author" });
  const deleted = file("posts/only-there.mdx", "production post", LATER, { updated_by: null });
  const deletedBinary = file("assets/logo.png", Buffer.from([0, 255, 1, 128]), LATER, {
    is_binary: 1,
  });
  const { content, databases, history, run } = await setup({
    staging: [file("pages/about.mdx", "staging about", EARLIER)],
    production: [deletedBinary, replaced, deleted],
  });
  const { id } = (await run({ dryRun: true })).summary.plan;

  const { summary } = await run({ confirmation: confirm(id) });

  assert.equal(summary.archived, 3);
  assert.equal((await content("production")).length, 1);
  assert.deepEqual(await history("production"), [deletedBinary, replaced, deleted]);
  assert.deepEqual(await history("staging"), [], "the source is only read");
  // The Versions API reads these rows, so both files can be restored there.
  const repository = createDbDocumentRepository({ executor: databases.production });
  for (const row of [replaced, deleted]) {
    const revision = await repository.readRevision(row.rel_path, row.sha);
    assert.equal(revision.content, row.body.toString());
  }
});

test("copy guard: a version history already holds is not stored twice", async () => {
  const { databases, history, run } = await setup({
    staging: [file("pages/about.mdx", "staging about", EARLIER)],
    production: [],
  });
  const repository = createDbDocumentRepository({ executor: databases.production });
  await repository.writeText("pages/about.mdx", "first save");
  await repository.writeText("pages/about.mdx", "second save");
  // How a mirrored row is stored: as text, where the runtime store binds bytes.
  await databases.production.execute("UPDATE content_files SET body = CAST(body AS TEXT)");
  const before = await history("production");
  const { id } = (await run({ dryRun: true })).summary.plan;

  const { summary } = await run({ confirmation: confirm(id) });

  assert.equal(summary.ok, true);
  assert.equal(before.length, 2);
  assert.deepEqual(await history("production"), before);
});

test("copy guard: nothing is overwritten when history cannot be written", async () => {
  const production = [file("pages/about.mdx", "production", EARLIER)];
  const { content, run } = await setup({
    staging: [file("pages/about.mdx", "staging", LATER), file("posts/new.mdx", "new", LATER)],
    production,
    productionHistory: false,
  });

  await assert.rejects(() => run(), /content_files was not changed: .*content_files_history/);
  assert.deepEqual(await content("production"), production);
});

test("copy guard: an interrupted run can be repeated without losing a version", async () => {
  const replaced = file("pages/about.mdx", "production about", LATER);
  const deleted = file("posts/only-there.mdx", "production post", LATER);
  const staging = [file("pages/about.mdx", "staging about", EARLIER)];
  const { content, failOn, history, run } = await setup({
    staging,
    production: [replaced, deleted],
  });
  const first = (await run({ dryRun: true })).summary.plan.id;
  failOn(/^\s*DELETE/);
  await assert.rejects(() => run({ confirmation: confirm(first) }), /connection lost/);
  assert.deepEqual(await content("production"), [...staging, deleted]);

  failOn(null);
  const second = (await run({ dryRun: true })).summary.plan;
  assert.deepEqual(second.overwrite, []);
  await run({ confirmation: confirm(second.id) });

  assert.deepEqual(await content("production"), staging);
  assert.deepEqual(await history("production"), [replaced, deleted]);
});

test("copy guard: a source that is newer everywhere needs no confirmation", async () => {
  const unchanged = file("home.json", "{}", EARLIER);
  const replaced = file("pages/about.mdx", "production about", EARLIER);
  const staging = [
    // Same content saved again on staging: nothing to copy.
    { ...unchanged, updated_at: LATER },
    file("pages/about.mdx", "staging about", LATER),
    file("posts/new.mdx", "staging post", LATER),
  ];
  const { content, history, run } = await setup({ staging, production: [unchanged, replaced] });

  const { stdout, summary } = await run();

  assert.equal(summary.ok, true);
  assert.deepEqual(summary.guard, { ok: true, risks: [], reasons: [] });
  assert.equal(summary.copied, 2);
  assert.equal(summary.plan.unchanged, 1);
  assert.match(stdout, / {4}overwrite {2}pages\/about\.mdx {2}staging is newer/);
  assert.deepEqual(await content("production"), [unchanged, staging[1], staging[2]]);
  assert.deepEqual(await history("production"), [replaced]);
});

test("copy guard: save times that prove nothing count as a risk", async () => {
  for (const [sourceTime, targetTime] of [
    [LATER, LATER],
    ["not a time", EARLIER],
    [LATER, 0],
  ]) {
    const { run } = await setup({
      staging: [file("pages/about.mdx", "staging", sourceTime)],
      production: [file("pages/about.mdx", "production", targetTime)],
    });
    const refused = await run();
    assert.equal(refused.summary.ok, false);
    assert.equal(refused.summary.plan.overwrite[0].newer, "unclear");
    assert.match(refused.stderr, /cannot tell which is newer/);
    // Still confirmable: an unreadable time must not change the plan id.
    const { summary } = await run({ confirmation: confirm(refused.summary.plan.id) });
    assert.equal(summary.ok, true);
  }
});

test("copy guard: production → staging goes through the same checks", async () => {
  const stagingOnly = file("posts/draft.mdx", "staging draft", LATER);
  const stagingNewer = file("pages/about.mdx", "staging about", LATER);
  const production = [file("pages/about.mdx", "production about", EARLIER)];
  const { content, history, run } = await setup({
    staging: [stagingNewer, stagingOnly],
    production,
  });
  const direction = { sourceEnv: "production", targetEnv: "staging" };

  const refused = await run(direction);
  assert.equal(refused.summary.ok, false);
  assert.deepEqual(refused.summary.guard.risks, [
    "newer on staging than on production: 1",
    "only on staging, would be deleted: 1",
  ]);

  const planId = refused.summary.plan.id;
  const { summary } = await run({ ...direction, confirmation: confirm(planId) });
  assert.equal(summary.ok, true);
  assert.deepEqual(await content("staging"), production);
  assert.deepEqual(await history("staging"), [stagingNewer, stagingOnly]);
  assert.deepEqual(await history("production"), []);
});

test("copy guard: --only checks its own files and leaves the rest alone", async () => {
  const now = file("now.json", '{"now":"production"}', LATER);
  const onlyThere = file("posts/only-there.mdx", "production post", LATER);
  const stagingNow = file("now.json", '{"now":"staging"}', EARLIER);
  const { content, history, run } = await setup({
    staging: [stagingNow, file("posts/new.mdx", "not selected", LATER)],
    production: [now, onlyThere],
  });

  const refused = await run({ only: ["now.json"] });
  assert.equal(refused.summary.ok, false);
  assert.deepEqual(refused.summary.guard.risks, ["newer on production than on staging: 1"]);
  assert.deepEqual(refused.summary.plan.delete, []);

  const planId = refused.summary.plan.id;
  const { summary } = await run({ only: ["now.json"], confirmation: confirm(planId) });
  assert.equal(summary.mode, "selected");
  assert.equal(summary.copied, 1);
  assert.equal(summary.deleted, 0);
  assert.deepEqual(await content("production"), [stagingNow, onlyThere]);
  assert.deepEqual(await history("production"), [now]);
});

test("copy guard: --dry-run lists the plan, writes nothing and still succeeds", async () => {
  const production = [
    file("pages/about.mdx", "production", LATER),
    file("posts/only-there.mdx", "production post", LATER),
  ];
  const { content, history, run } = await setup({
    staging: [file("pages/about.mdx", "staging", EARLIER), file("posts/new.mdx", "new", EARLIER)],
    production,
  });

  const { events, stdout, summary } = await run({ dryRun: true });

  assert.equal(summary.ok, true);
  assert.deepEqual([summary.copied, summary.deleted, summary.archived], [0, 0, 0]);
  assert.equal(summary.guard.ok, false);
  assert.match(stdout, /1 new, 1 overwritten, 1 deleted, 0 unchanged/);
  assert.match(stdout, /create {5}posts\/new\.mdx/);
  assert.match(stdout, /would copy 2 of 2 content_files rows .*deleted=1/);
  assert.match(stdout, /a real run would be refused/);
  assert.deepEqual(events, ["stdout"]);
  assert.deepEqual(await content("production"), production);
  assert.deepEqual(await history("production"), []);
});

test("copy guard: --json keeps stdout to one document, --quiet still shows a refusal", async () => {
  const { run } = await setup({
    staging: [file("pages/about.mdx", "staging", EARLIER)],
    production: [file("pages/about.mdx", "production", LATER)],
  });

  const dryRun = await run({ dryRun: true, json: true });
  assert.deepEqual(JSON.parse(dryRun.stdout), dryRun.summary);
  assert.equal(dryRun.stderr, "");

  const refused = await run({ json: true, quiet: true });
  assert.equal(JSON.parse(refused.stdout).ok, false);
  assert.match(refused.stderr, /CONFIRM_CONTENT_OVERWRITE=1 is required/);

  const planId = refused.summary.plan.id;
  const done = await run({ json: true, confirmation: confirm(planId) });
  assert.deepEqual(JSON.parse(done.stdout), done.summary);
  assert.equal(done.summary.copied, 1);
  assert.equal(done.events[0], "stderr", "the list is printed before the first write");
});

// The command itself, with Cloudflare's API replaced: exit codes are what the
// release runner sees, and the confirmation has to come from the shell.
test("copy guard: the command takes its confirmation from the shell, never from .env", async (t) => {
  // Resolved, because the script only runs when its own path matches argv.
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "copy-content-db-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const rel of ["scripts/content/copy-content-db.mjs", "scripts/_lib", "wrangler.toml"]) {
    await cp(rel, path.join(root, rel), { recursive: true });
  }
  const { d1DatabaseIdForEnv } = await import("../../scripts/_lib/wrangler-d1.mjs");
  const row = (body, updated_at) => ({
    rel_path: "now.json",
    body_hex: Buffer.from(body).toString("hex"),
    is_binary: 0,
    sha: `sha-${body}`,
    size: body.length,
    updated_at,
    updated_by: null,
  });
  const production = d1DatabaseIdForEnv({ root, env: "production" });
  await writeFile(
    path.join(root, "fake-d1.mjs"),
    `import fs from "node:fs";
     globalThis.fetch = async (url, init) => {
       const { sql } = JSON.parse(init.body);
       const target = url.includes(${JSON.stringify(production)});
       if (!/^\\s*SELECT/.test(sql)) fs.appendFileSync(${JSON.stringify(path.join(root, "writes.log"))}, "write\\n");
       const rows = target ? ${JSON.stringify([row("production", LATER)])} : ${JSON.stringify([row("staging", EARLIER)])};
       return new Response(JSON.stringify({ success: true, result: [{ success: true, results: rows }] }));
     };`,
  );
  const writes = () => readFile(path.join(root, "writes.log"), "utf8").catch(() => "");
  const writeDotEnv = (lines = []) =>
    writeFile(
      path.join(root, ".env"),
      ["CLOUDFLARE_ACCOUNT_ID=test", "CLOUDFLARE_API_TOKEN=test", ...lines].join("\n"),
    );
  const command = (env = {}) =>
    spawnSync(
      process.execPath,
      [
        "--import",
        pathToFileURL(path.join(root, "fake-d1.mjs")).href,
        path.join(root, "scripts/content/copy-content-db.mjs"),
        "--only=now.json",
        "--json",
      ],
      { encoding: "utf8", env: { PATH: process.env.PATH, ...env } },
    );

  await writeDotEnv();
  const refused = command();
  assert.equal(refused.status, 1, refused.stderr);
  const { id } = JSON.parse(refused.stdout).plan;

  const confirmation = { CONFIRM_CONTENT_OVERWRITE: "1", CONFIRM_CONTENT_PLAN: id };
  await writeDotEnv(Object.entries(confirmation).map(([name, value]) => `${name}=${value}`));
  assert.equal(command().status, 1);
  assert.equal(await writes(), "");

  const confirmed = command(confirmation);
  assert.equal(confirmed.status, 0, confirmed.stderr);
  assert.equal(JSON.parse(confirmed.stdout).copied, 1);
  assert.equal(await writes(), "write\nwrite\n", "one history copy, one overwrite");
});
