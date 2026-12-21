// A publish prints its result as some 500 lines at the very end. With a request
// for each line the log took minutes to arrive, and the job counted as running
// until it had.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createClient } from "@libsql/client";

import {
  appendReleaseJobEvent,
  createReleaseJob,
  ensureReleaseJobTables,
  listReleaseJobEvents,
} from "../../lib/server/release-jobs-service.ts";
import { createEventLog } from "../../scripts/release/release-agent.mjs";

const AGENT = fileURLToPath(new URL("../../scripts/release/release-agent.mjs", import.meta.url));

const line = (message, phase = "build", stream = "stdout") => ({ phase, stream, message });

async function uploadsOf(lines, maxChars) {
  const uploads = [];
  const log = createEventLog(async (event) => void uploads.push(event), maxChars);
  for (const entry of lines) log.push(entry);
  await log.flush();
  return uploads;
}

test("release log: lines that arrive during an upload share the next one", async () => {
  const uploads = [];
  const log = createEventLog(async (event) => {
    uploads.push(event);
    if (uploads.length === 2) log.push(line("printed during the last upload"));
  });

  for (const message of ["one", "two", "", "four"]) log.push(line(message));
  assert.deepEqual(uploads, [line("one")], "the first line does not wait for others");
  await log.flush();
  assert.deepEqual(uploads.slice(1), [
    line("two\n\nfour"),
    line("printed during the last upload"),
  ]);

  log.push(line("after a pause"));
  await log.flush();
  assert.deepEqual(uploads.at(-1), line("after a pause"));
});

test("release log: an upload never mixes phases or streams", async () => {
  const uploads = await uploadsOf([
    line("first"),
    line("a"),
    line("b"),
    line("a warning", "build", "stderr"),
    line("c"),
    line("d", "export"),
    line("e", "export"),
  ]);
  assert.deepEqual(uploads, [
    line("first"),
    line("a\nb"),
    line("a warning", "build", "stderr"),
    line("c"),
    line("d\ne", "export"),
  ]);
});

test("release log: lines join only while they fit into one upload", async () => {
  const lines = ["first", "ab", "cd", "longer than the limit"].map((message) => line(message));
  const messages = async (maxChars) => (await uploadsOf(lines, maxChars)).map((event) => event.message);
  assert.deepEqual(await messages(5), ["first", "ab\ncd", "longer than the limit"]);
  assert.deepEqual(await messages(4), ["first", "ab", "cd", "longer than the limit"]);
});

test("release log: the control plane stores every upload uncut", async () => {
  const executor = createClient({ url: ":memory:" });
  await ensureReleaseJobTables(executor);
  const job = await createReleaseJob({ action: "status", actor: "test", executor });
  assert.equal(job.ok, true);
  const id = job.data.id;

  const lines = Array.from({ length: 2_000 }, (_, index) => `${index} `.padEnd(index % 90, "x"));
  const log = createEventLog((event) => appendReleaseJobEvent({ id, ...event, executor }));
  for (const message of lines) log.push(line(message));
  await log.flush();

  const stored = await listReleaseJobEvents({ id, executor });
  assert.equal(stored.ok, true);
  assert.equal(stored.data.events.map((event) => event.message).join("\n"), lines.join("\n"));
  assert.ok(stored.data.events.length < 20, `${stored.data.events.length} uploads`);
});

test("release agent: a long log goes up in a few requests, whole and before the result", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "release-agent-log-"));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  // Stands in for npm: prints a phase line, then a long result in one go.
  fs.writeFileSync(
    path.join(root, "npm"),
    `#!/bin/sh
echo "[publish-content] running Next build"
i=0
while [ $i -lt 600 ]; do echo "line $i $EXAMPLE_API_TOKEN"; i=$((i + 1)); done
`,
    { mode: 0o755 },
  );

  const stored = [];
  let uploads = 0;
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const route = request.url.split("/").at(-1);
    let status = 200;
    let data = {};
    if (route === "claim") data = { job: { id: "job-1", action: "publish-content-production" } };
    if (route === "agent") data = { job: { status: "running" } };
    if (route === "events") uploads += 1;
    if (route === "events" && uploads === 3) status = 503;
    else if (route === "events" || route === "complete") stored.push({ route, ...JSON.parse(raw) });
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify({ data }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());

  const agent = spawn(process.execPath, [AGENT, "--once", "--no-sync", `--repo=${root}`], {
    cwd: root,
    env: {
      EXAMPLE_API_TOKEN: "example-value-to-hide",
      PATH: `${root}${path.delimiter}${process.env.PATH}`,
      RELEASE_AGENT_BASE_URL: `http://127.0.0.1:${server.address().port}`,
      SITE_ADMIN_RELEASE_AGENT_TOKEN: "example-agent-token",
    },
    stdio: "ignore",
  });
  const [exitCode] = await once(agent, "exit");
  assert.equal(exitCode, 0);

  assert.ok(uploads < 30, `${uploads} uploads`);
  const result = stored.pop();
  assert.equal(result.route, "complete");
  assert.equal(result.status, "succeeded");
  assert.equal(stored.shift().phase, "starting");
  assert.ok(stored.every((event) => event.route === "events" && event.phase === "build"));
  assert.equal(
    stored.map((event) => event.message).join("\n"),
    [
      "[publish-content] running Next build",
      ...Array.from({ length: 600 }, (_, index) => `line ${index} [redacted]`),
    ].join("\n"),
  );
});
