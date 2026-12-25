## Getting Started (Local)

```bash
npm run dev
```

## Operating the Site

The active deployment is Cloudflare Workers. Choose the path that matches the change:

| Change | Entry point | What becomes public |
| --- | --- | --- |
| Code, styles, routes, or Worker behavior | `npm run release:staging`, then the guarded manual production promotion | Accepted code with the destination's last published content |
| Posts, pages, collections, settings, or announcements | Save a draft, then review and publish in Site Admin. CLI: `npm run publish:content:staging` or `npm run publish:content:prod` | Only the reviewed content in the target environment; no Worker deploy |
| Selected macOS calendars | Docs Settings → Website Calendar | Verified Busy projection; the client writes to staging and the calendar service mirrors to Live |

Use [Production Promotion](docs/runbooks/production-promotion.md) for the production dry run, SHA confirmation, and rollback. Use [Content Draft/Live](docs/runbooks/content-draft-live.md) for content recovery and [Calendar Observation Sync](docs/runbooks/calendar-observation-sync.md) for calendar receipts and Live-only retries. A saved draft or a queued job is not confirmation that the frontend changed.

## Content

The home page, posts, pages, collections, settings, and announcements live in
Cloudflare D1, not in this repository. Edit them in Site Admin at `/site-admin`.

- Staging and production have separate databases with separate content.
- Saving makes a draft. Visitors see it only after you review and publish it.
- The files under `content/` are a copy that can be out of date. Local development,
  tests, and CI read them. **Changing them does not change the live site.**

See [Content Draft/Live](docs/runbooks/content-draft-live.md) for saving, publishing,
and recovery, and [D1 Bindings](docs/runbooks/d1-bindings.md) for the databases.

### Local Content

`npm run dev` reads the files under `content/`. A Site Admin that runs locally also
saves to those files, so check `git status` before you commit.

`npm run build` runs `prebuild` first. `CONTENT_SYNC_MODE` sets what it does:

- `stubs` (default): use the files under `content/` as they are, and write the
  indexes in `content/generated/`.
- `db` (default when `SITE_ADMIN_STORAGE=db`): first copy the content of a D1
  database into `content/`, without the password-protected pages.
  `SITE_ADMIN_DB_ENV` picks the database: `staging` or `production`.

The release and publish commands fetch the right content themselves and set this
mode for their own build.

## Environment Variables

Staging and production keep plain values in `wrangler.toml` and secrets in the
Worker. Set a secret only the way
[Runner Secrets](docs/runbooks/runner-secrets.md#worker-side-secrets-staging-and-production)
describes. Do not use `wrangler secret put`: all public pages would answer `503`.

Required for `/site-admin` login:
- `NEXTAUTH_SECRET` (or `AUTH_SECRET`)
- `SITE_ADMIN_EMAILS` (comma-separated admin emails, e.g. `i@jinkunchen.com`)

The preferred auth provider is the first-party OIDC service at `auth.jinnkunn.com`:
- `JINNKUNN_AUTH_ISSUER` (defaults to `https://auth.jinnkunn.com`)
- `JINNKUNN_AUTH_CLIENT_ID` (defaults to `jinkunchen-site-admin`)
- `JINNKUNN_AUTH_CLIENT_SECRET` (optional; leave unset for a public PKCE client)

Optional GitHub OAuth fallback:
- `GITHUB_ID`
- `GITHUB_SECRET`
- `SITE_ADMIN_GITHUB_USERS` (comma-separated GitHub usernames, e.g. `jinnkunn,@someone`)

Optional:
- `CONTENT_GITHUB_USERS` (allowlist for viewing protected content)
- `DEPLOY_HOOK_URL` + `DEPLOY_TOKEN` (for signed deploy API / Site Admin deploy)
- `SITE_ADMIN_APP_TOKEN_SECRET` (optional dedicated signer for desktop app bearer tokens; falls back to `NEXTAUTH_SECRET`)
- `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_WORKER_NAME` (Cloudflare API deploy mode)
- `DEPLOY_PROVIDER=cloudflare|generic` (optional override)
- `DEPLOY_HOOK_TIMEOUT_MS` (default `10000`)
- `DEPLOY_HOOK_MAX_ATTEMPTS` (default `3`)
- `DEPLOY_HOOK_RETRY_BASE_DELAY_MS` (default `350`)

The GitHub workflows `CI` and `Production Quality` read `NEXTAUTH_SECRET` from the
repository secret of the same name. If it is missing, they use a temporary value.

## Deploy API (Signed POST)

The site exposes `/api/deploy` and accepts only signed `POST` requests.

Required env:
- `DEPLOY_TOKEN`
- one deploy target:
  - `DEPLOY_HOOK_URL` (primary), or
  - Cloudflare API mode (`CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_WORKER_NAME`)

Headers required:
- `x-deploy-ts`: unix timestamp (seconds or milliseconds)
- `x-deploy-signature`: `sha256=<hex(hmac_sha256(DEPLOY_TOKEN, "${x-deploy-ts}.${rawBody}"))>`

Example:

```bash
TS="$(date +%s)"
BODY='{}'
SIG="$(printf '%s.%s' "$TS" "$BODY" | openssl dgst -sha256 -hmac "$DEPLOY_TOKEN" -hex | sed 's/^.* //')"
curl -X POST "https://<your-site-domain>/api/deploy" \
  -H "content-type: application/json" \
  -H "x-deploy-ts: $TS" \
  -H "x-deploy-signature: sha256=$SIG" \
  --data "$BODY"
```

`/site-admin` 页面里的 Deploy 按钮已使用服务端安全调用，无需手工签名。

## Cloudflare Configuration

`wrangler.toml` defines the `staging` and `production` environments. `npm run build:cf` builds a Worker locally without activating it. `deploy:cf:*` only activates an already-uploaded matching version; it is not the normal release path. Do not run an unannotated `wrangler deploy` for a normal release.

## App Sign-In

Programs outside the browser, such as the iOS app in `apps/site-admin-ios` and
Docs, sign in to `/api/site-admin/*` with an app token:

- `GET /api/site-admin/app-auth/authorize?redirect_uri=http://127.0.0.1:<port>/callback&state=<nonce>`
- `POST /api/site-admin/app-auth/renew` exchanges a valid app token for a new one; see [Keep Docs Signed In](docs/runbooks/calendar-observation-sync.md#keep-docs-signed-in)

The Tauri desktop app that used to live in `apps/workspace` is no longer part of
this repository. Its source is in the Git history, up to commit `a0bd2b23`.

## Site Admin Status

In `/site-admin`, open **Publish**, then **Diagnostics and recovery**. It shows the
running build, where the content is saved, whether the required settings are
present, and whether every menu link leads to a page.

Staging and production record who changed what in Site Admin in their own database; see
`docs/runbooks/site-admin-audit-log.md`.

## UI Regression Snapshots

```bash
npm run snapshot:ui
```

Outputs go to `output/ui-snapshots/<timestamp>/`.

## Script Syntax Check (.mjs)

To prevent CI failures caused by accidentally adding TypeScript syntax to `.mjs` files:

```bash
npm run check:scripts
```

This is also run in GitHub Actions `CI`.

## Search Regression Snapshots (Production)

```bash
CLONE_ORIGIN="https://jinkunchen.com" npm run snapshot:search
```

Outputs go to `output/playwright/search/<timestamp>/`.

## Orig vs Clone Compare Screenshots

```bash
ORIG_ORIGIN="https://jinkunchen.com" CLONE_ORIGIN="http://localhost:3000" npm run snapshot:compare
```

Outputs go to `output/playwright/compare/<timestamp>/` and include:
- `orig__*.png` / `clone__*.png`
- `diff__*.png` (pixel diff image)
- `summary.json` (per-page diff percent + gate result)

Diff gate env vars:

```bash
SNAPSHOT_COMPARE_MAX_DIFF_PERCENT=8 SNAPSHOT_COMPARE_FAIL_ON_DIFF=1 npm run snapshot:compare
```

## UI Smoke Checks

Quick end-to-end checks for critical interactions (nav, mobile menu, toggles, code copy, lightbox, embeds):

```bash
npm run smoke:ui
```

Outputs go to `output/ui-smoke/<timestamp>/` and `output/ui-smoke/latest.json`.

Quick profile (for CI / PR gate):

```bash
SMOKE_UI_QUICK=1 SMOKE_UI_SKIP_BUILD=1 npm run smoke:ui
```

## Production Smoke Checks

Run browser smoke checks directly against production origin:

```bash
npm run smoke:prod
```

Optional overrides:

```bash
SMOKE_PROD_ORIGIN="https://jinkunchen.com" npm run smoke:prod
SMOKE_PROD_QUERY="reasoning" npm run smoke:prod
```

Outputs go to `output/ui-smoke-prod/<timestamp>/` and `output/ui-smoke-prod/latest.json`.

## Production Quality Checks (Sitemap / Canonical / Internal Links)

Run non-UI production checks directly against your deployed origin:

```bash
npm run check:quality:prod
```

Optional overrides:

```bash
QUALITY_PROD_ORIGIN="https://jinkunchen.com" npm run check:quality:prod
QUALITY_PROD_MAX_PAGES=160 QUALITY_PROD_MAX_LINKS_PER_PAGE=50 npm run check:quality:prod
```

Outputs go to `output/quality-prod/<timestamp>/report.json` and `output/quality-prod/latest.json`.

## Accessibility Checks (Axe)

Run automated accessibility checks (WCAG 2A/2AA).

Default behavior:

- discovers routes from `sitemap.xml` + section sitemaps,
- keeps priority routes (`/`, `/blog`, `/publications`),
- then round-robin samples across sections (default max: 12 pages).

Exit code policy: serious/critical issues on priority routes fail the command; sampled routes are report-only unless `A11Y_FAIL_ALL=1`.

```bash
npm run check:a11y
```

Common overrides:

```bash
# CI profile (skip rebuild, run against already-built app)
A11Y_SKIP_BUILD=1 npm run check:a11y

# cap scanned page count
A11Y_MAX_PAGES=16 npm run check:a11y

# force explicit paths (skip sitemap discovery)
A11Y_PATHS="/,/blog,/publications,/works" npm run check:a11y

# fail on all audited pages (default only blocks on priority/core pages)
A11Y_FAIL_ALL=1 npm run check:a11y

# full-site mode (audit all sitemap URLs; all are blocking)
A11Y_FULL_SITE=1 A11Y_FAIL_ALL=1 npm run check:a11y
```

Outputs go to `output/a11y/<timestamp>/report.json` and `output/a11y/latest.json`.

## Performance Budget Checks (LCP / CLS / INP)

Run lab performance budget checks for core pages:

```bash
npm run check:perf
```

Common overrides:

```bash
PERF_PATHS="/,/blog,/publications,/works" npm run check:perf
PERF_BUDGET_LCP_MS=4500 PERF_BUDGET_CLS=0.12 PERF_BUDGET_INP_MS=300 npm run check:perf
PERF_SKIP_BUILD=1 npm run check:perf
```

Outputs go to `output/perf/<timestamp>/report.json` and `output/perf/latest.json`.

CI currently runs with `A11Y_FAIL_ALL=1` (the sampled audited pages are blocking).

## One-Command Verification

Run the full pipeline:

- run UI smoke checks
- run accessibility checks
- generate UI snapshots

```bash
npm run check:ui
```

Set `CHECK_COMPARE=1` to also run `snapshot:compare`.

## GitHub Actions

- `CI`: `npm ci` + `check:scripts` + `build` + `test` + **quick UI smoke** + **full-site axe a11y checks** + **performance budgets**. A second job, `dead-code`, fails when a source file is no longer imported by anything (`npm run check:dead-code`).
- `Production Quality`: every Monday, or manually. Runs Playwright smoke checks + sitemap/canonical/internal-link quality checks on the production origin.

The full UI smoke checks, the screenshot comparison and the search screenshots
have no workflow of their own. Run them on your own machine with `npm run smoke:ui`,
`npm run snapshot:compare` and `npm run snapshot:search`.
