import test from "node:test";
import assert from "node:assert/strict";

import { createClient } from "@libsql/client";

import {
  appendReleaseJobEvent,
  cancelReleaseJob,
  claimReleaseJob,
  completeReleaseJob,
  createReleaseJob,
  ensureReleaseJobTables,
  getReleaseJob,
  getReleaseRunnerStatus,
  heartbeatReleaseAgent,
  listReleaseJobActions,
  listReleaseJobs,
  markStaleReleaseJobs,
  RELEASE_WAKE_PHASE,
  releaseJobCommand,
  retryReleaseJob,
  touchRunningReleaseAgent,
} from "../../lib/server/release-jobs-service.ts";

async function makeExecutor() {
  const client = createClient({ url: ":memory:" });
  await ensureReleaseJobTables(client);
  return client;
}

test("release jobs: exposes only explicit release agent actions", () => {
  const actions = listReleaseJobActions().map((item) => item.action).sort();
  assert.deepEqual(actions, [
    "deploy-staging-code",
    "promote-production-code",
    "publish-content-production",
    "publish-content-production-from-staging",
    "publish-content-staging",
    "publish-now-production-from-staging",
    "runner-self-test",
    "smart-release",
    "status",
  ]);
  assert.deepEqual(releaseJobCommand("status").args, [
    "run",
    "release:status:json",
    "--",
    "--skip-routes",
  ]);
  assert.deepEqual(releaseJobCommand("runner-self-test").args, [
    "run",
    "verify:release-runner",
    "--",
    "--skip-job",
  ]);
  assert.equal(releaseJobCommand("publish-content-production").npmScript, "publish:content:prod");
});

test("release jobs: create, claim, append events, and complete", async () => {
  const executor = await makeExecutor();
  const created = await createReleaseJob({
    action: "publish-content-staging",
    actor: "jinkun",
    request: { source: "test" },
    executor,
  });
  assert.equal(created.ok, true);
  if (!created.ok) throw new Error(created.error);
  assert.equal(created.data.status, "queued");
  assert.equal(created.data.script, "publish:content:staging");
  assert.equal(created.data.target, "staging");

  const claimed = await claimReleaseJob({
    agentId: "mac-mini",
    capabilities: ["publish-content-staging"],
    executor,
  });
  assert.equal(claimed.ok, true);
  if (!claimed.ok) throw new Error(claimed.error);
  assert.equal(claimed.data.job?.id, created.data.id);
  assert.equal(claimed.data.job?.status, "running");
  assert.equal(claimed.data.command?.npmScript, "publish:content:staging");

  const event = await appendReleaseJobEvent({
    id: created.data.id,
    phase: "build",
    stream: "stdout",
    message: "hello",
    executor,
  });
  assert.equal(event.ok, true);
  if (!event.ok) throw new Error(event.error);
  assert.equal(event.data.seq, 2);

  const completed = await completeReleaseJob({
    id: created.data.id,
    status: "succeeded",
    result: { exitCode: 0 },
    executor,
  });
  assert.equal(completed.ok, true);
  if (!completed.ok) throw new Error(completed.error);
  assert.equal(completed.data.status, "succeeded");
  assert.equal(completed.data.result.exitCode, 0);

  const listed = await listReleaseJobs({ executor });
  assert.equal(listed.ok, true);
  if (!listed.ok) throw new Error(listed.error);
  assert.equal(listed.data.jobs.length, 1);
  assert.equal(listed.data.jobs[0].status, "succeeded");
});

test("release jobs: coalesces queued content publishes but preserves a follow-up after claim", async () => {
  const executor = await makeExecutor();
  const first = await createReleaseJob({
    action: "publish-content-production",
    actor: "first-editor",
    request: { source: "first-save" },
    executor,
  });
  const second = await createReleaseJob({
    action: "publish-content-production",
    actor: "second-editor",
    request: { source: "second-save" },
    executor,
  });
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  if (!first.ok || !second.ok) throw new Error("expected queued jobs");
  assert.equal(second.data.id, first.data.id);
  assert.equal(second.data.actor, "second-editor");
  assert.equal(second.data.request.source, "second-save");

  const claimed = await claimReleaseJob({
    agentId: "mac-mini",
    capabilities: ["publish-content-production"],
    executor,
  });
  assert.equal(claimed.ok, true);
  if (!claimed.ok) throw new Error(claimed.error);
  assert.equal(claimed.data.job?.id, first.data.id);

  const followUp = await createReleaseJob({
    action: "publish-content-production",
    actor: "third-editor",
    request: { source: "save-during-publish" },
    executor,
  });
  assert.equal(followUp.ok, true);
  if (!followUp.ok) throw new Error(followUp.error);
  assert.notEqual(followUp.data.id, first.data.id);

  const listed = await listReleaseJobs({ executor });
  assert.equal(listed.ok, true);
  if (!listed.ok) throw new Error(listed.error);
  assert.equal(listed.data.jobs.length, 2);
  assert.deepEqual(
    listed.data.jobs.map((job) => job.status).sort(),
    ["queued", "running"],
  );
});

test("release jobs: reviewed snapshots cannot be replaced by coalescing another publish", async () => {
  const executor = await makeExecutor();
  const ids = [];
  for (const request of [{ reviewSnapshotSha: "a".repeat(64) }, { reviewSnapshotSha: "b".repeat(64) }, { source: "legacy" }]) {
    const created = await createReleaseJob({ action: "publish-content-production", actor: "editor", request, executor });
    assert.equal(created.ok, true);
    ids.push(created.data.id);
  }
  assert.equal(new Set(ids).size, 3);
  const listed = await listReleaseJobs({ executor });
  assert.equal(listed.ok, true);
  assert.equal(listed.data.jobs.find((job) => job.id === ids[0]).request.reviewSnapshotSha, "a".repeat(64));
  assert.equal(listed.data.jobs.find((job) => job.id === ids[1]).request.reviewSnapshotSha, "b".repeat(64));
  executor.close();
});

test("release jobs: unsupported actions are rejected and capabilities filter claims", async () => {
  const executor = await makeExecutor();
  const rejected = await createReleaseJob({
    action: "release:prod",
    actor: "jinkun",
    executor,
  });
  assert.equal(rejected.ok, false);
  if (rejected.ok) throw new Error("expected rejection");
  assert.equal(rejected.code, "BAD_REQUEST");

  const created = await createReleaseJob({
    action: "deploy-staging-code",
    actor: "jinkun",
    executor,
  });
  assert.equal(created.ok, true);
  if (!created.ok) throw new Error(created.error);

  const skipped = await claimReleaseJob({
    agentId: "mac-mini",
    capabilities: ["status"],
    executor,
  });
  assert.equal(skipped.ok, true);
  if (!skipped.ok) throw new Error(skipped.error);
  assert.equal(skipped.data.job, null);
});

test("release jobs: preferred claim targets one queued job and still checks capabilities", async () => {
  const executor = await makeExecutor();
  const statusJob = await createReleaseJob({
    action: "status",
    actor: "jinkun",
    executor,
  });
  const deployJob = await createReleaseJob({
    action: "deploy-staging-code",
    actor: "jinkun",
    executor,
  });
  assert.equal(statusJob.ok, true);
  assert.equal(deployJob.ok, true);
  if (!statusJob.ok || !deployJob.ok) throw new Error("setup failed");

  const notCapable = await claimReleaseJob({
    agentId: "mac-mini",
    capabilities: ["status"],
    preferredJobId: deployJob.data.id,
    executor,
  });
  assert.equal(notCapable.ok, true);
  if (!notCapable.ok) throw new Error(notCapable.error);
  assert.equal(notCapable.data.job, null);

  const preferred = await claimReleaseJob({
    agentId: "mac-mini",
    capabilities: ["deploy-staging-code"],
    preferredJobId: deployJob.data.id,
    executor,
  });
  assert.equal(preferred.ok, true);
  if (!preferred.ok) throw new Error(preferred.error);
  assert.equal(preferred.data.job?.id, deployJob.data.id);
  assert.equal(preferred.data.job?.action, "deploy-staging-code");

  // The agent now owns a running job, so the queue stays put until it reports
  // back — one runner, one job (see the busy-agent test below).
  const whileBusy = await claimReleaseJob({
    agentId: "mac-mini",
    capabilities: ["status", "deploy-staging-code"],
    executor,
  });
  assert.equal(whileBusy.ok, true);
  if (!whileBusy.ok) throw new Error(whileBusy.error);
  assert.equal(whileBusy.data.job, null);

  await completeReleaseJob({
    agentId: "mac-mini",
    id: deployJob.data.id,
    status: "succeeded",
    executor,
  });
  const fallback = await claimReleaseJob({
    agentId: "mac-mini",
    capabilities: ["status", "deploy-staging-code"],
    executor,
  });
  assert.equal(fallback.ok, true);
  if (!fallback.ok) throw new Error(fallback.error);
  assert.equal(fallback.data.job?.id, statusJob.data.id);
});

test("release jobs: tracks runner heartbeat and queue summary", async () => {
  const executor = await makeExecutor();
  const heartbeat = await heartbeatReleaseAgent({
    agentId: "mac-mini",
    capabilities: ["publish-content-staging", "deploy-staging-code"],
    status: "idle",
    executor,
  });
  assert.equal(heartbeat.ok, true);
  if (!heartbeat.ok) throw new Error(heartbeat.error);
  assert.equal(heartbeat.data.agentId, "mac-mini");
  assert.equal(heartbeat.data.status, "idle");
  assert.deepEqual(heartbeat.data.capabilities, [
    "publish-content-staging",
    "deploy-staging-code",
  ]);

  const created = await createReleaseJob({
    action: "publish-content-staging",
    actor: "jinkun",
    executor,
  });
  assert.equal(created.ok, true);
  if (!created.ok) throw new Error(created.error);

  const queuedSummary = await getReleaseRunnerStatus({ executor });
  assert.equal(queuedSummary.ok, true);
  if (!queuedSummary.ok) throw new Error(queuedSummary.error);
  assert.equal(queuedSummary.data.queuedCount, 1);
  assert.equal(queuedSummary.data.runningCount, 0);
  assert.equal(queuedSummary.data.agents[0].status, "idle");

  const claimed = await claimReleaseJob({
    agentId: "mac-mini",
    capabilities: ["publish-content-staging"],
    executor,
  });
  assert.equal(claimed.ok, true);
  if (!claimed.ok) throw new Error(claimed.error);
  assert.equal(claimed.data.job?.id, created.data.id);

  await executor.execute({
    sql: "UPDATE release_agents SET last_seen_at = 1 WHERE agent_id = ?",
    args: ["mac-mini"],
  });
  const touched = await touchRunningReleaseAgent({
    agentId: "mac-mini",
    currentJobId: created.data.id,
    executor,
  });
  assert.equal(touched.ok, true);
  if (!touched.ok) throw new Error(touched.error);
  assert.equal(touched.data.updated, true);

  const runningSummary = await getReleaseRunnerStatus({ executor });
  assert.equal(runningSummary.ok, true);
  if (!runningSummary.ok) throw new Error(runningSummary.error);
  assert.equal(runningSummary.data.queuedCount, 0);
  assert.equal(runningSummary.data.runningCount, 1);
  assert.equal(runningSummary.data.agents[0].status, "running");
  assert.equal(runningSummary.data.agents[0].currentJobId, created.data.id);
  assert.ok(runningSummary.data.agents[0].lastSeenAt > 1);
  assert.deepEqual(runningSummary.data.agents[0].capabilities, ["publish-content-staging"]);

  const completed = await completeReleaseJob({
    agentId: "mac-mini",
    id: created.data.id,
    status: "succeeded",
    executor,
  });
  assert.equal(completed.ok, true);
  if (!completed.ok) throw new Error(completed.error);

  const completedSummary = await getReleaseRunnerStatus({ executor });
  assert.equal(completedSummary.ok, true);
  if (!completedSummary.ok) throw new Error(completedSummary.error);
  assert.equal(completedSummary.data.runningCount, 0);
  assert.equal(completedSummary.data.agents[0].status, "idle");
  assert.equal(completedSummary.data.agents[0].currentJobId, "");
});

test("release jobs: cancel prevents late completion from overwriting status", async () => {
  const executor = await makeExecutor();
  const created = await createReleaseJob({
    action: "deploy-staging-code",
    actor: "jinkun",
    executor,
  });
  assert.equal(created.ok, true);
  if (!created.ok) throw new Error(created.error);
  const claimed = await claimReleaseJob({
    agentId: "mac-mini",
    capabilities: ["deploy-staging-code"],
    executor,
  });
  assert.equal(claimed.ok, true);
  if (!claimed.ok) throw new Error(claimed.error);

  const canceled = await cancelReleaseJob({
    id: created.data.id,
    actor: "jinkun",
    executor,
  });
  assert.equal(canceled.ok, true);
  if (!canceled.ok) throw new Error(canceled.error);
  assert.equal(canceled.data.job.status, "canceled");

  const lateComplete = await completeReleaseJob({
    agentId: "mac-mini",
    id: created.data.id,
    status: "succeeded",
    result: { exitCode: 0 },
    executor,
  });
  assert.equal(lateComplete.ok, true);
  if (!lateComplete.ok) throw new Error(lateComplete.error);
  assert.equal(lateComplete.data.status, "canceled");
  assert.equal(lateComplete.data.result.exitCode, undefined);
});

test("release jobs: retry clones failed or canceled jobs only", async () => {
  const executor = await makeExecutor();
  const created = await createReleaseJob({
    action: "publish-content-staging",
    actor: "jinkun",
    request: { source: "test" },
    executor,
  });
  assert.equal(created.ok, true);
  if (!created.ok) throw new Error(created.error);
  const runningRetry = await retryReleaseJob({
    id: created.data.id,
    actor: "jinkun",
    executor,
  });
  assert.equal(runningRetry.ok, false);

  const canceled = await cancelReleaseJob({
    id: created.data.id,
    actor: "jinkun",
    executor,
  });
  assert.equal(canceled.ok, true);
  if (!canceled.ok) throw new Error(canceled.error);

  const retry = await retryReleaseJob({
    id: created.data.id,
    actor: "jinkun",
    executor,
  });
  assert.equal(retry.ok, true);
  if (!retry.ok) throw new Error(retry.error);
  assert.notEqual(retry.data.id, created.data.id);
  assert.equal(retry.data.status, "queued");
  assert.equal(retry.data.action, "publish-content-staging");
  assert.equal(retry.data.request.retryOf, created.data.id);
  assert.equal(retry.data.request.source, "test");
});

test("release jobs: stale running jobs fail and free runner state", async () => {
  const executor = await makeExecutor();
  const created = await createReleaseJob({
    action: "publish-content-staging",
    actor: "jinkun",
    executor,
  });
  assert.equal(created.ok, true);
  if (!created.ok) throw new Error(created.error);
  const claimed = await claimReleaseJob({
    agentId: "mac-mini",
    capabilities: ["publish-content-staging"],
    executor,
  });
  assert.equal(claimed.ok, true);
  if (!claimed.ok) throw new Error(claimed.error);
  const now = Date.now();
  await executor.execute({
    sql: "UPDATE release_jobs SET updated_at = ? WHERE id = ?",
    args: [now - 120_000, created.data.id],
  });

  const stale = await markStaleReleaseJobs({
    executor,
    now,
    staleAfterMs: 60_000,
  });
  assert.equal(stale.ok, true);
  if (!stale.ok) throw new Error(stale.error);
  assert.equal(stale.data.staleCount, 1);

  const listed = await listReleaseJobs({ executor });
  assert.equal(listed.ok, true);
  if (!listed.ok) throw new Error(listed.error);
  assert.equal(listed.data.jobs[0].status, "failed");
  assert.equal(listed.data.jobs[0].phase, "stale");

  const summary = await getReleaseRunnerStatus({ executor });
  assert.equal(summary.ok, true);
  if (!summary.ok) throw new Error(summary.error);
  assert.equal(summary.data.runningCount, 0);
  assert.equal(summary.data.agents[0].status, "idle");
  assert.equal(summary.data.agents[0].currentJobId, "");
});

// P0-7: an agent that still owns a live job must not be handed a second one.
// Without this, a runner restart (or a duplicated wake) put two releases on
// the same repo and the same production Worker at once.
test("release jobs: claim refuses an agent that already owns a live job", async () => {
  const executor = await makeExecutor();
  const first = await createReleaseJob({
    action: "deploy-staging-code",
    actor: "jinkun",
    executor,
  });
  assert.equal(first.ok, true);
  if (!first.ok) throw new Error(first.error);
  const second = await createReleaseJob({
    action: "promote-production-code",
    actor: "jinkun",
    executor,
  });
  assert.equal(second.ok, true);
  if (!second.ok) throw new Error(second.error);

  const claimed = await claimReleaseJob({ agentId: "mac-mini", executor });
  assert.equal(claimed.ok, true);
  if (!claimed.ok) throw new Error(claimed.error);
  assert.equal(claimed.data.job?.id, first.data.id);

  const secondClaim = await claimReleaseJob({ agentId: "mac-mini", executor });
  assert.equal(secondClaim.ok, true);
  if (!secondClaim.ok) throw new Error(secondClaim.error);
  assert.equal(secondClaim.data.job, null);
  assert.equal(secondClaim.data.busyJobId, first.data.id);
  // The busy agent must also not be able to grab a job by name.
  const preferred = await claimReleaseJob({
    agentId: "mac-mini",
    executor,
    preferredJobId: second.data.id,
  });
  assert.equal(preferred.ok, true);
  if (!preferred.ok) throw new Error(preferred.error);
  assert.equal(preferred.data.job, null);

  // A second runner is still free to take the queued job.
  const other = await claimReleaseJob({ agentId: "spare-runner", executor });
  assert.equal(other.ok, true);
  if (!other.ok) throw new Error(other.error);
  assert.equal(other.data.job?.id, second.data.id);
});

test("release jobs: finishing a job releases the agent for the next claim", async () => {
  const executor = await makeExecutor();
  const first = await createReleaseJob({
    action: "deploy-staging-code",
    actor: "jinkun",
    executor,
  });
  assert.equal(first.ok, true);
  if (!first.ok) throw new Error(first.error);
  const claimed = await claimReleaseJob({ agentId: "mac-mini", executor });
  assert.equal(claimed.ok, true);
  if (!claimed.ok) throw new Error(claimed.error);

  await completeReleaseJob({
    agentId: "mac-mini",
    id: first.data.id,
    status: "succeeded",
    executor,
  });
  const second = await createReleaseJob({
    action: "promote-production-code",
    actor: "jinkun",
    executor,
  });
  assert.equal(second.ok, true);
  if (!second.ok) throw new Error(second.error);
  const next = await claimReleaseJob({ agentId: "mac-mini", executor });
  assert.equal(next.ok, true);
  if (!next.ok) throw new Error(next.error);
  assert.equal(next.data.job?.id, second.data.id);
});

// A crashed runner leaves current_job_id pointing at a job nobody is running.
// The stale sweep is what unblocks the agent — the busy guard must respect it.
test("release jobs: the stale sweep unblocks an agent stuck on a dead job", async () => {
  const executor = await makeExecutor();
  const first = await createReleaseJob({
    action: "deploy-staging-code",
    actor: "jinkun",
    executor,
  });
  assert.equal(first.ok, true);
  if (!first.ok) throw new Error(first.error);
  await claimReleaseJob({ agentId: "mac-mini", executor });
  await executor.execute({
    sql: "UPDATE release_jobs SET updated_at = ? WHERE id = ?",
    args: [Date.now() - 120 * 60_000, first.data.id],
  });

  const second = await createReleaseJob({
    action: "promote-production-code",
    actor: "jinkun",
    executor,
  });
  assert.equal(second.ok, true);
  if (!second.ok) throw new Error(second.error);
  const next = await claimReleaseJob({ agentId: "mac-mini", executor });
  assert.equal(next.ok, true);
  if (!next.ok) throw new Error(next.error);
  assert.equal(next.data.job?.id, second.data.id);
});

// Each database call takes about 20 ms on the live site, one after another.
// "Publish" once made more than a hundred of them before it answered.
test("release jobs: a prepared database is not prepared again", async () => {
  const client = await makeExecutor();
  const statements = [];
  const counted = {
    execute: (statement) => {
      statements.push(statement.sql.trim().split(/\s+/).slice(0, 3).join(" "));
      return client.execute(statement);
    },
    batch: (list) => {
      statements.push(`batch of ${list.length}`);
      return client.batch(list.map(({ sql, args }) => ({ sql, args: args ?? [] })));
    },
  };
  const created = await createReleaseJob({ action: "status", actor: "jinkun", executor: counted });
  assert.equal(created.ok, true);
  assert.equal(created.data.status, "queued");
  assert.deepEqual(statements, ["batch of 7", "INSERT INTO release_jobs"]);

  statements.length = 0;
  await listReleaseJobs({ executor: counted });
  assert.ok(statements.every((sql) => !/^(batch|CREATE)/.test(sql)), statements.join("; "));
  assert.equal(statements.length, 2);
});

test("release jobs: the line about waking the runner leaves the step of the job alone", async () => {
  const executor = await makeExecutor();
  const created = await createReleaseJob({ action: "publish-content-production", actor: "jinkun", executor });
  await claimReleaseJob({ agentId: "mac-mini", executor });
  await appendReleaseJobEvent({ id: created.data.id, phase: "build", stream: "stdout", message: "Building", executor });
  // The answer of the Mac mini can come in after its first lines.
  const late = await appendReleaseJobEvent({
    id: created.data.id,
    phase: RELEASE_WAKE_PHASE,
    stream: "status",
    message: "The Mac mini was told to start.",
    executor,
  });
  assert.equal(late.ok, true);
  const job = await getReleaseJob({ id: created.data.id, executor });
  assert.equal(job.data.job.phase, "build");
  assert.equal(job.data.events.at(-1).message, "The Mac mini was told to start.");
});

test("release jobs: lines from two writers keep their own numbers", async () => {
  const executor = await makeExecutor();
  const created = await createReleaseJob({ action: "status", actor: "jinkun", executor });
  const lines = await Promise.all(
    Array.from({ length: 12 }, (_, index) => appendReleaseJobEvent({
      id: created.data.id,
      phase: index % 2 ? RELEASE_WAKE_PHASE : "build",
      stream: "stdout",
      message: `line ${index}`,
      executor,
    })),
  );
  assert.ok(lines.every((line) => line.ok));
  const { data } = await getReleaseJob({ id: created.data.id, executor });
  assert.equal(new Set(data.events.map((event) => event.seq)).size, data.events.length);
  assert.equal(data.events.filter((event) => event.message.startsWith("line ")).length, 12);
});
