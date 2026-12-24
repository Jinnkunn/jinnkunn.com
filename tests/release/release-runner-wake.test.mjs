import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import assert from "node:assert/strict";

import { createD1Executor } from "../../lib/server/d1-executor.ts";
import { createReleaseJob, getReleaseJob } from "../../lib/server/release-jobs-service.ts";
import {
  wakeReleaseRunnerAfterResponse,
  wakeReleaseRunnerForJob,
} from "../../lib/server/release-runner-wake.ts";
import {
  isWakeAuthorized,
  normalizeWakePayload,
  releasePhaseForOutput,
  syncRepo,
  wakeHealthPayload,
} from "../../scripts/release/release-agent.mjs";

test("release agent progress: maps content publish checkpoints to stable phases", () => {
  const action = "publish-content-production";
  assert.equal(
    releasePhaseForOutput(action, "[publish-content] dumping production D1 content"),
    "prepare-content",
  );
  assert.equal(
    releasePhaseForOutput(action, "[publish-content] running Next build with live build id abc"),
    "build",
  );
  assert.equal(
    releasePhaseForOutput(action, "[publish-content] exporting static shell assets"),
    "export",
  );
  assert.equal(
    releasePhaseForOutput(action, "[publish-content] uploading 12 changed overlay files"),
    "upload",
  );
  assert.equal(
    releasePhaseForOutput(action, "[publish-content] verifying production overlay on public routes"),
    "verify",
  );
  // Lines about packages can quote npm, which uses the same words.
  assert.equal(
    releasePhaseForOutput(action, "[publish-content] npm packages for code abc: npm error checking the registry"),
    "prepare-content",
  );
  assert.equal(releasePhaseForOutput(action, "ordinary build output"), "");
  assert.equal(
    releasePhaseForOutput("status", "[publish-content] running Next build"),
    "",
  );
});

const job = {
  action: "publish-content-staging",
  actor: "jinkun",
  agentId: "",
  claimedAt: null,
  createdAt: 1,
  error: "",
  finishedAt: null,
  id: "job-123",
  phase: "queued",
  request: {},
  result: {},
  script: "publish:content:staging",
  startedAt: null,
  status: "queued",
  target: "staging",
  updatedAt: 1,
};

test("release runner wake: skips when wake URL is not configured", async () => {
  const out = await wakeReleaseRunnerForJob(job, { env: {}, fetchImpl: async () => {
    throw new Error("should not fetch");
  } });
  assert.equal(out.configured, false);
  assert.equal(out.ok, false);
});

test("release runner wake: posts job id/action with bearer and Cloudflare Access headers", async () => {
  const calls = [];
  const out = await wakeReleaseRunnerForJob(job, {
    env: {
      RELEASE_RUNNER_CF_ACCESS_CLIENT_ID: "access-id",
      RELEASE_RUNNER_CF_ACCESS_CLIENT_SECRET: "access-secret",
      RELEASE_RUNNER_WAKE_TOKEN: "wake-token",
      RELEASE_RUNNER_WAKE_URL: "https://release-runner.example.com/",
    },
    fetchImpl: async (url, init) => {
      calls.push({ init, url });
      return Response.json({ ok: true }, { status: 202 });
    },
  });
  assert.equal(out.configured, true);
  assert.equal(out.ok, true);
  assert.equal(out.status, 202);
  assert.equal(calls[0].url, "https://release-runner.example.com/wake");
  assert.equal(calls[0].init.headers.Authorization, "Bearer wake-token");
  assert.equal(calls[0].init.headers["CF-Access-Client-Id"], "access-id");
  assert.equal(calls[0].init.headers["CF-Access-Client-Secret"], "access-secret");
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    action: "publish-content-staging",
    jobId: "job-123",
  });
});

test("release runner wake: the website answers first and notes the reply in the job's log", async (t) => {
  const db = new DatabaseSync(":memory:");
  const prepare = (sql, values = []) => ({
    all: async () => {
      const statement = db.prepare(sql);
      if (statement.columns().length > 0) return { results: statement.all(...values), success: true };
      return { meta: { changes: Number(statement.run(...values).changes) }, results: [], success: true };
    },
    bind: (...bound) => prepare(sql, bound),
  });
  const binding = { batch: (statements) => Promise.all(statements.map((item) => item.all())), prepare };
  const after = [];
  const context = Symbol.for("__cloudflare-context__");
  const names = ["RELEASE_RUNNER_WAKE_URL", "RELEASE_RUNNER_WAKE_TOKEN"];
  const before = names.map((name) => process.env[name]);
  globalThis[context] = { ctx: { waitUntil: (work) => after.push(work) }, env: { SITE_ADMIN_DB: binding } };
  t.after(() => {
    delete globalThis[context];
    names.forEach((name, index) => {
      if (before[index] === undefined) delete process.env[name];
      else process.env[name] = before[index];
    });
    db.close();
  });
  const executor = createD1Executor(binding);
  const log = async (id) => (await getReleaseJob({ executor, id })).data.events
    .map(({ message, phase, stream }) => ({ message, phase, stream }));
  const queued = await createReleaseJob({ action: "publish-content-production", actor: "owner", executor });
  const { id } = queued.data;

  // Without a wake address nothing is sent or noted.
  names.forEach((name) => delete process.env[name]);
  const requests = [];
  t.mock.method(globalThis, "fetch", (url) => new Promise((resolve) => requests.push({ resolve, url })));
  wakeReleaseRunnerAfterResponse(queued.data);
  await Promise.all(after);
  assert.equal(requests.length, 0);
  assert.deepEqual(await log(id), []);

  process.env.RELEASE_RUNNER_WAKE_URL = "https://release-runner.example.com";
  process.env.RELEASE_RUNNER_WAKE_TOKEN = "wake-token";
  // The call returns while the Mac mini has not replied yet.
  assert.equal(wakeReleaseRunnerAfterResponse(queued.data), undefined);
  assert.equal(after.length, 2);
  assert.equal(requests[0].url, "https://release-runner.example.com/wake");
  requests[0].resolve(Response.json({ ok: true }, { status: 202 }));
  await after[1];
  assert.deepEqual(await log(id), [
    { message: "The Mac mini was told to start.", phase: "wake", stream: "status" },
  ]);
  assert.equal((await getReleaseJob({ executor, id })).data.job.phase, "queued");

  wakeReleaseRunnerAfterResponse(queued.data);
  requests[1].resolve(Response.json({ error: "Another job is running." }, { status: 409 }));
  await after[2];
  assert.deepEqual((await log(id)).at(-1), {
    message: "The Mac mini could not be told to start: Another job is running.", phase: "wake", stream: "stderr",
  });
});

test("release agent wake: validates token and allowlisted payloads", () => {
  assert.equal(isWakeAuthorized("", "secret-token"), false);
  assert.equal(isWakeAuthorized("Bearer wrong", "secret-token"), false);
  assert.equal(isWakeAuthorized("Bearer secret-token", "secret-token"), true);
  assert.deepEqual(normalizeWakePayload({ action: "rm -rf", jobId: "job-123" }), {
    error: "Unsupported release action.",
    ok: false,
    status: 400,
  });
  assert.deepEqual(normalizeWakePayload({ action: "status", jobId: "job-123" }), {
    action: "status",
    jobId: "job-123",
    ok: true,
  });
});

test("release agent health: hides runner details without wake token", () => {
  const snapshot = {
    agentId: "mac-mini:123",
    busy: true,
    currentAction: "status",
    currentJobId: "job-123",
    ok: true,
  };
  assert.deepEqual(wakeHealthPayload(snapshot, "", "secret-token"), { ok: true });
  assert.deepEqual(wakeHealthPayload(snapshot, "Bearer wrong", "secret-token"), { ok: true });
  assert.deepEqual(wakeHealthPayload(snapshot, "Bearer secret-token", "secret-token"), snapshot);
});

test("release agent sync: executes canonical main from an isolated clone", () => {
  const calls = [];
  const fileCalls = [];
  const lines = [];
  const execution = syncRepo({
    fsImpl: {
      mkdirSync(file, options) {
        fileCalls.push(["mkdir", file, options]);
      },
      rmSync(file, options) {
        fileCalls.push(["rm", file, options]);
      },
    },
    jobId: "job-123",
    onLine: (_stream, line) => lines.push(line),
    repo: "/runner/repo",
    spawnSyncImpl: (command, args, options) => {
      calls.push({ args, command, cwd: options.cwd });
      const key = args.join(" ");
      const stdout =
        key === "rev-parse origin/main"
          ? "abc1234567890\n"
          : key === "remote get-url origin"
            ? "https://github.com/example/site.git\n"
            : "";
      return { status: 0, stderr: "", stdout };
    },
  });
  assert.deepEqual(
    calls.map((call) => call.args),
    [
      ["fetch", "--prune", "origin", "main"],
      ["rev-parse", "origin/main"],
      ["remote", "get-url", "origin"],
      [
        "clone",
        "--shared",
        "--no-checkout",
        "/runner/repo",
        "/runner/repo/.cache/release/agent-execution/job-123",
      ],
      ["switch", "-C", "main", "abc1234567890"],
      ["remote", "set-url", "origin", "https://github.com/example/site.git"],
    ],
  );
  assert.equal(calls.every((call) => call.command === "git"), true);
  assert.equal(calls.slice(0, 4).every((call) => call.cwd === "/runner/repo"), true);
  assert.equal(
    calls.slice(4).every(
      (call) => call.cwd === "/runner/repo/.cache/release/agent-execution/job-123",
    ),
    true,
  );
  assert.equal(
    lines.at(-1),
    "Release runner source: main abc123456789 (isolated)",
  );
  assert.equal(execution.repo, "/runner/repo/.cache/release/agent-execution/job-123");
  assert.equal(execution.sha, "abc1234567890");
  const prepared = fileCalls.length;
  execution.cleanup();
  assert.equal(fileCalls.length, prepared + 1);
  assert.deepEqual(fileCalls.at(-1), [
    "rm",
    "/runner/repo/.cache/release/agent-execution/job-123",
    { force: true, recursive: true },
  ]);
});

test("release agent sync: never inspects or rewrites the persistent worktree", () => {
  const calls = [];
  const execution = syncRepo({
    fsImpl: {
      mkdirSync: () => undefined,
      rmSync: () => undefined,
    },
    jobId: "dirty-safe",
    onLine: () => undefined,
    repo: "/runner/repo",
    spawnSyncImpl: (_command, args) => {
      calls.push(args);
      if (args.join(" ") === "rev-parse origin/main") {
        return { status: 0, stderr: "", stdout: "abc1234\n" };
      }
      if (args.join(" ") === "remote get-url origin") {
        return { status: 0, stderr: "", stdout: "https://example.com/site.git\n" };
      }
      return { status: 0, stderr: "", stdout: "" };
    },
  });
  assert.equal(calls.some((args) => args[0] === "status"), false);
  assert.equal(calls.some((args) => args[0] === "reset" || args[0] === "restore"), false);
  execution.cleanup();
});
