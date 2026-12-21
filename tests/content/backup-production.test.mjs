// The weekly backup is the only copy of production that nobody can publish over.
// These cases run the real commands against a SQLite database and a stand-in for
// Cloudflare, and then look at the folder they leave behind.

import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { after, before, describe } from "node:test";
import { pathToFileURL } from "node:url";

import { createPartial, openRoot } from "../../scripts/_lib/backup-store.mjs";
import { d1DatabaseIdForEnv } from "../../scripts/_lib/wrangler-d1.mjs";
import { renderTemplate } from "../../scripts/release/setup-runner.mjs";

const DAY = 24 * 60 * 60 * 1000;
const START = Date.UTC(2026, 11, 21, 4, 30);
const WORKER_VERSION = "running-worker";
const PROTECTED_BODY = "Only for people with the password.";
const PASSWORD_HASH = "scrypt-hash-of-the-password";
const JOB_LOG = "log line of a release job";
const TOKEN = "cloudflare-token-for-tests";

const digest = (algorithm, body) => createHash(algorithm).update(body).digest("hex");
const base64 = (body) => Buffer.from(body).toString("base64");
const backupName = (time) => `production-${new Date(time).toISOString().replace(/\.\d+|[-:]/g, "")}`;

// Longer than one SQL statement may be, with characters of one to four bytes.
const LONG_PAGE = `${"It's a “long” page; 论文 🙂\n".repeat(4000)}`;

// Every byte value, so neither half of a split is valid text.
const LARGE_BINARY = Buffer.from({ length: 150_000 }, (_, index) => (index * 7) % 256);

const SAVED = {
  "components/data.bin": LARGE_BINARY,
  "home.json": '{"title":"Home"}',
  "pages/long.mdx": LONG_PAGE,
  "pages/protected.mdx": PROTECTED_BODY,
  "filesystem/protected-routes.json": JSON.stringify([{ path: "/protected", password: PASSWORD_HASH }]),
};

const MEDIA = [
  { key: "blog/1/chart.png", body: base64("a chart"), type: "image/png" },
  { key: "blog/1/embed.html", body: base64("<p>An embedded page</p>"), type: "text/html" },
  { key: "blog/2/", body: "", type: "application/x-directory" },
  { key: "uploads/2026/12/photo.jpg", body: base64("a photo"), type: "image/jpeg" },
];

const NEW_PHOTO = { key: "new.jpg", body: base64("a new photo"), type: "image/jpeg" };

const execute = (file, args, options) =>
  new Promise((resolve) => {
    execFile(file, args, options, (error, stdout, stderr) => {
      resolve({ output: stdout + stderr, status: error ? error.code : 0 });
    });
  });

let checkout;
let repo;

before(async () => {
  // As on the Mac mini: the copy that runs has neither packages nor credentials.
  checkout = await realpath(await mkdtemp(path.join(tmpdir(), "backup-checkout-")));
  for (const rel of ["lib", "scripts", "wrangler.toml"]) await cp(rel, path.join(checkout, rel), { recursive: true });
  repo = path.join(checkout, "persistent-repo");
  await mkdir(repo);
  await writeFile(
    path.join(repo, ".env"),
    `CLOUDFLARE_ACCOUNT_ID=account\nCLOUDFLARE_API_TOKEN=${TOKEN}\nNEXTAUTH_SECRET=secret-for-tests\nSITE_ADMIN_GITHUB_USERS=owner\n`,
  );
});

after(() => rm(checkout, { force: true, recursive: true }));

async function setup(t) {
  const folder = await realpath(await mkdtemp(path.join(tmpdir(), "backup-")));
  const databaseFile = path.join(folder, "production.sqlite");
  const root = path.join(folder, "backups");
  const writeLog = path.join(folder, "writes.log");
  const requestLog = path.join(folder, "requests.log");
  const db = new DatabaseSync(databaseFile);
  t.after(async () => {
    db.close();
    await rm(folder, { force: true, recursive: true });
  });
  for (const name of (await readdir("migrations")).sort()) db.exec(await readFile(path.join("migrations", name), "utf8"));

  function save(relPath, body, updatedAt = START) {
    // Site Admin saves text as text; imported content is stored as bytes.
    const stored = relPath.endsWith(".json") ? Buffer.from(body) : body;
    const row = [relPath, stored, digest("sha1", body), Buffer.byteLength(body), updatedAt];
    const columns = "(rel_path, body, sha, size, updated_at) VALUES (?, ?, ?, ?, ?)";
    db.prepare(`INSERT OR REPLACE INTO content_files ${columns}`).run(...row);
    db.prepare(`INSERT INTO content_files_history ${columns}`).run(...row);
  }
  for (const [relPath, body] of Object.entries(SAVED)) save(relPath, body);

  const publish = db.prepare(
    `INSERT INTO static_shell_overlay_versions (snapshot_id, asset_path, body, content_type, content_sha, updated_at)
     VALUES (?, ?, ?, 'text/html', ?, 1)`,
  );
  for (const generation of ["older", "live"]) {
    const html = `<h1>${generation}</h1>${LONG_PAGE}`;
    publish.run(generation, "/__static/index.html", html, digest("sha1", html));
  }
  db.exec(`
    INSERT INTO static_shell_overlay_active VALUES ('${WORKER_VERSION}', 'live', 'older', 1), ('older-worker', 'older', NULL, 1);
    INSERT INTO static_shell_overlays (asset_path, body, content_sha, updated_at) VALUES ('/__static/index.html', 'legacy', 'x', 1);
    INSERT INTO calendar_projection_exclusions VALUES ('one', '2026-12-01', '2026-12-02', 1, '["a;b"]', 9007199254740993);
    INSERT INTO release_jobs (id, action, script, target, status, actor, error, created_at, updated_at)
      VALUES ('job', 'status', 's', 'production', 'failed', 'owner', '${JOB_LOG}', 1, 1);
    CREATE TABLE _cf_KV (key TEXT PRIMARY KEY, value BLOB) WITHOUT ROWID;
  `);

  const options = ({ bucket, events, now = START, worker } = {}) => ({
    env: {
      HOME: folder,
      NODE_OPTIONS: `--no-warnings --import=${pathToFileURL(path.resolve("tests/helpers/fake-cloudflare.mjs"))}`,
      FAKE_CLOUDFLARE: JSON.stringify({
        bucket: { files: MEDIA, listedBy: "site-admin", ...bucket },
        databases: { [d1DatabaseIdForEnv({ root: checkout, env: "production" })]: databaseFile },
        events,
        now,
        requestLog,
        workers: { "jinnkunn-site": { message: "code=abc overlay=versioned", versionId: WORKER_VERSION, ...worker } },
        writeLog,
      }),
    },
    cwd: folder,
  });
  const script = (name) => path.join(checkout, "scripts/content", name);
  const backup = [script("backup-production.mjs"), `--dir=${root}`, `--repo=${repo}`];

  return {
    backUp: (situation = {}) => execute(process.execPath, [...backup, ...(situation.args ?? [])], options(situation)),
    db,
    drill: (...args) => execute(process.execPath, [script("restore-drill.mjs"), `--dir=${root}`, ...args], options()),
    execute: (file, args) => execute(file, args, options()),
    folder,
    names: async () => (await readdir(root)).filter((name) => /^(\.partial-)?production-/.test(name)).sort(),
    requests: async () => (await readFile(requestLog, "utf8")).split("\n").filter(Boolean),
    root,
    save,
    start: (situation) => spawn(process.execPath, backup, { ...options(situation), stdio: "ignore" }),
    status: async () => JSON.parse(await readFile(path.join(root, "status.json"), "utf8")),
    writeLog,
  };
}

/** Twelve backups from the weeks before, oldest first. Returns their names. */
async function addOlderBackups({ root }) {
  await openRoot(root);
  const names = [];
  for (let time = START - 12 * 7 * DAY; time < START; time += 7 * DAY) {
    const partial = await createPartial(root, backupName(time));
    await mkdir(path.join(partial.dir, "content"));
    await writeFile(path.join(partial.dir, "content/home.json"), "{}");
    const files = [{ path: "content/home.json", bytes: 2, sha256: digest("sha256", "{}") }];
    await partial.finish({ startedAt: new Date(time).toISOString(), files });
    names.push(backupName(time));
  }
  return names;
}

const passed = ({ output, status }) => assert.equal(status, 0, output);
const failed = ({ output, status }, message) => {
  assert.equal(status, 1, output);
  assert.match(output, message);
};

const until = async (condition) => {
  for (const deadline = Date.now() + 10_000; !(await condition()); ) {
    assert.ok(Date.now() < deadline, "timed out");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

describe("a backup of production", { concurrency: true }, () => {
  test("holds what the site needs and can be restored", async (t) => {
    const site = await setup(t);
    const result = await site.backUp();
    passed(result);
    assert.deepEqual(await site.names(), [backupName(START)]);
    const dir = path.join(site.root, backupName(START));

    for (const [relPath, body] of Object.entries(SAVED)) {
      assert.ok((await readFile(path.join(dir, "content", relPath))).equals(Buffer.from(body)), relPath);
    }
    for (const { body, key } of MEDIA.filter(({ body: bytes }) => bytes)) {
      assert.equal(await readFile(path.join(dir, "images", key), "base64"), body, key);
    }

    // D1 refuses to import a longer statement.
    const statements = (await readFile(path.join(dir, "database.sql"), "utf8")).split(";\n");
    assert.ok(statements.length > 20 && statements.every((statement) => Buffer.byteLength(statement) < 100_000));

    const kept = path.join(site.folder, "restored.sqlite");
    const drill = await site.drill(`--keep=${kept}`);
    passed(drill);
    const restored = new DatabaseSync(kept, { readOnly: true });
    t.after(() => restored.close());
    const read = (sql, bigints = false) =>
      [site.db, restored].map((db) => {
        const statement = db.prepare(sql);
        statement.setReadBigInts(bigints);
        return statement.all();
      });
    for (const sql of [
      "SELECT rowid, *, typeof(body) FROM content_files",
      "SELECT * FROM content_files_history",
      "SELECT * FROM calendar_projection_exclusions",
      `SELECT * FROM static_shell_overlay_active WHERE worker_version_id = '${WORKER_VERSION}'`,
      "SELECT * FROM static_shell_overlay_versions WHERE snapshot_id = 'live'",
      "SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE '%cf_KV' ORDER BY type, name",
    ]) {
      const [original, copy] = read(sql, true);
      assert.ok(original.length > 0, sql);
      assert.deepEqual(copy, original, sql);
    }
    // Older publications, the unused table and the release queue stay behind.
    for (const table of ["static_shell_overlay_active", "static_shell_overlay_versions"]) {
      assert.equal(restored.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 1, table);
    }
    for (const table of ["static_shell_overlays", "release_jobs"]) {
      assert.equal(restored.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0, table);
    }
  });

  test("only reads, and logs neither content nor secrets", async (t) => {
    const site = await setup(t);
    const result = await site.backUp();
    passed(result);
    const drill = await site.drill();
    passed(drill);
    assert.equal(existsSync(site.writeLog), false, "nothing but SELECT reached the database");
    for (const request of await site.requests()) assert.match(request, /^(GET |POST \S+\/query SELECT )/);
    for (const secret of [PROTECTED_BODY, PASSWORD_HASH, JOB_LOG, TOKEN, "secret-for-tests", "owner"]) {
      assert.ok(!(result.output + drill.output).includes(secret), secret);
    }
  });

  test("is readable by its owner only", async (t) => {
    const site = await setup(t);
    await mkdir(site.root, { mode: 0o755 });
    passed(await site.backUp());
    const everything = [".", ...(await readdir(site.root, { recursive: true }))];
    assert.ok(everything.length > 15);
    for (const name of everything) {
      const { mode } = await stat(path.join(site.root, name));
      assert.equal(mode & 0o077, 0, `${name} has mode ${(mode & 0o777).toString(8)}`);
    }
  });

  test("fetches only the media that changed since the last one", async (t) => {
    const site = await setup(t);
    passed(await site.backUp());
    const [chart, embed, folder, photo] = MEDIA;
    const changed = { ...chart, body: base64("a new chart") };
    const added = { key: "blog/3/new.png", body: base64("new"), type: "image/png" };
    const before = (await site.requests()).length;
    passed(await site.backUp({ bucket: { files: [changed, embed, folder, added] }, now: START + 7 * DAY }));
    const downloads = (await site.requests()).slice(before).filter((line) => line.includes("cdn.jinkunchen.com"));
    assert.deepEqual(downloads.map((line) => new URL(line.split(" ")[1]).pathname).sort(), ["/blog/1/chart.png", "/blog/3/new.png"]);

    const images = async (time) => (await readdir(path.join(site.root, backupName(time), "images"), { recursive: true })).sort();
    assert.ok((await images(START)).includes(photo.key), "a file deleted online stays in the earlier backup");
    assert.ok(!(await images(START + 7 * DAY)).includes(photo.key));
    passed(await site.drill());
    passed(await site.drill(`--backup=${backupName(START)}`));
  });

  test("lists the whole bucket through the Cloudflare API when Site Admin cannot", async (t) => {
    const site = await setup(t);
    passed(await site.backUp({ bucket: { listedBy: "cloudflare", pageSize: 1 } }));
    const manifest = JSON.parse(await readFile(path.join(site.root, backupName(START), "manifest.json"), "utf8"));
    const listed = [...manifest.files.map(({ key }) => key).filter(Boolean), ...manifest.media.emptyFolders];
    assert.deepEqual(listed.sort(), MEDIA.map(({ key }) => key));
  });

  test("replaces the oldest of twelve", async (t) => {
    const site = await setup(t);
    const [, ...newer] = await addOlderBackups(site);
    passed(await site.backUp());
    assert.deepEqual(await site.names(), [...newer, backupName(START)]);
  });

  test("points out a page that production itself holds damaged", async (t) => {
    const site = await setup(t);
    site.db.exec("UPDATE content_files SET sha = 'other' WHERE rel_path = 'home.json'");
    const result = await site.backUp();
    passed(result);
    assert.match(result.output, /warning: 1 row of content_files did not match its own checksum/);
    passed(await site.drill());
  });

  test("never mixes two states of the content", async (t) => {
    const site = await setup(t);
    const body = "saved while the backup was running";
    const row = `'home.json', '${body}', '${digest("sha1", body)}', ${body.length}, ${START}`;
    const columns = "(rel_path, body, sha, size, updated_at)";
    passed(
      await site.backUp({
        events: [
          {
            // The saved files have been read, their history has not.
            at: 1,
            match: 'FROM "content_files_history"',
            sql: `INSERT OR REPLACE INTO content_files ${columns} VALUES (${row});
                  INSERT INTO content_files_history ${columns} VALUES (${row});`,
          },
        ],
      }),
    );
    const dir = path.join(site.root, backupName(START));
    assert.equal(await readFile(path.join(dir, "content/home.json"), "utf8"), body);
    passed(await site.drill());

    const busy = { match: 'FROM "content_files_history"', sql: "UPDATE content_files SET updated_at = updated_at + 1" };
    failed(await site.backUp({ events: [busy], now: START + DAY }), /Production changed during each of 4 reads/);
  });

  test("covers a Worker that still reads the older publication table", async (t) => {
    const site = await setup(t);
    passed(await site.backUp({ worker: { message: "code=abc" } }));
    const { database } = JSON.parse(await readFile(path.join(site.root, backupName(START), "manifest.json"), "utf8"));
    assert.equal(database.tables.static_shell_overlays.rows, 1);
    assert.equal(database.tables.static_shell_overlay_versions.rows, 0);
  });
});

describe("a backup that cannot be completed", { concurrency: true }, () => {
  const cases = [
    ["a database error", "database", /Cloudflare D1 refused a read: HTTP 500/, { events: [{ match: "calendar_event_entities", status: 500 }] }],
    ["a missing publication", "database", /no publication/, { worker: { versionId: "unknown-worker" } }],
    ["a file that cannot be downloaded", "media", /Could not download new\.jpg: HTTP 500/, { bucket: { files: [NEW_PHOTO] }, events: [{ match: "new.jpg", status: 500 }] }],
    ["a file that arrives altered", "media", /new\.jpg: the content differs/, { bucket: { files: [{ ...NEW_PHOTO, etag: "0".repeat(32) }] } }],
    ["no way to list the bucket", "media", /Site Admin: the deployed Site Admin does not offer it yet\. Cloudflare API: HTTP 403/, { bucket: { listedBy: "nobody" } }],
    ["an empty bucket", "media", /it is empty/, { bucket: { files: [] } }],
    ["a list that ends early", "media", /it ended early/, { bucket: { listedBy: "cloudflare", losesCursor: true, pageSize: 1 } }],
  ];
  for (const [name, stage, message, situation] of cases) {
    test(`leaves the earlier one alone after ${name}`, async (t) => {
      const site = await setup(t);
      passed(await site.backUp());
      failed(await site.backUp({ ...situation, now: START + 7 * DAY }), message);
      assert.deepEqual(await site.names(), [backupName(START)]);
      assert.equal((await site.status()).failedStage, stage);
      passed(await site.drill());

      passed(await site.backUp({ now: START + 8 * DAY }));
      assert.equal((await site.status()).failedStage, null);
      assert.equal((await site.names()).length, 2);
    });
  }

  test("refuses to save an empty site", async (t) => {
    const site = await setup(t);
    site.db.exec("DELETE FROM content_files");
    failed(await site.backUp(), /no saved content/);
  });

  test("cleans up after a run that was killed", async (t) => {
    const site = await setup(t);
    const killed = await site.backUp({ events: [{ match: "photo.jpg", stop: "kill" }] });
    assert.notEqual(killed.status, 0);
    assert.deepEqual(await site.names(), [`.partial-${backupName(START)}`]);
    failed(await site.drill(), /holds no backup/);

    const next = await site.backUp({ now: START + DAY });
    passed(next);
    assert.match(next.output, /removed 1 unfinished backup/);
    assert.deepEqual(await site.names(), [backupName(START + DAY)]);
    passed(await site.drill());
  });

  test("refuses to run twice at the same time", async (t) => {
    const site = await setup(t);
    const slow = site.start({ events: [{ match: "photo.jpg", stop: "hang" }] });
    const ended = new Promise((resolve) => slow.once("exit", resolve));
    try {
      await until(async () => existsSync(site.root) && (await site.names()).length === 1);
      failed(await site.backUp({ now: START + DAY }), /Another backup is still running/);
      assert.deepEqual(await site.names(), [`.partial-${backupName(START)}`]);
    } finally {
      slow.kill("SIGKILL");
      await ended;
    }
    passed(await site.backUp({ now: START + DAY }));
  });
});

describe("a damaged backup", { concurrency: true }, () => {
  const cases = [
    ["manifest that was edited", (dir) => writeFile(path.join(dir, "manifest.json"), "{}\n"), /manifest\.json does not match its checksum/],
    ["missing manifest", (dir) => rm(path.join(dir, "manifest.json")), /its manifest is missing/],
    ["changed page", (dir) => writeFile(path.join(dir, "content/home.json"), "changed"), /content\/home\.json has changed/],
    ["changed database", (dir) => writeFile(path.join(dir, "database.sql"), "SELECT 1;"), /database\.sql has changed/],
    ["missing image", (dir) => rm(path.join(dir, "images/blog/1/chart.png")), /chart\.png is missing/],
    ["file nobody listed", (dir) => writeFile(path.join(dir, "images/extra.png"), "x"), /extra\.png is not in the manifest/],
  ];
  for (const [name, damage, message] of cases) {
    test(`with a ${name} fails the drill and is replaced, not deleted`, async (t) => {
      const site = await setup(t);
      passed(await site.backUp());
      passed(await site.backUp({ now: START + 7 * DAY }));
      const newest = backupName(START + 7 * DAY);
      await damage(path.join(site.root, newest));
      failed(await site.drill(), message);
      passed(await site.drill(`--backup=${backupName(START)}`));

      // The next daily check must not count the damaged one as this week's backup.
      passed(await site.backUp({ args: ["--if-due"], now: START + 8 * DAY }));
      assert.deepEqual(await site.names(), [backupName(START), newest, backupName(START + 8 * DAY)]);
      passed(await site.drill());
    });
  }
});

describe("the weekly schedule", () => {
  test("backs up once a week and retries a failed week the next day", async (t) => {
    const site = await setup(t);
    const daily = (day, situation) => site.backUp({ args: ["--if-due"], now: START + day * DAY, ...situation });
    passed(await daily(0));
    for (const day of [1, 6]) assert.match((await daily(day)).output, /no new backup needed/);
    failed(await daily(7, { bucket: { listedBy: "nobody" } }), /No complete list/);
    passed(await daily(8));
    assert.deepEqual(await site.names(), [backupName(START), backupName(START + 8 * DAY)]);
  });
});

describe("a clean-up that fails", () => {
  test("keeps the new backup and is tried again the next day", async (t) => {
    const site = await setup(t);
    const [oldest, ...newer] = await addOlderBackups(site);
    const daily = (day) => site.backUp({ args: ["--if-due"], now: START + day * DAY });

    await chmod(path.join(site.root, oldest, "content"), 0o500);
    failed(await daily(0), /EACCES/);
    assert.equal((await site.status()).failedStage, "clean-up");
    passed(await site.drill(`--backup=${backupName(START)}`));

    await chmod(path.join(site.root, oldest, "content"), 0o700);
    passed(await daily(1));
    assert.equal((await site.status()).failedStage, null);
    assert.deepEqual(await site.names(), [...newer, backupName(START)]);
  });
});

describe("the LaunchAgent", () => {
  test("runs with nothing but what its template passes on", async (t) => {
    const site = await setup(t);
    const envFile = path.join(site.folder, "release-agent.env");
    await writeFile(envFile, `SITE_BACKUP_DIR=${site.root}\n`);
    const plist = renderTemplate("com.jinnkunn.production-backup.plist.template", {
      CONTROL_ROOT: checkout,
      ENV_FILE: envFile,
      LOG_DIR: site.folder,
      NODE_BIN: process.execPath,
      REPO_ROOT: repo,
    });
    const [, list] = /<array>([\s\S]*?)<\/array>/.exec(plist);
    const [file, ...args] = Array.from(list.matchAll(/<string>(.*)<\/string>/g), ([, value]) => value);
    passed(await site.execute(file, args));
    assert.match((await site.execute(file, args)).output, /no new backup needed/);
    assert.deepEqual(await site.names(), [backupName(START)]);
  });
});

describe("the backup folder", () => {
  test("must be private, absolute and its own", async (t) => {
    const site = await setup(t);
    const refuse = async (dir, message) => failed(await site.backUp({ args: [`--dir=${dir}`] }), message);
    await refuse("backups", /must be an absolute path/);
    await refuse("~/backups", /must be an absolute path/);
    const repository = path.join(site.folder, "repository");
    await mkdir(path.join(repository, ".git"), { recursive: true });
    await refuse(path.join(repository, ".cache/backups"), /inside the git checkout/);
    const documents = path.join(site.folder, "documents");
    await mkdir(documents);
    await writeFile(path.join(documents, "letter.txt"), "Dear");
    await refuse(documents, /already holds other files/);
    assert.deepEqual(await readdir(documents), ["letter.txt"]);
  });
});
