# Remote Release Runner

The remote release path is intentionally **not SSH as product behavior**.
Clients create HTTPS release jobs on the Cloudflare-hosted Site Admin API,
and the Mac mini release agent is woken through a narrow runner endpoint. A
low-frequency outbound poll remains as the fallback when the wake path is
unavailable.

## Shape

```text
Tauri / mobile / web admin
  -> /api/site-admin/release-jobs
  -> Cloudflare D1 queue
Cloudflare Site Admin API
  -> POST https://release-runner.jinkunchen.com/wake
Mac mini release agent (Cloudflare Tunnel + Access)
  -> /api/site-admin/release-jobs/claim preferredJobId=<job>
  -> release_agents heartbeat in D1
  -> npm release scripts in ~/Services/jinnkunn-release-runner/repo
  -> /api/site-admin/release-jobs/:id/events
  -> /api/site-admin/release-jobs/:id/complete
```

The Mac mini should be exposed through Cloudflare Tunnel, not a router port. The
runner endpoint only wakes a queued D1 job; it never accepts arbitrary shell
commands.

## Environment

On the deployed Site Admin runtime:

```bash
SITE_ADMIN_RELEASE_AGENT_TOKEN=...
RELEASE_RUNNER_WAKE_URL=https://release-runner.jinkunchen.com
RELEASE_RUNNER_WAKE_TOKEN=...
RELEASE_RUNNER_CF_ACCESS_CLIENT_ID=...
RELEASE_RUNNER_CF_ACCESS_CLIENT_SECRET=...
```

On the Mac mini agent environment:

```bash
RELEASE_AGENT_BASE_URL=https://staging.jinkunchen.com
SITE_ADMIN_RELEASE_AGENT_TOKEN=...
RELEASE_AGENT_REPO=/Users/jinnkunn/Services/jinnkunn-release-runner/repo
RELEASE_AGENT_HTTP_PORT=8789
RELEASE_AGENT_WAKE_TOKEN=...
RELEASE_AGENT_POLL_MS=60000
RELEASE_RUNNER_HOST=1
```

The token is separate from Cloudflare deploy credentials. It only authorizes
claiming and updating release jobs. The Cloudflare deploy token stays on the
Mac mini. `RELEASE_RUNNER_HOST=1` marks the machine as the runner host so
`verify:release-runner` treats missing LaunchAgents as a hard failure instead
of a log line — without it, lost restart persistence is invisible until the
next reboot.

The complete secret inventory (every key by name, and where to re-issue each
one) lives in [runner-secrets.md](./runner-secrets.md).

## Provision / rebuild

The runner's defining state is versioned. Its LaunchAgents are rendered from
templates in `scripts/release/launchd/` by:

```bash
node scripts/release/setup-runner.mjs           # install + (re)load the agents
node scripts/release/setup-runner.mjs --check   # verify only, change nothing
```

The script renders and installs the agent + tunnel plists, bootstraps and
kickstarts them, creates the log directory, verifies every required env key by
name, and warns when system sleep is enabled. Rebuilding a dead machine is:
clone the repo, `npm ci`, recreate `.env` from
[runner-secrets.md](./runner-secrets.md), run `setup-runner.mjs`, then
`npm run verify:release-runner`. Jobs install [their own npm packages](#npm-packages).

## Run

The routine way to start a job is the web Site Admin: **Review publication** in
the editor, or **Publish live** on the **Publish** tab. Confirming the review
queues a content publication for the environment you are in, Site Admin wakes the
Mac mini runner, and the progress comes back through the Site Admin API. Code
releases are run from the CLI instead; see
[Production Promotion](./production-promotion.md#code-staging-first-then-production).

Site Admin answers as soon as the job is in the queue and wakes the Mac mini
after that. The Mac mini also asks for work once a minute, so a lost wake-up
call only delays the job. The reply to the call is noted in the job's log.

**Publish → Publishing history** reads the runner and the latest jobs of all
clients from `/api/site-admin/release-jobs`. If **Mac mini that publishes** says
**Offline** or **Not seen yet**, check the LaunchAgent. A queued job is kept
until the runner is back. After a failure, **Review and retry** starts from a
new review instead of repeating the old job.

The iOS app and the desktop app use the same queue. The desktop app's **Release
Center** is no longer the routine path, but it still has the controls the web
page leaves out:

- the runner's heartbeat and queue counts, and the job output;
- **Run status check** and **Run self-test**, which verify the Mac mini path
  without starting a deploy;
- cancel and retry for remote jobs; and
- the local desktop runner, under **Recovery / Advanced**, for emergency recovery
  only.

Cancel and retry are also available through the API
(`/api/site-admin/release-jobs/:id/cancel` and `/retry`):

- queued jobs are canceled before any runner picks them up;
- running jobs are marked canceled immediately, and the runner polls that
  state while the command is active so it can terminate the local process;
- failed or canceled jobs can be retried, which creates a new queued job with
  the same action and a `retryOf` pointer in the request payload; and
- jobs that stay `running` without log or heartbeat updates for 45 minutes are
  marked `failed/stale` automatically when the queue is read or claimed.

The runner uploads job output in batches while the command runs: lines that
arrive during one upload go out together in the next. One log entry can
therefore hold many lines, all of the same phase and stream, up to 8,000
characters.

One-shot drain:

```bash
cd /Users/jinnkunn/Services/jinnkunn-release-runner/repo
npm run release:agent -- --once
```

Long-running wake server with fallback poller:

```bash
cd /Users/jinnkunn/Services/jinnkunn-release-runner/repo
RELEASE_AGENT_HTTP_PORT=8789 RELEASE_AGENT_POLL_MS=60000 npm run release:agent
```

Before executing a claimed job, the agent fetches canonical `origin/main` and
creates a disposable local clone under `.cache/release/agent-execution/`:

```bash
git fetch --prune origin main
git clone --shared --no-checkout <runner-repo> <execution-repo>
git -C <execution-repo> switch -C main <origin-main-sha>
```

The persistent clone only provides Git objects and the
[package cache](#npm-packages). D1 materialization and generated build indexes
stay inside the per-job clone, which is deleted after completion. This means a
previous content build cannot dirty the next job's source, while every release
guard still sees a clean canonical `main`. Third-party packages are linked from
the cache; local `@jinnkunn/*` workspace packages are always linked back to the
isolated clone, so a newly fetched package export cannot resolve against stale
source.
Use `npm run release:agent -- --no-sync` only for local dry-run debugging.

## Weekly backup

The Mac mini also makes the weekly backup of production. `setup-runner.mjs`
installs a third LaunchAgent for it, `com.jinnkunn.production-backup`, when
`SITE_BACKUP_DIR` is set. The release agent reports the state of the backups to
Site Admin. See [Production Backup](./production-backup.md).

## Mac mini LaunchAgent

The Mac mini now runs the poller through this LaunchAgent:

```text
~/Library/LaunchAgents/com.jinnkunn.release-runner.plist
```

It keeps the runner outbound-only and writes logs here:

```text
~/Services/jinnkunn-release-runner/logs/release-agent.out.log
~/Services/jinnkunn-release-runner/logs/release-agent.err.log
```

Useful operations:

```bash
launchctl print gui/501/com.jinnkunn.release-runner
launchctl kickstart -k gui/501/com.jinnkunn.release-runner
launchctl bootout gui/501/com.jinnkunn.release-runner
tail -f ~/Services/jinnkunn-release-runner/logs/release-agent.out.log
```

Manually inspect the persistent cache repo if source preparation fails:

```bash
cd ~/Services/jinnkunn-release-runner/repo
git status --short
git fetch --prune origin main
```

Tracked changes in this persistent cache no longer block jobs. They are kept
for inspection and never copied into the disposable execution clone.

Dry-run execution for validating the queue without deploying:

```bash
npm run release:agent -- --once --dry-run
```

Wake endpoint smoke tests on the Mac mini:

```bash
curl -sS http://127.0.0.1:8789/health
curl -sS -X POST http://127.0.0.1:8789/wake \
  -H "Authorization: Bearer $RELEASE_AGENT_WAKE_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"jobId":"<queued-job-id>","action":"status"}'
```

End-to-end remote verification from the repo:

```bash
npm run verify:release-runner
```

This checks that the runner repo is clean, the Cloudflare token can read the
account, public access to the runner is blocked by Cloudflare Access, the
Access policy is narrowed to a specific service token, authenticated `/health`
works with the wake token, staging and production Worker secrets are present,
and staging can create and wake a harmless `status` release job on the Mac mini.

## Job Actions

The agent only runs explicit allowlisted actions:

- `status` -> `npm run release:status:json -- --skip-routes`
- `smart-release` -> `npm run release:site`
- `runner-self-test` -> `npm run verify:release-runner -- --skip-job`
- `publish-content-staging` -> `npm run publish:content:staging`
- `deploy-staging-code` -> `npm run release:staging`
- `promote-production-code` -> `npm run release:prod:from-staging`
- `publish-content-production` -> `npm run publish:content:prod`
- `publish-content-production-from-staging` -> `npm run publish:content:prod:from-staging`
- `publish-now-production-from-staging` -> `npm run publish:now:prod:from-staging`

The last two copy staging's content over production's. They refuse while
production may be newer, and the job then fails with that reason. A job cannot
confirm the overwrite. If it is intended, run the command in a terminal; see
[Production Promotion](./production-promotion.md#replacing-productions-content-with-stagings)
for published content and
[D1 Bindings](./d1-bindings.md#copying-saved-content-between-environments) for
the Now draft.

## npm Packages

Every job builds with the packages that the `package-lock.json` of its source
asks for. Nothing has to be installed by hand after a dependency upgrade.

- **Which lockfile.** The per-job clone gets the packages for `main`. A content
  publish builds the commit the live site runs, which can be older than `main`,
  and that build gets the packages of that commit.
- **Where they are.** In `.cache/release/packages/` of the persistent clone, one
  folder per lockfile: `root-<hash>-node<version>` for the site, and
  `workspace-<hash>-node<version>` for `apps/workspace`, which content publishes
  do without. `<hash>` is the start of `shasum -a 256 package-lock.json`.
- **If a set is missing or damaged.** The job installs it with `npm ci` in a new
  folder, which gets its final name once it is complete. A set that a build may
  be using never changes.
- **If that fails,** for example without a network, the job is refused with the
  reason and nothing is changed. It does not use other packages instead: such a
  publish reports success, but puts older frontend code back on the site. Retry
  the job once the cause is gone.
- **What is kept.** The three sets of each kind that were used last, about 3.4 GB
  at most. Jobs remove older sets and what an interrupted installation left
  behind, and nothing else. The folder can be deleted while no job is running;
  the next job installs what it needs.

The job output names the version of Next.js and the set:

```text
npm packages for main 0123456789ab: Next 16.5.3 from the package cache, set root-0123456789abcdef-node25
[publish-content] npm packages for code ba9876543210: Next 16.5.2 is not in the package cache yet, installing it
```

The `node_modules` of the persistent clone is only for commands you run there
yourself, such as `npm run verify:release-runner`. A content publish that you
start yourself, in any checkout, uses the same kind of cache in that checkout.

## Public Exposure

Expose the Mac mini agent only through Cloudflare Tunnel and Cloudflare Access.
Clients still talk to the Cloudflare Site Admin API; only Site Admin uses a
service token to call the runner wake endpoint. Keep the runner's own bearer
token check enabled even behind Cloudflare Access.

Current deployment:

- tunnel: `jinnkunn-release-runner`
- hostname: `https://release-runner.jinkunchen.com`
- Mac mini LaunchAgent: `com.jinnkunn.release-runner-tunnel`
- local origin: `http://127.0.0.1:8789`
- Access application: `Release Runner`
- Access policy: `Allow Site Admin Worker Service Token`
- Site Admin secrets configured in staging and production:
  - `RELEASE_RUNNER_WAKE_URL`
  - `RELEASE_RUNNER_WAKE_TOKEN`
  - `RELEASE_RUNNER_CF_ACCESS_CLIENT_ID`
  - `RELEASE_RUNNER_CF_ACCESS_CLIENT_SECRET`

The public `/health` endpoint intentionally returns only `{ "ok": true }`
without a wake token. Detailed runner status is available only when the caller
sends `Authorization: Bearer $RELEASE_AGENT_WAKE_TOKEN`.

Cloudflare Access is enabled for the hostname. Unauthenticated public requests
should receive an Access 403 before they reach the Mac mini. The Site Admin
Worker presents the Access service token headers and then the runner validates
its own bearer wake token before accepting `/wake`.

The Access policy is narrowed to the Site Admin Worker service token with a
specific `service_token.token_id` rule. Keep this scoped policy in place; do
not replace it with `any_valid_service_token` unless temporarily recovering a
broken service-token rotation.
