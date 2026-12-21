# Release workflow status (last audit: 2026-12-21)

Routine releases do not use GitHub Actions. Content and code are released
separately, and [Production Promotion](./production-promotion.md) describes both:

- **Content** is reviewed and published in the web Site Admin of the environment
  where it was saved. That queues a job for the Mac mini runner, which updates
  the published content without deploying a Worker. See
  [Remote Release Runner](./release-runner.md).
- **Code** is released with the CLI from a clean `main` checkout:
  `npm run release:staging`, then `npm run release:prod:from-staging`.

The desktop app can still queue the same jobs, but it is no longer the routine
path.

Full releases build from an immutable archive of the selected Git SHA, with the
last published content of the target environment. They prepare that content for
the new Worker version, activate the pair, and verify the actual deployment
before accepting it. GitHub Actions remain wired only for manual
fallback and for tasks that genuinely need a sandbox runner (e.g. signed
`.dmg` builds). This file records the current status of every release-adjacent
workflow so we can spot stragglers without grepping through `.github/workflows/`.

## Active

| Workflow | Trigger | Owner | Notes |
|---|---|---|---|
| `workspace-release.yml` | `git tag v*.*.*` + `workflow_dispatch` | `npm version` from `apps/workspace` | Builds + signs the Tauri `.dmg`. Must stay on a clean runner because the signing key is not on the local Mac. |
| `release-cleanup.yml` | weekly cron + `workflow_dispatch` | n/a | Prunes old `v*.*.*` releases so the Releases tab stays trimmed for `tauri-plugin-updater` consumers. |

## Standby (kept as fallback, no recent active use)

| Workflow | Trigger | Last fired | Status |
|---|---|---|---|
| `release-from-dispatch.yml` | `repository_dispatch` (release-staging / release-production) + `workflow_dispatch` | manual fallback | The app no longer auto-dispatches this from `/api/site-admin/deploy`; use it only when the local Cloudflare release cannot run. |
| `snapshot-staging-d1.yml` | `workflow_dispatch` only (cron disabled) | manual | Disaster-recovery dump from staging D1 → `content/*` PR. Normal releases no longer commit content to git; only the `:sync-git` commands do. This stays as the explicit "rebuild git from D1" button. |

## Removed (2026-05-02 cleanup)

- `deploy-on-content.yml` — push-triggered overlay rebuild. Removed along with the github-overlay storage backend; the `site-admin-staging` content branch is no longer a meaningful source.

## Quality gates (orthogonal to releases)

`ci.yml`, `post-deploy-visual-check.yml`, `prod-smoke.yml`,
`public-calendar-health.yml`, `search-snapshots.yml`, `ui-compare.yml`,
`ui-smoke.yml`. These run on PRs / push / cron, after a fallback release, or by
hand, and don't drive deploys. Out of scope for this audit.

## Removal criteria

A standby workflow should be removed when:

1. It has not fired in 90 days, **and**
2. The replacement path (the web Site Admin for content, the guarded CLI
   commands for code) covers the same scenario, **and**
3. No runbook references it as a "if X breaks, run Y" recovery step.

Bias toward keeping over removing — a stale workflow costs nothing until
it fires, and an outage at 02:00 is the wrong time to discover that the
fallback got deleted last quarter.
