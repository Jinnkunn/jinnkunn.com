// How the state of the backups on the Mac mini gets to the people who should see
// it: the release agent sends a report, and `npm run release:status` reads it.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import { openRoot, recordAttempt } from "../../scripts/_lib/backup-store.mjs";
import { readBackupHealth } from "../../scripts/_lib/release-live-status.mjs";
import { d1DatabaseIdForEnv } from "../../scripts/_lib/wrangler-d1.mjs";

test("the release agent reports on the backups when it asks for work", async (t) => {
  const claims = [];
  const server = createServer(async (request, response) => {
    claims.push(JSON.parse(Buffer.concat(await request.toArray()).toString()));
    response.setHeader("content-type", "application/json").end('{"ok":true,"data":{"job":null}}');
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const folder = await realpath(await mkdtemp(path.join(tmpdir(), "agent-backup-")));
  t.after(async () => {
    server.close();
    await rm(folder, { force: true, recursive: true });
  });
  const askForWork = async (env) => {
    await promisify(execFile)(process.execPath, [path.resolve("scripts/release/release-agent.mjs"), "--once", `--repo=${folder}`], {
      cwd: folder,
      env: {
        HOME: folder,
        PATH: process.env.PATH,
        RELEASE_AGENT_BASE_URL: `http://127.0.0.1:${server.address().port}`,
        SITE_ADMIN_RELEASE_AGENT_TOKEN: "agent-token-for-tests",
        ...env,
      },
    });
    return claims.at(-1);
  };

  assert.equal((await askForWork({})).backup, undefined);

  const root = await openRoot(path.join(folder, "backups"));
  await recordAttempt(root, { at: new Date(Date.UTC(2026, 11, 21)), failedStage: "media" });
  assert.deepEqual((await askForWork({ SITE_BACKUP_DIR: root })).backup, {
    backups: 0,
    damaged: 0,
    failedStage: "media",
    lastAttemptAt: "2026-12-21T00:00:00.000Z",
    lastBackup: null,
  });
  assert.equal(claims.length, 2);
});

test("release:status reads the report from the shared release database", async (t) => {
  const root = path.resolve(".");
  for (const name of ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN"]) {
    const original = process.env[name];
    process.env[name] = "for-tests";
    t.after(() => (original === undefined ? delete process.env[name] : (process.env[name] = original)));
  }
  let answer;
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.ok(url.includes(d1DatabaseIdForEnv({ env: "staging", root })));
    return answer;
  });
  const failure = (message) => Response.json({ success: false, errors: [{ message }] }, { status: 400 });

  const lastBackup = { at: new Date().toISOString(), bytes: 1, files: 1, seconds: 1 };
  answer = Response.json({ success: true, result: [{ results: [{ report_json: JSON.stringify({ lastBackup }) }] }] });
  assert.equal((await readBackupHealth({ root })).state, "ok");
  answer = Response.json({ success: true, result: [{ results: [] }] });
  assert.equal((await readBackupHealth({ root })).state, "not-set-up");
  answer = failure("no such table: release_backup_report: SQLITE_ERROR");
  assert.equal((await readBackupHealth({ root })).state, "not-set-up");
  answer = failure("D1 is overloaded");
  const unknown = await readBackupHealth({ root });
  assert.equal(unknown.state, "unknown");
  assert.match(unknown.message, /D1 is overloaded/);
});
