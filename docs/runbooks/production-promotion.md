# Production Promotion Runbook

## Scope

Use this runbook when publishing website content or promoting the current
`main` release candidate to the Cloudflare production Worker. Do not rely on
static baseline/version ids in this document; always read live status from the
**Publish** tab of the web Site Admin or the dry-run commands below.

## Guardrails

- Pushes to `main` must not auto-deploy production.
- Push-triggered GitHub jobs are not the routine deploy path. Publish content
  from the web Site Admin and release code with the CLI commands below; keep
  GitHub Actions as an explicit fallback only.
- `main` is protected by GitHub branch protection:
  - required checks: `build`, `workspace-quality`
  - strict status checks: enabled
  - force pushes and branch deletion: disabled
  - Vercel status contexts are intentionally not required.
- Production content is reviewed and published in the web Site Admin. It is
  not promoted from staging; see [Routine Release](#routine-release-recommended).
- Production code promotion requires explicit approval and one of:
  - live status check: `npm run release:status`, which reads Cloudflare
    Worker versions, D1 overlay snapshots, and route parity from the live
    environments.
  - Smart CLI entry: `npm run release:site`
  - one-shot promote-from-staging (CLI):
    `npm run release:prod:from-staging`
  - the older guarded release: `npm run release:prod`
  - manual GitHub Actions `workflow_dispatch` with `target=production`
    as a fallback only
- Prefer `release:prod:from-staging` for routine releases. It reads the
  staging Worker, refuses to proceed unless staging matches the local
  release-source HEAD, runs the heavy verifications automatically, snapshots
  the outgoing production version into the release history audit trail (shared
  `release_history` table in the control-plane D1, plus the local JSONL), then
  invokes `release:prod --skip-checks` with the confirmation env vars
  pre-populated. Production builds from its own verified Live snapshot; it
  never reads the saved drafts or adopts staging content during a code release. Fall back to the
  long-form path below if you need finer-grained control or are recovering
  from a partial release.
- Releases are serialized by a per-environment lock in the shared
  control-plane D1: a runner job, a laptop CLI release, and the GitHub
  fallback cannot mutate the same environment concurrently. A refused start
  prints who holds the lock. `FORCE_RELEASE_LOCK=1` steals a genuinely stuck
  lock; `RELEASE_CONTROL_PLANE=0` bypasses locking entirely when the
  control-plane D1 itself is down (both are for emergencies and are loud).

## Code Release and Live Content

Both guarded code releases build the committed SHA in an immutable workspace
with the target environment's **last published snapshot**. They never build
from draft content or reuse staging's rendered artifact for production. Staging
acceptance covers the exact Worker, artifact, and overlay; the complete result
is reusable for 30 minutes. Use `--force-verify` to rerun it.

1. Prepare the Worker, its static files, access policy, and search from that
   pinned snapshot. Upload the Worker without exposing a preview URL.
2. Write an inactive, versioned overlay generation to the target D1 and read
   back its fingerprints. Associate it with the uploaded Worker version.
3. Activate the checked Worker version and verify served HTML, resources, search,
   and the environment's authentication behavior. A failed verification restores
   the prior Worker, which still points to its original overlay. Cloudflare
   deployment and D1 are not one transaction; a post-activation check failure
   still requires rollback.

The release lock covers all three steps. There is no clear-and-republish step.
A missing or inconsistent Live baseline blocks the release; do not substitute
saved drafts. Recover the known published snapshot before retrying. The
legacy overlay is kept unchanged for the first Worker rollback. Versioned
rollbacks retain the current Worker and five recent Worker generations, plus
the recent content history. Do not manually deploy an unprepared Worker upload.

`release:staging:sync-git` remains an explicit draft backup, not part of a
normal code build. Production still requires manual approval and SHA checks.

In **Publish → Diagnostics and recovery**, Live Worker and Published content are
serving identities. Last publication checked, under **Publishing history**, is
the most recent successful receipt for that exact pair, not the deployment time
or the time this page was loaded.
An older release without a matching receipt is not confirmed. For D1
workspaces, a missing Git deploy comparison is not a claim that the drafts
are all published.

When the visual comparison fails, `output/playwright/production-style-regression/`
contains an evidence folder with the route, viewport, release identity,
same-origin document/CSS/script response metadata, and available screenshots.
Sign-in redirects are not captured. The command still fails and the normal
release guard or rollback remains in effect.

## Content-Only Publish

Review and publish in the environment where the content was saved. The
browser offers independent scopes or the full set of saved changes. Review
shows the target, affected routes and field changes. The runner rechecks
both the candidate and Live hashes under the release lock.

`npm run publish:content:staging` and `npm run publish:content:prod` without
review parameters are explicit full-draft operations. For authorized recovery
when the runner cannot start, pass the reviewed `CONTENT_PUBLICATION_SCOPE`,
`CONTENT_PUBLICATION_EXPECT_BASELINE`, and `CONTENT_PUBLICATION_EXPECT_SNAPSHOT`
to the same content-only command. Obtain the identities from a fresh review
in that environment; never replace a failed scoped job with an unscoped command.

`npm run publish:content:prod:from-staging` is an explicit import of verified
staging content, not part of a code release. It replaces all of production's
published content with staging's, and refuses to do so while production may be
the newer side; see [the section below](#replacing-productions-content-with-stagings).

The versioned content path builds the reviewed snapshot against the active
Worker's code, verifies all new rows and resources before switching the
pointer, then verifies the public site. A post-switch failure restores the
previous complete generation. Use `publish:content:staging:rollback` or
`publish:content:prod:rollback` for content-only rollback within the current
Worker. To restore an earlier code/content pair, roll back the Worker. Do
not clear a versioned overlay.

### Replacing production's content with staging's

Content is written in production, so staging is usually the older side. Use this
only for deliberate recovery, when everything production publishes should become
what staging publishes. Start with the dry run. It writes nothing, lists every
page that would be added, overwritten, or deleted, and says whether a real run
would be refused:

```bash
npm run publish:content:prod:from-staging:dry-run
```

A real run prints the same list. It then stops without changing anything if:

- a page was saved on production after the version staging publishes, or the
  save records do not show which one is newer;
- a page is published only on production and would disappear;
- a page is not published on production and would be added, although it was
  removed there or production has saved a different version of it; or
- what production publishes is not on record, so nothing can be compared.

The save records are `content_files` and `content_files_history` in both
databases. Publish times are not used, because a code release publishes the same
content again with a new time.

If the list is what you intend, run the same command again with both variables.
The plan id is printed with the list. It changes when either site publishes
something else, or when production saves a new version of a listed page, so the
new list needs a new look:

```bash
CONFIRM_CONTENT_OVERWRITE=1 CONFIRM_CONTENT_PLAN=<plan-id> npm run publish:content:prod:from-staging
```

Set them for that one command. Values in `.env` are ignored, and a queued job
cannot set them, so confirming takes a terminal. It needs the same explicit
approval as a production release.

Saved drafts do not change. `npm run publish:content:prod:rollback` puts the
previous publication back, as long as nothing else was published in between.

## Routine Release (recommended)

Content and code are released separately. Staging and production each keep
their own saved content and their own published content, so the two sites can
show different content. That difference is normal, and making them match is not
a release step. Copying saved content between the two databases is a recovery
operation with its own confirmation; see
[D1 Bindings](./d1-bindings.md#copying-saved-content-between-environments).

### Content: web Site Admin (preferred)

1. Open `/site-admin` on the site you want to change. `jinkunchen.com` edits
   and publishes production; `staging.jinkunchen.com` edits and publishes
   staging only. Production content does not have to go through staging.
2. Edit and save. A save is a draft in that environment's D1, and visitors do
   not see it.
3. Click **Review publication** in the editor, or **Publish live** on the
   **Publish** tab. Check the **Target** line, choose one update or **All saved
   changes**, and read the listed changes. Fix anything under **Needs attention
   before publishing**. **Worth checking** lists formulas that visitors would
   see as red source code. They do not stop you from publishing.
4. Click **Publish selection** or **Publish all changes**. This queues a job for
   the Mac mini runner, which checks the reviewed content again, builds it
   against the active Worker's code, and verifies the public site. It does not
   deploy a Worker.
5. Wait for the message **Published.** If the job fails, the drafts are still
   saved: use **Review and retry**. **Publish → Publishing history** shows the
   Mac mini, the recent jobs, and the backup.

[Content Draft/Live](./content-draft-live.md) has the scope rules and the CLI
commands.

### Code: staging first, then production

```bash
git switch main
git pull --ff-only
git status --short
npm run release:staging
npm run release:prod:from-staging:dry-run
npm run release:prod:from-staging
```

The last command changes the live site. Check staging and get explicit approval
before you run it.

`release:prod:from-staging` will refuse to promote if:

- the local branch is not `main`;
- the working tree is dirty;
- the staging worker's deployed `code=` SHA does not match the local
  release-source HEAD (i.e. you forgot to run `release:staging` after a new
  commit landed).

Pass `--skip-visual` to skip the slow Playwright pass, or
`--note "<message>"` to annotate the version-history row. See
`scripts/release/release-from-staging.mjs` for the full flag list.

Routine production promotion writes audit entries to the shared
`release_history` table in the control-plane D1 (machine-independent, survives
any one machine) and to the local `.cache/release/release-history.jsonl`, not
tracked markdown, so a successful release does not dirty the git worktree.
`docs/runbooks/production-version-history.md` is a deprecated manual/exported
report only; if it is the only dirty file, the local production promotion path
still treats it as safe to continue.

GitHub Dispatch stays a manual fallback. Content publishing runs on the Mac mini
runner and code releases run from the CLI, so neither uses GitHub Actions
minutes.

### Next step from live status

```bash
npm run release:status
npm run release:site:dry-run
npm run release:site
```

`release:status` reads both environments and prints the next step.
`release:site:dry-run` names the command for that step, and `release:site` runs
it. On a clean `main` checkout the step is:

- staging does not run the code on `main`: `release:staging`;
- `main` differs from staging only under `content/`: `publish:content:staging`;
- production runs different code from staging: `release:prod:from-staging`.
  `release:site` does not ask again before it promotes, so get approval first;
- production's active Worker has no verified publication: blocked, nothing
  runs. Recover the published snapshot first (see
  [Code Release and Live Content](#code-release-and-live-content));
- otherwise nothing to run (`noop`). Different published content in staging and
  production also gives this result: publish production drafts from the review
  in Site Admin.

`release:status` also compares `/`, `/news`, `/blog`, and `/calendar` between the
two sites. These pages differ whenever the published content differs, which does
not change the next step. If staging requires a browser login and the local
synthetic session is not accepted, those rows are reported as `gated skipped`.

### Desktop app

The desktop app's **Release Center** and **Smart Release** button are no longer
the routine path. Like the commands above, they treat different content in the
two environments as normal, not as work to publish. App builds from before
2026-12-21 still offer **Publish Draft to Live** for it. Do not use that button:
it runs `publish:content:prod:from-staging`, which refuses while production may
be newer (see
[Replacing production's content with staging's](#replacing-productions-content-with-stagings)).
**Release History** still offers copyable rollback commands and a one-click
rollback for known Worker versions.

## Long-form Preflight Checklist (fallback)

Run these from a clean `main` checkout when you need to debug a
release manually rather than trust the wrapper:

```bash
git switch main
git pull --ff-only
git status --short
npm run release:prod:dry-run
npm run verify:cf:prod
npm run verify:staging:authenticated
npm run check:staging-visual
```

Expected:

- `git status --short` prints nothing.
- `release:prod:dry-run` reports the checks/build/deploy/verify chain it
  would run and refuses real production deployment without confirmation vars.
- `verify:cf:prod` confirms production is reachable and reports the live
  Worker version.
- `verify:staging:authenticated` confirms authenticated staging public routes
  are `200`, use `x-static-shell: 1`, `/api/site-admin/status` has
  `pendingDeploy=false`, Site Admin read APIs return valid payloads for
  home/posts/pages/news/publications/works/teaching, and
  `/api/site-admin/preview/home` returns real `/_next/static/css/*.css`
  assets.
- `check:staging-visual` compares authenticated staging against production for
  homepage layout, body text color/rhythm, link treatment, Notion list
  structure, and mobile/desktop overflow.

## Site Admin Acceptance Checklist

Run this before requesting production approval when the release changes Site
Admin, its editors, or how saved content is rendered. Content is edited in the
web Site Admin, so that is the one to check.

First run the isolated browser workflows in
[Collections Editor QA](./collections-editor-qa.md). They cover drafts,
conflicts, collections, publishing, and the mobile layout without contacting
staging. Then check by hand on `https://staging.jinkunchen.com/site-admin`, with
a disposable page:

- Editing:
  - Open an existing post and an existing page. Switch to **More → Source** and
    **Back to writing**; the source must not change. A page with MDX the visual
    editor cannot handle opens in Source instead.
  - Edit the disposable page, save, and reload. The draft is still there, and
    the public page has not changed.
- Images:
  - Upload or choose an image, save, and reload. **Preview draft** still shows it
    from the saved URL.
- Versions:
  - Compare and restore an earlier version under **Inspector → Version history**.
  - Rename the page in the inspector, reload, and confirm that the page list
    follows.
- Publishing:
  - **Review publication** names staging as the target and lists only the changes
    you made. Publish them and wait for the message **Published.**
  - Compare the public page's typography and links with the production style.
  - Delete the page, restore it from **Deleted pages**, then delete it again and
    publish the removal.

The desktop app is built and released separately. When a change touches
`apps/workspace` or the Site Admin APIs it uses, also run
[Tauri Site Admin QA](./tauri-site-admin-qa.md).

## Release Notes Template

Use this as the PR/release body before asking for production approval:

```markdown
## Release Candidate

- Source SHA: `<git rev-parse HEAD>`
- Source branch: `main`
- Previous production version: `<from release:status or verify:cf:prod>`
- Staging version: `<from release:status or release:prod:from-staging:dry-run>`

## Changes

- `<high-level user-facing change>`
- `<release-risk or migration note>`
- `<validation focus>`

## Validation

- `npm run release:prod:dry-run`
- `npm run verify:cf:prod`
- `npm run verify:staging:authenticated`
- `npm run check:staging-visual`
- `npm run verify:cf:staging`
- GitHub PR checks: `build`, `workspace-quality`

## Vercel Decommission Note

Production and staging are deployed through Cloudflare. The Vercel projects
`jinnkunn-com` and `jinnkunn-com-staging` had their Git integration
disconnected on 2026-04-25.

Historical commits and PRs can still show old Vercel status contexts because
GitHub keeps previous commit statuses. New PRs should only require GitHub
Actions checks (`build`, `workspace-quality`). If GitHub sends new mail from
the `vercel` bot after the integration disconnect, check the Vercel GitHub App
installation and project webhooks; code changes in this repository cannot stop
an external GitHub App from posting statuses.

## Rollback

- Immediate Worker rollback:
  `npx wrangler rollback --env production <previous-version-id> --message "rollback production to <previous-version-id>" --yes`
- Verify rollback:
  `VERIFY_CF_EXPECT_PRODUCTION_VERSION=<previous-version-id> npm run verify:cf:prod`
```

## Promotion Command

Only run this after explicit approval:

```bash
git switch main
git pull --ff-only
git push origin main
export CONFIRM_PRODUCTION_DEPLOY=1
export CONFIRM_PRODUCTION_SHA="$(git rev-parse HEAD)"
npm run release:prod
```

Important:

- Do not set `VERIFY_CF_EXPECT_PRODUCTION_VERSION` during the real production
  promotion, because production is expected to change to the newly deployed
  Worker version.
- After release, capture the new active version:

```bash
set -a; source .env; set +a
npx wrangler deployments status --env production
npm run verify:cf:prod
```

## Rollback Paths

### Immediate Worker Rollback

Use this when the deployed Worker is bad and the previous Worker version is
known.

The Cloudflare API is the source of truth for the previous version ID — read
it live with either of:

```bash
npm run snapshot:prod:list
npx wrangler deployments status --env production
```

The shared `release_history` table in the control-plane D1 records every
release, promotion, and rollback with its version id, from every machine.
`production-version-history.md` is a deprecated manual export whose rows only
exist when someone ran `snapshot:prod` by hand — never trust it during an
incident.

```bash
set -a; source .env; set +a
# Read the previous version ID live (CF API is the source of truth):
npx wrangler deployments status --env production
npx wrangler rollback --env production <previous-version-id> \
  --message "rollback production to <previous-version-id>" \
  --yes
VERIFY_CF_EXPECT_PRODUCTION_VERSION=<previous-version-id> npm run verify:cf:prod
# Record that we rolled back so the history reflects reality.
npm run snapshot:prod -- --note "Rolled back to <previous-version-id>"
```

Auto-rollback: a failed `verify:cf:prod` during `release:prod` already rolls
production back to the pre-deploy version automatically (the target is
pre-fetched from the Cloudflare API before deploying), so this manual path is
for regressions found after the release verification passed.

### Source Rollback

Use this when source content or app code on `main` is bad and should be
reverted for future releases.

```bash
git switch main
git pull --ff-only
git revert <bad-commit-sha>
npm run release:prod:dry-run
```

Then open/merge a PR for the revert and run the normal promotion command only
after explicit production approval.

## Do Not

- Do not run direct `wrangler deploy --env production` for normal promotion.
- Do not use `npm run deploy:cf:prod` as a substitute for the guarded release
  path unless the release owner has approved an emergency manual deploy. It
  now refuses to promote an uploaded version whose `code=`/`content=`
  annotations do not match the deploying source (same staleness guard as
  staging); `ALLOW_STALE_PROD_DEPLOY=1` is the explicit override for an
  intentional emergency re-deploy of the last upload.
