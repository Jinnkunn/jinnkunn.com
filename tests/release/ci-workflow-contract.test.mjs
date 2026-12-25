// Pins the CI workflow's trigger/step contract.
//
// Incident (audit P1-22): ci.yml declared only `workflow_dispatch`, so nothing
// ran on push or PR — 600+ tests, lint, a11y, snapshots and perf were all off.
// Worse, half the steps were gated on `github.event_name == 'push'`, which can
// never be true under workflow_dispatch, so the manual runs that *did* happen
// went green while silently skipping the UI matrix.

import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

const ROOT = process.cwd();

test("ci: isolated admin regressions run serially without mutating a remote environment", () => {
  const yaml = read(".github/workflows/ci.yml");
  const steps = readStepBlocks(yaml);
  const adminGate = "github.event_name != 'pull_request' || steps.changes.outputs.admin_quality == 'true'";
  for (const [name, command] of [["Admin Browser Regression", "npm run smoke:site-admin:collections"], ["Admin Draft Regression", "npm run smoke:site-admin:drafts"], ["Admin Followup Regression", "npm run smoke:site-admin:followup"], ["Admin Mobile WebKit Regression", "npm run smoke:site-admin:mobile"], ["Public Acceptance", "node scripts/qa/public-acceptance-workflow.mjs"]]) {
    const step = steps.get(name).lines.join("\n");
    assert.ok(step.includes(command));
    assert.doesNotMatch(step, /--execute|--publisher|--env=production|secrets\./);
    assert.equal(stepGate(yaml, name), adminGate);
    assert.match(step, /timeout-minutes: \d+/);
  }
  const { build } = parse(yaml).jobs;
  const playwright = JSON.parse(read("package-lock.json")).packages["node_modules/playwright-core"].version;
  const image = /^mcr\.microsoft\.com\/playwright:v([\d.]+)-noble@sha256:[a-f0-9]{64}$/.exec(build.container?.image);
  assert.equal(image?.[1], playwright, "CI browser image and locked Playwright must match");
  assert.equal(build.defaults?.run?.shell, "bash");
  assert.deepEqual(build.steps.slice(0, 2).map(({ name, run }) => [name, run]), [
    ["Checkout", undefined],
    ["Trust This Checkout in the Container", 'git config --global --add safe.directory "$GITHUB_WORKSPACE"'],
  ]);
  const verification = steps.get("Verify Preinstalled Browsers").lines.join("\n");
  assert.match(verification, /\[chromium, webkit\].+browser\.executablePath\(\)/);
  assert.doesNotMatch(JSON.stringify(build.steps), /playwright-core install|apt-get/);
  assert.match(yaml, /PLAYWRIGHT_CHANNEL: chromium/);
  assert.equal(stepGate(yaml, "Verify Preinstalled Browsers"), `${adminGate} || steps.changes.outputs.ui_quality == 'true'`);
});

// The four steps the dead `event_name == 'push'` gate silently disabled.
const UI_QUALITY_STEPS = [
  "UI Smoke (Quick)",
  "Accessibility (Axe)",
  "UI Snapshots (Light/Dark Matrix)",
  "Performance Budget",
];

function read(relative) {
  return readFileSync(path.join(ROOT, relative), "utf8");
}

// Splits a workflow into `- name: X` blocks so a gate can be attributed to the
// step it guards. Asserting "the file contains a correct gate somewhere" would
// still pass with three of the four UI steps re-broken.
function readStepBlocks(yaml) {
  const lines = yaml.split(/\r?\n/);
  const blocks = new Map();
  let current = null;
  for (const line of lines) {
    const header = /^(\s*)-\s+name:\s*(.+)$/.exec(line);
    if (header) {
      current = { indent: header[1].length, name: header[2].trim(), lines: [] };
      blocks.set(current.name, current);
      continue;
    }
    if (!current) continue;
    if (line.trim() && line.length - line.trimStart().length <= current.indent) {
      current = null;
      continue;
    }
    current.lines.push(line);
  }
  return blocks;
}

function stepGate(yaml, name) {
  const block = readStepBlocks(yaml).get(name);
  assert.ok(block, `step "${name}" disappeared from the workflow`);
  const match = /^\s*if:\s*(.+)$/m.exec(block.lines.join("\n"));
  return match ? match[1].trim() : "";
}

test("ci: push and pull_request actually trigger the workflow", () => {
  const yaml = read(".github/workflows/ci.yml");
  assert.match(yaml, /^\s{2}push:\s*$/m, "push trigger missing — CI would be manual-only again");
  assert.match(yaml, /^\s{2}pull_request:\s*$/m, "pull_request trigger missing");
  assert.match(yaml, /^\s{2}workflow_dispatch:\s*$/m, "manual runs must stay available");
});

test("ci: no step is gated on an event that cannot fire it", () => {
  const yaml = read(".github/workflows/ci.yml");
  // `event_name == 'push'` as a *positive* gate is the shape that made UI
  // smoke/axe/snapshots/perf dead under workflow_dispatch. The write-smoke
  // step is the deliberate exception: it is push+main only by design.
  const gates = [...yaml.matchAll(/^\s*if:\s*(.+)$/gm)].map((match) => match[1].trim());
  const deadGates = gates.filter(
    (gate) =>
      /github\.event_name\s*==\s*'push'/.test(gate) &&
      !/github\.ref\s*==\s*'refs\/heads\/main'/.test(gate),
  );
  assert.deepEqual(
    deadGates,
    [],
    "UI/a11y/perf steps must not be gated on `event_name == 'push'` alone",
  );
  for (const step of UI_QUALITY_STEPS) {
    assert.equal(
      stepGate(yaml, step),
      "github.event_name != 'pull_request' || steps.changes.outputs.ui_quality == 'true'",
      `${step} must run everywhere except PRs with no UI-impacting diff`,
    );
  }
});

test("ci: the paths-filter step the UI gates read is the only PR-only step besides staging smoke", () => {
  const yaml = read(".github/workflows/ci.yml");
  // `steps.changes.outputs.*` is empty whenever the filter step is skipped, so
  // the UI gates are only sound while the filter itself is PR-scoped and the
  // gates fall open on every other event.
  assert.equal(stepGate(yaml, "Detect UI-Impacting Changes (PR)"), "github.event_name == 'pull_request'");
  assert.equal(
    stepGate(yaml, "Skip UI/A11y/Perf (No UI-Impacting Changes)"),
    "github.event_name == 'pull_request' && steps.changes.outputs.ui_quality != 'true'",
  );
  assert.match(
    yaml,
    /id:\s*changes/,
    "the UI gates reference steps.changes; the filter step must keep that id",
  );
});

test("ci: lint runs and no job deploys on push", () => {
  const yaml = read(".github/workflows/ci.yml");
  assert.match(yaml, /run:\s*npm run lint\b/, "`npm run lint` is not part of CI");
  // Push-triggered deploys are staging-only and production promotion is
  // manual (AGENTS.md). CI verifies; it must never ship.
  assert.doesNotMatch(yaml, /npm run (release|deploy)[:\s]/, "CI must not run a release/deploy script");
  assert.doesNotMatch(yaml, /wrangler (deploy|versions)/, "CI must not invoke wrangler deploys");
});

test("ci: the dead-code check runs on every event, in a job without secrets", () => {
  const { jobs } = parse(read(".github/workflows/ci.yml"));
  const job = jobs["dead-code"];
  const step = job?.steps.find(({ run }) => run === "npm run check:dead-code");
  assert.ok(step, "`npm run check:dead-code` is not part of CI");
  assert.equal(job.if, undefined);
  assert.equal(step.if, undefined);
  // knip is fetched by npx and its dependencies are not in package-lock.json.
  // Keep its version exact, and keep it out of the job that has the secrets:
  // a step there could change what the later steps of that job run.
  assert.match(JSON.parse(read("package.json")).scripts["check:dead-code"], /^npx --yes knip@\d+\.\d+\.\d+ /);
  assert.doesNotMatch(JSON.stringify(job), /secrets\./);
  assert.equal(job.env, undefined);
  assert.deepEqual(job.permissions, { contents: "read" });
  assert.equal(job.steps[0].with?.["persist-credentials"], false);
  assert.doesNotMatch(JSON.stringify(jobs.build), /check:dead-code|knip/);
});

// The same hole as ci.yml: prod-smoke.yml was manual-only and had never run, so
// dead links on the live site went unnoticed.
test("production quality: runs every week, and one failed check does not hide the other", () => {
  const { on, jobs } = parse(read(".github/workflows/prod-smoke.yml"));
  assert.match(on.schedule?.[0]?.cron ?? "", /^\d+ \d+ \* \* [0-6]$/, "weekly schedule missing");
  const steps = jobs["prod-quality"].steps.filter(({ run }) => /smoke:prod|check:quality:prod/.test(run));
  assert.deepEqual(steps.map(({ run }) => run), ["npm run smoke:prod", "npm run check:quality:prod"]);
  assert.equal(steps[1].if, "${{ !cancelled() }}");
});

test("release gate: an earlier pass only counts when it covers every check of today", () => {
  const script = read("scripts/release/release-cloudflare.mjs");
  // A green CHECKS marker written before a check was added must not let a
  // release skip that check.
  assert.match(script, /CHECKS\.every\(\(\[name\]\) => \(marker\.checks \|\| \[\]\)\.includes\(name\)\)/);
});
