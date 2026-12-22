# Release Runner Secrets & Rebuild Inventory

Everything the Mac mini runner needs that is NOT in git, by name, with where
to re-issue it. **Never write secret values into this file.** With this page,
the plist templates under `scripts/release/launchd/`, and
`scripts/release/setup-runner.mjs`, a dead runner machine is a restore, not an
archaeology project.

## Rebuild procedure (new machine)

```bash
mkdir -p ~/Services/jinnkunn-release-runner
git clone git@github.com:Jinnkunn/jinnkunn.com.git ~/Services/jinnkunn-release-runner/repo
cd ~/Services/jinnkunn-release-runner/repo
npm ci
# Recreate .env/.env.local from the tables below, then:
node scripts/release/setup-runner.mjs
npm run verify:release-runner
```

The new machine can promote the commit that staging already runs without
releasing staging again. `release:prod:from-staging` reads the active staging
Worker from Cloudflare, runs the staging checks again (each machine only knows
its own recent results), and builds production itself. No staging build has to
be copied over.

## Runner `.env` / `.env.local` keys

When an immutable control checkout starts the agent, pass `--repo` for the
persistent repository and `--env-file` for its runner-specific environment.
Loading precedence is launch environment, runner env file, then repo
`.env` / `.env.local` (the same precedence as the publisher). Jobs inherit those credentials; no secrets are copied
into disposable execution checkouts. Reinstall with
`node scripts/release/setup-runner.mjs --repo=<persistent-repo> --control=<immutable-control> --env-file=<runner-env>`.
Only reinstall while runner health reports `busy=false` and the queue is idle.

Required (agent refuses to run or deploy without these):

| Key | Purpose | Where to re-issue |
| --- | --- | --- |
| `SITE_ADMIN_RELEASE_AGENT_TOKEN` | Authorizes claiming/updating release jobs | Generate (`openssl rand -hex 32`); set the SAME value on the staging and production Workers, see [Worker-side secrets](#worker-side-secrets-staging-and-production) |
| `CLOUDFLARE_API_TOKEN` | Deploy token: Workers Scripts Edit, D1 Edit, Access Read | Cloudflare dashboard → My Profile → API Tokens |
| `CLOUDFLARE_ACCOUNT_ID` | Account identifier (not secret) | Cloudflare dashboard account home |

Wake path + verification (agent still polls without them, but the wake
endpoint, `verify:release-runner`, and authenticated staging checks need
them):

| Key | Purpose | Where to re-issue |
| --- | --- | --- |
| `RELEASE_AGENT_HTTP_PORT` | Local wake server port (`8789`) | Config, not secret |
| `RELEASE_AGENT_WAKE_TOKEN` | Bearer token the wake server requires | Generate; must equal the workers' `RELEASE_RUNNER_WAKE_TOKEN` secret |
| `RELEASE_RUNNER_CF_ACCESS_CLIENT_ID` / `RELEASE_RUNNER_CF_ACCESS_CLIENT_SECRET` | Access service token for calling the runner hostname | Zero Trust → Access → Service Tokens; also update the workers' secrets and confirm the Access policy still pins this token id |
| `RELEASE_RUNNER_WAKE_URL` | `https://release-runner.jinkunchen.com` (not secret) | Config |
| `NEXTAUTH_SECRET` (or `SITE_ADMIN_APP_TOKEN_SECRET`) | Signs the synthetic admin session used by authenticated verification | Must equal the workers' secret of the same name |
| `RELEASE_AGENT_BASE_URL` | Site Admin API origin (`https://staging.jinkunchen.com`) | Config |
| `RELEASE_AGENT_REPO` | Runner repo path | Config |
| `RELEASE_RUNNER_HOST` | Set to `1` on the runner machine so `verify:release-runner` treats missing LaunchAgents as a hard failure | Config |

Weekly backup of production ([production-backup.md](./production-backup.md)):

| Key | Purpose | Where to re-issue |
| --- | --- | --- |
| `SITE_BACKUP_DIR` | Private folder for the backups, as an absolute path. Without it, `setup-runner.mjs` does not schedule them | Config |
| `SITE_ADMIN_EMAILS` (or `SITE_ADMIN_GITHUB_USERS`) | An admin of the site. The backup signs in with it to list the media bucket | Config; same value as in `wrangler.toml` |

## Worker-side secrets (staging AND production)

`verify:release-runner` asserts these exist on both environments:

- `SITE_ADMIN_RELEASE_AGENT_TOKEN`
- `RELEASE_RUNNER_WAKE_URL`
- `RELEASE_RUNNER_WAKE_TOKEN`
- `RELEASE_RUNNER_CF_ACCESS_CLIENT_ID`
- `RELEASE_RUNNER_CF_ACCESS_CLIENT_SECRET`

Set one in each environment. The command asks for the value:

```bash
npx wrangler versions secret put <NAME> --env <staging|production>
```

This makes a Worker version that is not live yet. A normal release
([production-promotion.md](./production-promotion.md)) brings it live. **Do not use
`wrangler secret put` or `wrangler versions deploy`.** Both put a version live that has
no publication, and all public pages would answer `503`.

Production alone also has `ALERT_EMAIL_TO`, the address that gets the alert emails. See
[Alert Emails](./owner-alerts.md#switch-it-on).

## Other machine-local state

| State | Rebuild |
| --- | --- |
| Cloudflare Tunnel credentials (`~/.cloudflared/`) | `cloudflared tunnel login`, `cloudflared tunnel create jinnkunn-release-runner` (or reuse the existing tunnel id), `cloudflared tunnel route dns` for `release-runner.jinkunchen.com` |
| LaunchAgents | `node scripts/release/setup-runner.mjs` renders + loads them from the templates in `scripts/release/launchd/` |
| Backups of production (`SITE_BACKUP_DIR`) | Nothing to restore: the first run makes a new one. Copy the old folder over if you still need earlier states |
| Sleep settings | `sudo pmset -c sleep 0` (setup-runner warns when sleep is enabled) |
| npm packages of the release jobs (`.cache/release/packages/`) | Nothing to restore: a job [installs what is missing](./release-runner.md#npm-packages). The `npm ci` above is only for the commands you run in the clone yourself |
| Per-SHA staging build artifacts (`.cache/release/build/`) | Nothing to restore: promotion does not read them, and the next `release:staging` from the CLI writes a new one |
| Release history | Written to the shared `release_history` table in the staging control-plane D1 (plus a per-machine JSONL under `.cache/release/`) |
