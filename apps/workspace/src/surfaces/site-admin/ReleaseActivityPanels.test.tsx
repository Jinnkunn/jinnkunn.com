import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { SiteAdminReleaseJobState } from "../../modules/site-admin/tauri";
import { ReleaseJobPanel } from "./ReleaseActivityPanels";

const REFUSED = [
  "[publish-content] plan 0a1b2c3d4e5f staging → production: 0 new, 1 overwritten, 1 deleted, 8 unchanged",
  "  ! overwrite /example — production saved 2026-01-02T00:00:00.000Z, staging saved 2026-01-01T00:00:00.000Z",
  "  ! delete /only-on-live",
  "[publish-content] refused, nothing was changed: staging cannot be shown to be newer than production",
  "  - newer on production than on staging: 1",
  "  - only on production, would disappear: 1",
  "  - CONFIRM_CONTENT_OVERWRITE=1 is required",
  "  - CONFIRM_CONTENT_PLAN=0a1b2c3d4e5f is required",
].join("\n");
const REASON =
  "Refused, nothing was changed: staging cannot be shown to be newer than production " +
  "(newer on production than on staging: 1; only on production, would disappear: 1).";
const HINT = "Draft and Live keep separate content.";

function render(overrides: Partial<SiteAdminReleaseJobState>) {
  const job: SiteAdminReleaseJobState = {
    command: "npm run publish:content:prod:from-staging",
    cwd: "",
    duration_ms: 1_000,
    error: "Command exited with status 1.",
    exit_code: 1,
    finished_at_ms: 2_000,
    job_id: "job",
    phase: "failed",
    script: "publish:content:prod:from-staging",
    started_at_ms: 1_000,
    status: "failed",
    stderr_tail: "",
    stdout_tail: "",
    ...overrides,
  };
  return renderToStaticMarkup(
    <ReleaseJobPanel job={job} lines={[]} scriptLabel={(script) => script} />,
  );
}

describe("ReleaseJobPanel", () => {
  it("says why a job on this Mac was refused, not just its exit code", () => {
    const html = render({ stderr_tail: `${REFUSED}\nnpm error code 1` });
    expect(html).toContain(REASON);
    expect(html).toContain(HINT);
    expect(html).not.toContain("exited with status");
  });

  it("says why a job on the Mac mini runner was refused", () => {
    // The runner reports the reason as the job's error, with its output beside it.
    const html = render({ error: REASON, stderr_tail: REASON, stdout_tail: REFUSED });
    expect(html).toContain(REASON);
    expect(html).toContain(HINT);
  });

  it("shows any other failure as it is", () => {
    const html = render({ stderr_tail: "[publish-content] build failed" });
    expect(html).toContain("Command exited with status 1.");
    expect(html).not.toContain(HINT);
  });

  it("shows no reason for a job that worked", () => {
    const html = render({ error: "", exit_code: 0, phase: "done", status: "succeeded" });
    expect(html).not.toContain("release-panel__action-error");
    expect(html).not.toContain(HINT);
  });
});
