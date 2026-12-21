# Media Assets on R2

## Decision

User-managed media should not be committed into the website source tree or
bundled into the Cloudflare Worker build. Use R2 as the canonical media store
and serve production media from `https://cdn.jinkunchen.com`.

Keep small, stable application assets in `public/` only when they are part of
the shell itself, such as favicon files, very small UI icons, and compatibility
CSS assets that must ship with a release.

## Current State

The public bundle currently contains only shell and compatibility asset
classes:

- The former `public/notion-assets/*.png` images have been migrated to
  `https://cdn.jinkunchen.com/notion-assets/...` and removed from the build
  bundle.
- `public/assets/profile.png`, `public/assets/logo.png`, and
  `public/assets/favicon.png` are small compatibility assets used by the
  classic public site, metadata, and favicon routes.
- `public/web_image/*.svg` contains small link/profile icons and seal assets
  used by the classic Notion-style pages.
- Blog post figures already mostly use `https://cdn.jinkunchen.com/blog/...`.
- Site Admin uploads write to the `SITE_ASSETS` R2 binding when running on
  Cloudflare and return `https://cdn.jinkunchen.com/uploads/...` URLs.
- Site Admin takes images up to 5 MB and PDFs up to 20 MB.
- Local development and tests fall back to the GitHub-compatible content store
  under `public/uploads/<yyyy>/<mm>/<hash>.<ext>`.
- `wrangler.toml` binds `SITE_ASSETS` to the existing `jinnkunn` bucket for
  both staging and production.

The older media bucket/domain is:

- R2 bucket: `jinnkunn`
- Public custom domain: `https://cdn.jinkunchen.com`

Observed on 2026-04-25:

- The `jinnkunn` bucket exists and contains 68 objects / 27.5 MB.
- `cdn.jinkunchen.com` is connected to the bucket, enabled, and has active
  ownership/TLS status.
- Public `r2.dev` access is disabled.
- Existing blog media such as
  `https://cdn.jinkunchen.com/blog/1/axiom_comparison.png` returns `200`.
- Migrated Notion assets under
  `https://cdn.jinkunchen.com/notion-assets/...` return `200` and include
  `cache-control: public, max-age=31536000, immutable`.
- The cache rule `R2 media cache for cdn.jinkunchen.com` should be present in
  the `http_request_cache_settings` phase. It marks the CDN host eligible for
  cache and sets one-year edge/browser TTLs for immutable media URLs.

## Target Architecture

Use content JSON/MDX as source of truth for text and references, but keep media
bytes out of Git:

```mermaid
flowchart LR
  A["Tauri Site Admin"] --> B["/api/site-admin/assets"]
  B --> C["R2 bucket: jinnkunn"]
  C --> D["cdn.jinkunchen.com"]
  B --> E["content JSON/MDX stores CDN URL"]
  E --> F["Cloudflare Worker public pages"]
  F --> D
```

Recommended URL shape:

- `https://cdn.jinkunchen.com/uploads/<yyyy>/<mm>/<sha256>.<ext>` for Site
  Admin uploads.
- `https://cdn.jinkunchen.com/notion-assets/<stable-id>.<ext>` for migrated
  Notion assets.
- `https://cdn.jinkunchen.com/blog/<post-id>/<filename>` for blog figures.

Use immutable object names based on a content hash whenever possible. This
lets the CDN cache aggressively without needing purges for normal updates.

## PDFs and the `/cv` Address

Site Admin → Media takes PDFs such as a CV, a paper, or slides. The server
checks that the file starts with a PDF header, whatever type the browser
reports. Like everything in this bucket, an uploaded PDF is public to anyone
with its link.

The 20 MB limit is `MAX_PDF_BYTES` in `lib/shared/pdf-assets.ts`. Raise
`proxyClientMaxBodySize` in `next.config.mjs` with it, because Next.js cuts
longer request bodies off without an error.

`/cv` always leads to the current CV:

1. Upload the PDF in Media.
2. Choose it under Settings → Site and SEO → CV, and save.
3. Publish. Until then the choice is a draft and `/cv` does not change.

To replace the CV, upload the new version and choose it the same way. The file
gets a new URL, and links to `/cv` keep working because the redirect is a `302`
with `cache-control: no-store`. While no file is chosen, `/cv` is a `404`.

- The choice is stored as `cvUrl` in `filesystem/site-config.json`.
- `cloudflare/worker-entry.mjs` answers `/cv` from the active publication, after
  applying the page access rules. `app/cv/page.ts` answers in local servers,
  behind GitHub sign-in, and when no file is chosen.
- An access rule on `/cv` protects the redirect. The PDF stays public at its own
  URL.
- Site Admin refuses to create a page at `/cv`.

## Why R2 Is Better Here

- Media updates should not require a website rebuild or deployment.
- Worker bundles stay smaller and deploy faster.
- Public page requests avoid unnecessary Worker CPU on media delivery.
- The existing `cdn.jinkunchen.com` custom domain can use Cloudflare cache in
  front of R2.
- R2 has no internet egress charge, so direct media delivery is a good fit for
  public images and downloadable assets.

## Backup

R2 keeps nothing that is deleted. The weekly backup of production copies every file
in the bucket to a private folder; see
[Production Backup](./production-backup.md#one-image) for how to put one back.

## Migration Plan

1. Confirm the old `jinnkunn` bucket is still connected to
   `cdn.jinkunchen.com` and that `r2.dev` public access is disabled for
   production.
2. Add explicit media configuration:
   - `MEDIA_BUCKET=jinnkunn`
   - `MEDIA_PUBLIC_BASE_URL=https://cdn.jinkunchen.com`
   - local/S3-compatible credentials for migration scripts
   - Worker binding or S3 API credentials for authenticated Site Admin uploads
3. Add a Cloudflare cache rule for `cdn.jinkunchen.com/*`:
   - cache eligible media by default
   - use long browser/edge TTLs for content-hash URLs
   - keep purge paths available for any legacy mutable URLs
4. Remove migrated user media from `public/` once content references use CDN
   URLs.
5. Add a migration script for any future local media that appears under
   `public/notion-assets/*` or `public/uploads/*`.
6. Update smoke checks:
   - asset upload returns `https://cdn.jinkunchen.com/uploads/...`
   - content validators allow the CDN host
   - staging authenticated QA verifies the homepage and bio images load

## Verification

Run the staging upload smoke after each media/backend release:

```bash
npm run smoke:site-admin:assets:staging
```

Expected:

- `uploadedUrl` starts with `https://cdn.jinkunchen.com/uploads/`.
- CDN `HEAD` returns `200`.
- `cacheControl` includes `max-age=31536000` and `immutable`.
- The temporary R2 object is deleted before the script exits.

Manage the CDN cache rule with:

```bash
npm run cf:media-cache:dry-run
npm run cf:media-cache:apply
```

The rule is intentionally scoped to `http.host eq "cdn.jinkunchen.com"`.
The Cloudflare token used for these commands must be able to read the zone and
edit zone rulesets/cache rules. If dry-run fails with an authentication error
while normal Worker deploys still work, the deploy token is too narrow for
cache-rule management.

If a smoke run ever returns `/uploads/...`, the Worker did not see the
`SITE_ASSETS` R2 binding and fell back to the Git/content-store backend. Fix the
binding path before publishing more editor changes, then remove any accidental
fallback files from the staging content branch.

## Do Not

- Do not route public media through the Worker unless authentication or
  transformation is required.
- Do not store new Site Admin uploads under `public/uploads` after the R2
  backend lands.
- Do not make `r2.dev` the production URL. Use the custom domain.
- Do not overwrite mutable CDN object paths for edited images; write a new
  content-hash object and update the content reference.

## References

- Cloudflare R2 public buckets and custom domains:
  `https://developers.cloudflare.com/r2/data-access/public-buckets/`
- Cloudflare R2 pricing and egress model:
  `https://developers.cloudflare.com/r2/pricing/`
- Cloudflare R2 overview:
  `https://developers.cloudflare.com/r2/`
