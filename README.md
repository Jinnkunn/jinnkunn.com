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

## Legacy Vercel Upload Scope

Local `vercel deploy` / `vercel --prod` now uses `.vercelignore` to exclude local caches and debug artifacts (for example `.next`, `node_modules`, `output`, `.playwright-cli`, `tests`) to reduce upload size and speed up deploys.

## Content-Backed Site (Super-Like)

This repo can compile a page tree (via the configured content source) into a static Next.js site.

### 1) Create "Site Admin" Page

- Create a page (e.g. `Site Admin`).
- Under it, create child pages (these become site pages, recursive).
- Add a **Code** block (language: `json`) containing site config (legacy/advanced). Example:

```json
{
  "siteName": "Jinkun Chen.",
  "lang": "en",
  "seo": {
    "title": "Jinkun Chen",
    "description": "Personal site.",
    "favicon": "/assets/favicon.png",
    "ogImage": "/assets/profile.png"
  },
  "nav": {
    "top": [
      { "href": "/", "label": "Home" },
      { "href": "/publications", "label": "Publications" }
    ],
    "more": [{ "href": "/blog", "label": "Blog" }]
  },
  "content": {
    "rootPageId": null,
    "homePageId": null,
    "sitemapAutoExclude": {
      "enabled": true,
      "excludeSections": [],
      "maxDepthBySection": { "teaching": 5 }
    }
  }
}
```

#### Optional: Provision Databases (Recommended)

To make the `Site Admin` page feel like a real backend, you can provision 3 inline databases:

- `Site Settings` (site name, SEO, sitemap policy, content root/home page id)
- `Navigation` (top nav + More dropdown)
- `Route Overrides` (optional pageId -> route mapping)

If these databases exist, `npm run sync:notion` will prefer them over the JSON code block.

To auto-create and seed them from the existing JSON config:

```bash
npm run provision:admin
```

### 2) Env Vars (Runtime + Admin)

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

Required for Flags SDK:
- `FLAGS_SECRET` (32-byte base64url secret, e.g. `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`)

Optional:
- `CONTENT_GITHUB_USERS` (allowlist for viewing protected content)
- `DEPLOY_HOOK_URL` + `DEPLOY_TOKEN` (for signed deploy API / Site Admin deploy)
- `SITE_ADMIN_APP_TOKEN_SECRET` (optional dedicated signer for desktop app bearer tokens; falls back to `NEXTAUTH_SECRET`)
- `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_WORKER_NAME` (Cloudflare API deploy mode)
- `SITE_ADMIN_AUDIT_D1_DATABASE_ID` (optional, writes admin save/deploy/conflict audit events to D1)
- `DEPLOY_PROVIDER=cloudflare|vercel|generic` (optional override)
- `VERCEL_DEPLOY_HOOK_URL` (legacy fallback only)
- `GITHUB_APP_PRIVATE_KEY_FILE` (use PEM file path instead of inline `GITHUB_APP_PRIVATE_KEY`)
- `DEPLOY_HOOK_TIMEOUT_MS` (default `10000`)
- `DEPLOY_HOOK_MAX_ATTEMPTS` (default `3`)
- `DEPLOY_HOOK_RETRY_BASE_DELAY_MS` (default `350`)

GitHub Actions (`CI`, `UI Smoke`, `UI Compare`, `Search Snapshots`, `Production Quality`) read:
- `FLAGS_SECRET` from repo/org secret `FLAGS_SECRET`
- `NEXTAUTH_SECRET` from secret `NEXTAUTH_SECRET` (if missing, workflow auto-generates an ephemeral CI-only value)

### 3) Content Sync Mode

```bash
npm run build
```

`prebuild` is controlled by `CONTENT_SYNC_MODE`:

- `stubs` (default): generate minimal `content/generated/*` stubs, no external sync dependency.
- `notion` (legacy): run `npm run sync:notion` (requires `NOTION_TOKEN` + `NOTION_SITE_ADMIN_PAGE_ID`).

Primary content now lives under `content/{posts,pages,home.json,news.json,publications.json,teaching.json,works.json}` and is edited via `/site-admin` (web) or the Tauri workspace app.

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

## Workspace App (Tauri)

Desktop app baseline is in `apps/workspace` and reuses `/api/site-admin/*`:

```bash
npm run workspace:tauri:dev
```

Desktop auth flow endpoint:
- `GET /api/site-admin/app-auth/authorize?redirect_uri=http://127.0.0.1:<port>/callback&state=<nonce>`
- `POST /api/site-admin/app-auth/renew` exchanges a valid app token for a new one; see [Keep Docs Signed In](docs/runbooks/calendar-observation-sync.md#keep-docs-signed-in)

See `apps/workspace/README.md` for setup and scope.

## Site Admin Status

The admin UI includes a quick sanity-check page:

- `/site-admin/status`

It shows key build info, content sync metadata, search index stats, and a best-effort freshness indicator.

Admin save/deploy/conflict audit logging can be enabled with D1 (`SITE_ADMIN_AUDIT_D1_DATABASE_ID`).

## UI Regression Snapshots

```bash
npm run snapshot:ui
```

Outputs go to `output/ui-snapshots/<timestamp>/`.

## Script Syntax Check (.mjs)

To prevent Vercel/GitHub CI failures caused by accidentally adding TypeScript syntax to `.mjs` files:

```bash
npm run check:scripts
```

This is also run in GitHub Actions `CI`.

## Search Regression Snapshots (Production)

```bash
CLONE_ORIGIN="https://your-deployment.vercel.app" npm run snapshot:search
```

Outputs go to `output/playwright/search/<timestamp>/`.

## Orig vs Clone Compare Screenshots

```bash
ORIG_ORIGIN="https://jinkunchen.com" CLONE_ORIGIN="https://your-deployment.vercel.app" npm run snapshot:compare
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

- sync raw HTML from the live site
- audit Notion/Super blocks in use
- run UI smoke checks
- generate UI snapshots

```bash
npm run check:ui
```

To skip syncing (offline / only validate current local content):

```bash
SKIP_SYNC=1 npm run check:ui
```

## GitHub Actions

- `CI`: `npm ci` + `check:scripts` + `build` + `test` + **quick UI smoke** + **full-site axe a11y checks** + **performance budgets**.
- `UI Smoke`: manual only (workflow_dispatch). Runs build + E2E smoke checks against a local dev server.
- `Production Quality`: manual only (workflow_dispatch). Runs Playwright smoke checks + sitemap/canonical/internal-link quality checks on the production origin.
- `UI Compare`: manual, captures screenshots from orig vs clone.
- `Search Snapshots`: manual, captures search overlay screenshots from a deployment.
