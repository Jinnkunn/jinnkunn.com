# Release workflow status (last audit: 2026-12-24)

Routine releases do not use GitHub Actions. Content and code are released
separately, and [Production Promotion](./production-promotion.md) describes both:

- **Content** is reviewed and published in the web Site Admin of the environment
  where it was saved. That queues a job for the Mac mini runner, which updates
  the published content without deploying a Worker. See
  [Remote Release Runner](./release-runner.md).
- **Code** is released with the CLI from a clean `main` checkout:
  `npm run release:staging`, then `npm run release:prod:from-staging`.

Full releases build from an immutable archive of the selected Git SHA, with the
last published content of the target environment. They prepare that content for
the new Worker version, activate the pair, and verify the actual deployment
before accepting it. GitHub Actions remain wired only for manual
fallback. This file records the current status of every release-adjacent
workflow so we can spot stragglers without grepping through `.github/workflows/`.

## Standby (kept as fallback, no recent active use)

| Workflow | Trigger | Last fired | Status |
|---|---|---|---|
| `release-from-dispatch.yml` | `repository_dispatch` (release-staging / release-production) + `workflow_dispatch` | manual fallback | The app no longer auto-dispatches this from `/api/site-admin/deploy`; use it only when the local Cloudflare release cannot run. |
| `snapshot-staging-d1.yml` | `workflow_dispatch` only (cron disabled) | manual | Disaster-recovery dump from staging D1 → `content/*` PR. Normal releases no longer commit content to git; only the `:sync-git` commands do. This stays as the explicit "rebuild git from D1" button. |

## Removed

- `deploy-on-content.yml` (2026-05-02) — push-triggered overlay rebuild. Removed along with the github-overlay storage backend; the `site-admin-staging` content branch is no longer a meaningful source.
- `workspace-release.yml` and `release-cleanup.yml` (2026-12-24) — built the desktop app's signed `.dmg` and pruned its old GitHub releases. Removed with the desktop app. The releases and `v*.*.*` tags that exist on GitHub were left as they are.
- `post-deploy-visual-check.yml` (2026-12-24) — compared staging with production after each fallback release. Its four runs, all in May 2026, failed. A staging release runs the same comparison (`check:staging-visual`) before it is accepted, on the fallback workflow too.
- `ui-smoke.yml`, `ui-compare.yml` and `search-snapshots.yml` (2026-12-24) — manual wrappers around `npm run smoke:ui`, `npm run snapshot:compare` and `npm run snapshot:search`, with no recorded run. The commands stay, and `ci.yml` runs the quick UI smoke.

## Quality gates (orthogonal to releases)

`ci.yml`, `prod-smoke.yml` and `public-calendar-health.yml`. These run on PRs /
push / cron, or by hand, and don't drive deploys. Out of scope for this audit.

## Removal criteria

A standby workflow should be removed when:

1. It has not fired in 90 days, **and**
2. The replacement path (the web Site Admin for content, the guarded CLI
   commands for code) covers the same scenario, **and**
3. No runbook references it as a "if X breaks, run Y" recovery step.

Bias toward keeping over removing — a stale workflow costs nothing until
it fires, and an outage at 02:00 is the wrong time to discover that the
fallback got deleted last quarter.
