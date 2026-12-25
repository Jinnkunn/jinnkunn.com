# AGENTS

## Cloudflare Deploy Guardrails

- `wrangler deploy` does not reliably pick up project `.env` for auth in all contexts.
- If `CLOUDFLARE_API_TOKEN` is stale in the shell env, deploy may fail with:
  - `Authentication error [code: 10000]`
  - even when `.env` has a valid token.

Use one of these patterns before deploy:

```bash
set -a; source .env; set +a
npx wrangler deploy --env production
```

or single-command injection:

```bash
CF_TOKEN=$(sed -n 's/^CLOUDFLARE_API_TOKEN=//p' .env | head -n1)
CF_ACCOUNT=$(sed -n 's/^CLOUDFLARE_ACCOUNT_ID=//p' .env | head -n1)
CLOUDFLARE_API_TOKEN="$CF_TOKEN" CLOUDFLARE_ACCOUNT_ID="$CF_ACCOUNT" npx wrangler deploy --env production
```

## Deployment Semantics Guardrail

- For normal release/promotion, use the guarded release paths:
  - `npm run release:staging`
  - `npm run release:prod:from-staging` (or the `release:prod` form below)
- `deploy:cf:staging` / `deploy:cf:prod` only promote an already-uploaded
  Worker version. Both now refuse a version whose `code=`/`content=`
  annotations do not match the deploying source (`DEPLOY_VERSION_STALE`);
  `ALLOW_STALE_PROD_DEPLOY=1` is the explicit emergency override for
  production.
- These paths annotate deployments with `source=<sha> branch=<name>`.
- Avoid direct `wrangler deploy` without `--message`, because missing source metadata makes `/api/site-admin/status` fall back to `pendingDeploy=null`.
- Push-triggered GitHub deploys are staging-only. `main` pushes must not auto-deploy production.
- Releases are serialized by a per-environment lock in the shared control-plane
  D1 (`release_locks`); a refused start prints the current holder. See
  `docs/runbooks/production-promotion.md` for the escape hatches.
- Production promotion is manual only. Prefer the guarded path in `docs/runbooks/production-promotion.md`:
  - `npm run release:prod:dry-run`
  - explicit approval
  - `CONFIRM_PRODUCTION_DEPLOY=1 CONFIRM_PRODUCTION_SHA=<main-sha> npm run release:prod`
- Content is edited, reviewed and published in the web Site Admin. Staging and
  production keep separate content, and that difference is not release work.
  `npm run db:copy:staging-to-production` replaces production's saved content,
  and `npm run publish:content:prod:from-staging` replaces what it publishes:
  start with a dry run, and set their confirmation variables only after
  explicit approval. See `docs/runbooks/d1-bindings.md` and
  `docs/runbooks/production-promotion.md`.

## Minimum Cloudflare Token Scope (Deploy Path)

- Account:
  - `Workers Scripts: Edit`
  - `D1: Edit` (content dumps, overlay publishes, release locks/history)
  - `Workers Tail: Read` (recommended)
  - `Access: Apps and Policies: Read` (verify:release-runner)
- Zone:
  - `Zone: Read`
  - `Workers Routes: Edit` (if route binding is managed by deploy)

The token needs no R2 permission. Deploying a Worker with an R2 binding
[does not require one](https://developers.cloudflare.com/workers/authorization/workers/#bindings),
and Site Admin uploads media through that binding (`SITE_ASSETS`), not with this
token. Everything in the bucket `jinnkunn` is public at `cdn.jinkunchen.com`, so
keep build output, exports, and backups out of it.

## Quick Verification After Deploy

```bash
curl -sS -o /dev/null -w '%{http_code}\n' https://jinkunchen.com/
curl -sS -o /dev/null -w '%{http_code}\n' https://jinkunchen.com/blog
curl -sS -o /dev/null -w '%{http_code}\n' https://jinkunchen.com/api/site-admin/status
npm run verify:staging:authenticated
```

- Expected:
  - `/` -> `200`
  - `/blog` -> `200`
  - `/api/site-admin/status` -> `401` when unauthenticated

## Workers Plan and CPU Limits

- The account is on **Workers Paid**. On 2026-12-20 `wrangler d1 time-travel info`
  accepted a restore point 27 days back and refused one 32 days back. That
  matches the paid plan's 30-day window; Workers Free keeps 7 days.
- Workers Paid allows 30 seconds of CPU time per HTTP request by default, and
  `[limits] cpu_ms` can raise that to at most `300000` (5 minutes). `wrangler.toml`
  sets no `[limits]`, so this repo leaves the default in place. See
  [Cloudflare's limits](https://developers.cloudflare.com/workers/platform/limits/#cpu-time).
- The 10 ms cap of Workers Free no longer applies. Treat a Cloudflare `1102`
  (`Worker exceeded resource limits`) as a fault, not as normal traffic variance:
  find the route and the work behind it before changing the limit.

## Static Shell for Public Pages

Public pages are served as prerendered HTML without running the Next.js runtime.
This started as a workaround for the Workers Free CPU cap. It is still the normal
path for public pages, and it is what keeps saved drafts out of them.

- `cloudflare/worker-entry.mjs` is the Worker entrypoint. For `GET` and `HEAD`
  requests to public pages it looks for prerendered HTML first.
- Staging and production set `STATIC_SHELL_OVERLAY=1`. The HTML then comes from the
  publication in D1 that is active for the running Worker version, with headers
  `x-static-shell: 1`, `x-static-overlay: 1`, and `x-publication-snapshot`.
  - A page the publication leaves out returns `404` if the build still has it. The
    older bundled copy is never served in its place.
  - If the publication cannot be read, public pages return `503`.
  - A publication holds HTML only, so the data requests of in-site navigation
    (`RSC: 1`) get `409`, and Next then loads the whole page. Public components
    link with a plain `<a>`, not `next/link`, to avoid such requests.
- Without that setting, the HTML comes from the build's own `/__static/*` assets
  through `env.ASSETS.fetch()`, with header `x-static-shell: 1`.
- A public page answers `GET` and `HEAD` only. The Worker answers any other
  method with `405`, before the Next.js runtime sees the request.
- `/cv` has no HTML. The Worker reads the CV file chosen in Settings from the same
  publication, applies the access rules, and redirects to it. See
  `docs/runbooks/media-assets-r2.md`.
- `/share/<page>.jpg` is the picture other sites show for a link to an article or a
  paper. The HTML export draws it from the page's `og:image:alt`
  (`scripts/build/share-pictures.mjs`), and the publication stores it with the page.
  Where a picture is missing, the Worker redirects to the portrait.
- An address without a page may belong to a page or post that was renamed. The
  Worker then looks in the table of renames that Site Admin saves
  (`redirects.json`) and answers `308` to the address where the publication has
  that page, or where a GitHub rule covers it. That table is the only saved
  content that public pages depend on without a publication.
- The OpenNext runtime handles the rest: pages with no prerendered HTML, pages
  behind GitHub sign-in, and the API.
- Staging (`STAGING_GATE=1`) is private, so that what is published there stays
  unseen until it is published on production. The Worker asks for the sign-in
  itself, before it reads anything. A request without the session of a site admin
  gets `401` at `/api/*` and a redirect to `/api/auth/signin` everywhere else, both
  `private, no-store`, whatever the address would serve.
  - Only the addresses of `isOpenOnStaging` in `cloudflare/worker-entry-guards.mjs`
    answer without a session: `/api/auth/*`, `/api/site-admin/*` (each route checks
    its own caller), `/api/site-auth`, `/api/deploy`, `/robots.txt`, and the icon and
    manifest files. A script or an app that reads anything else on staging has to
    send the session cookie (`scripts/_lib/site-admin-auth-cookie.mjs`).
  - It is a list of what is open, not of what is closed: Next.js decodes an address
    before it picks the route, so `/%61pi/search` is the search.
  - Files of the build (`/_next/static/*`, `/assets/*`, the icons) are served by
    Cloudflare's asset server before the Worker runs, on staging as on production,
    so they need no session.
- Every answer from staging carries `x-robots-tag: noindex, nofollow`, which keeps
  its address out of search results.
- `scripts/build/export-static-shell-assets.mjs` exports the HTML from the Next build
  output. Both `npm run build:cf` and content publishing run it.

### Operational Notes

- Admin and API paths are still served by OpenNext runtime.
- If adding new public routes, ensure they are present in `.next/server/app/*.html` so export can include them.

## Next 16 `proxy.ts` Compatibility (Current Blocker)

- Next.js 16 recommends replacing `middleware.ts` with `proxy.ts`.
- In current stack (`next@16.1.6` + `@opennextjs/cloudflare@1.19.3`), moving to `proxy.ts` breaks Cloudflare build with:
  - `ERROR Node.js middleware is not currently supported. Consider switching to Edge Middleware.`
- `proxy.ts` is currently Node-only in Next 16, so it cannot be forced to Edge runtime.
- Keep runtime gating logic in `middleware.ts` for now, even with deprecation warning, until OpenNext adds Node middleware/proxy support.

### Practical Rule

- Do **not** migrate `middleware.ts` to `proxy.ts` in this repo yet.
- If trying future upgrades, validate with:

```bash
npm run build
npm run build:cf
```
