// The release activity and the desktop app show why a content command refused,
// not just that it exited with status 1. These cases read the reason from what
// the commands really print, so their wording and the reader cannot drift apart.

import assert from "node:assert/strict";
import test from "node:test";

import { publicationSnapshot } from "../../lib/shared/publication-snapshot.mjs";
import { releaseRefusal } from "../../lib/shared/release-refusal.mjs";
import {
  evaluatePublishedCopy,
  planPublishedCopy,
  publishedCopyLines,
} from "../../scripts/_lib/published-content-guard.mjs";
import { copyContentDb } from "../../scripts/content/copy-content-db.mjs";
import { jobError } from "../../scripts/release/release-agent.mjs";

function publishOutput({ dryRun }) {
  const plan = planPublishedCopy({
    production: publicationSnapshot({ "pages/a.mdx": "production", "pages/b.mdx": "production" }),
    saves: { production: [], staging: [] },
    staging: publicationSnapshot({ "pages/a.mdx": "staging" }),
  });
  return publishedCopyLines({ dryRun, guard: evaluatePublishedCopy({ plan }), plan });
}

const PUBLISH_REFUSAL =
  "Refused, nothing was changed: staging cannot be shown to be newer than production " +
  "(different, and save times do not show which is newer: 1; only on production, would disappear: 1).";

test("release refusal: publishing from staging says what speaks against it", () => {
  const output = ["[release-lock] acquired production lock", ...publishOutput({ dryRun: false })];

  assert.equal(releaseRefusal(output.join("\n")), PUBLISH_REFUSAL);
  assert.equal(releaseRefusal(output.join("\r\n")), PUBLISH_REFUSAL);
});

test("release refusal: copying drafts from staging says what speaks against it", async () => {
  const row = (body, updated_at) => ({
    rel_path: "now.json",
    body_hex: Buffer.from(body).toString("hex"),
    is_binary: 0,
    sha: body,
    size: body.length,
    updated_at,
    updated_by: null,
  });
  const printed = [];
  await copyContentDb({
    args: { dryRun: false, json: false, only: ["now.json"], sourceEnv: "staging", targetEnv: "production" },
    query: async ({ env }) => [env === "staging" ? row("staging", 1) : row("production", 2)],
    stderr: (text) => printed.push(text),
    stdout: (text) => printed.push(text),
  });

  assert.equal(
    releaseRefusal(printed.join("\n")),
    "Refused, nothing was changed: files marked ! hold production content this mirror would discard " +
      "(newer on production than on staging: 1).",
  );
});

test("release refusal: other output is not a refusal", () => {
  for (const output of ["", null, undefined, "npm error code 1", publishOutput({ dryRun: true }).join("\n")]) {
    assert.equal(releaseRefusal(output), "");
  }
});

test("release agent: a failed job reports the refusal, otherwise the exit status", () => {
  const tail = [...publishOutput({ dryRun: false }), "npm error code 1"];

  assert.equal(jobError({ code: 1, tail }), PUBLISH_REFUSAL);
  assert.equal(jobError({ code: 2, tail: ["boom"] }), "Command exited with status 2.");
  assert.equal(jobError({ code: 0, tail }), "");
  assert.match(jobError({ aborted: "canceled", code: 1, tail }), /already canceled/);
});
