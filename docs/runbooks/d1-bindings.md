# D1 Bindings Runbook

## TL;DR

- **Staging D1 is the Draft content source** used to preview edits before a
  code or content promotion.
- **Production D1 is the Live content source.** Content saved in the
  production Site Admin remains authoritative and is published through the
  production static overlay without a Worker rebuild.
- Production code promotion builds the verified code against production's
  last **published** snapshot. It never reads or copies either Draft table.
  It verifies a versioned overlay before activating the new Worker.
- **We don't delete production D1** — leaving it bound costs $0 and
  removing the binding would break Live editing and overlay publishing.

## Why two D1s if only one matters

Cloudflare Workers bind a D1 per `[env.<name>]` block in `wrangler.toml`.
Production worker has its own binding (`SITE_ADMIN_DB`) pointing at a
*production* D1 instance. Staging and production are intentionally separate:
staging supports draft review, while production stores production-authored
content and the static-shell overlay currently served to visitors.

The `2026-04-29` Calendar nav incident exposed the gap:

1. Operator added a Calendar nav item via the workspace → staging D1.
2. Promote-to-Production button dispatched `release-production`.
3. Workflow ran with `SITE_ADMIN_DB_ENV: ${{ env.TARGET_ENV }}` →
   `SITE_ADMIN_DB_ENV=production` → prebuild dumped *production* D1.
4. Production D1 was a 1.3 KB snapshot from before Calendar nav existed.
5. The dump overwrote git's up-to-date `content/filesystem/site-config.json`
   in the worker bundle.
6. Production worker shipped without the new nav, even though its code
   SHA was correct.

The earlier fix pinned the staging content environment for both targets.
The current release path supersedes it: the code is verified in staging,
but each environment uses only its own already-published sources.

## Guardrails

- `scripts/release/release-cloudflare.mjs` pins the destination's Live
  sources and disables draft synchronization during candidate builds.
- The release script records a post-build `content=` snapshot hash in Worker
  metadata. This is what lets production preflight detect content-only edits
  even when `code=` is unchanged.
- The staging build that a CLI release keeps in `.cache/release/build/` is
  useful for inspection, not as the source of production content. Production
  builds its own candidate.
- The fallback workflow uses the same guarded CLI entrypoints.
- `.github/workflows/snapshot-staging-d1.yml` is manual-only. Dispatch it
  when staging D1 needs a git recovery/audit snapshot; the weekday
  schedule stays disabled to avoid routine Actions minutes.
- `.github/workflows/post-deploy-visual-check.yml` runs on every
  successful release-from-dispatch run and Playwright-compares
  staging.jinkunchen.com to jinkunchen.com — catches a class of "deploy
  succeeded but the result looks wrong" failures the dispatch path's
  CI checks no longer cover.

## Production D1 safety boundary

Production Site Admin writes directly to production D1. Normal code promotion
preserves those rows and the independent Live snapshot. Only an explicit
content publication changes what visitors read.

### Copying saved content between environments

`npm run db:copy:staging-to-production` makes production's saved content match
staging's: it overwrites the files that differ and deletes the files staging
does not have. Use it only for deliberate recovery or migration. The promotion
script never calls it.

Content is now written in production, so staging is usually the older side.
Start with a dry run. It writes nothing and lists every file that would be
added, overwritten, or deleted. For each overwritten file it shows both save
times and which side is newer:

```bash
npm run db:copy:staging-to-production -- --dry-run
```

The other direction uses the same script and the same checks. It has no npm
script:

```bash
node scripts/content/copy-content-db.mjs --source-env=production --target-env=staging --dry-run
```

A real run also prints the list. It then stops without writing anything if:

- the target's copy of a file is newer than the source's;
- two copies differ and their save times do not show which is newer; or
- a file exists only in the target and would be deleted.

If the list is what you intend, run the same command again with both variables.
The plan id is printed with the list. It changes when any listed file changes,
so an edit saved after your review needs a new look:

```bash
CONFIRM_CONTENT_OVERWRITE=1 CONFIRM_CONTENT_PLAN=<plan-id> npm run db:copy:staging-to-production
```

Set them for that one command. Values in `.env` are ignored. Overwriting
production needs the same explicit approval as a production release.

`--only=<path>` limits the copy to that file, for example `--only=now.json`. It
never deletes anything, and the same check applies to the file it names.
`--json` prints the plan and the result as one JSON document.

A copy changes saved drafts only. Visitors see the result after a publication in
the target environment. Replacing what production already publishes is a separate
command with the same kind of check; see
[Production Promotion](./production-promotion.md#replacing-productions-content-with-stagings).

Before changing `content_files`, the script stores every version it is about to
replace or delete in the target's `content_files_history`. If that fails, it
stops with `content_files` unchanged. To put an old version back:

- Home, Now, announcements, collections, posts, and pages that still exist: click
  **Restore** in the editor's version list (**Version history** for Home, Now,
  and announcements, **Inspector → Version history** for the others). A row stands for
  one edit and restores its last save; open the row for the saves before that.
  **Show older versions** loads more. A version of the announcements holds all of
  them, so an earlier one also brings back a deleted announcement.
- Deleted posts and pages: open **Posts** or **Pages** in Site Admin, click
  **Deleted posts** or **Deleted pages**, then **Restore**.
- Everything else, such as settings and access rules: list the stored versions,
  then restore one by its `id`. The latest replaced version is normally first;
  check that `saved_utc` matches the time the copy printed. Both commands below
  use production; the second one writes to it.

```bash
npx wrangler d1 execute SITE_ADMIN_DB --env=production --remote --command "
  SELECT id, datetime(updated_at / 1000, 'unixepoch') AS saved_utc, size, sha
    FROM content_files_history
   WHERE rel_path = '<path>' ORDER BY id DESC LIMIT 10"
```

```bash
npx wrangler d1 execute SITE_ADMIN_DB --env=production --remote --command "
  INSERT OR REPLACE INTO content_files
    (rel_path, body, is_binary, sha, size, updated_at, updated_by)
  SELECT rel_path, body, is_binary, sha, size, updated_at, updated_by
    FROM content_files_history WHERE id = <id>"
```

## Published content (static overlay)

`scripts/content/publish-content.mjs` writes generated public HTML into the
target's D1:

- staging: `npm run publish:content:staging`
- production: `npm run publish:content:prod`

With `STATIC_SHELL_OVERLAY=1`, the Worker serves public pages from there and
never falls back to an older copy in its own build. Article, page, and news
changes can go live without a new Worker version. The script refuses to publish
HTML that references a `/_next/static/*` file which is neither part of the
publication nor already live, which keeps content publishing from accidentally
shipping code or CSS changes. A publication also has the scripts that its pages
load on demand, such as the one behind the BibTeX buttons. The HTML does not
name them, and the running Worker may only have them under other names.

Each Worker version has its own published content, in three tables:

- `static_shell_overlay_versions` stores complete generations: the pages, the
  access rules, the search index, and the published sources they were built
  from. A generation does not change after it is stored.
- `static_shell_overlay_active` has one row per Worker version. It names the
  generation that version serves and the one before it.
- `static_shell_overlay_snapshots` lists the generations with their time and
  source commit.

A content publication stores a new generation, checks it, and then points the
running Worker version at it. If the public site fails verification afterwards,
the previous generation is put back. A content rollback switches to an earlier
generation of the same Worker build and refuses any other.

A full Worker release does not clear anything. It prepares a generation for the
new Worker version from what the target already publishes, before that version
goes live. The previous version keeps its own, so rolling back the Worker also
brings back the content it served. See
[Production Promotion](./production-promotion.md#code-release-and-live-content).

Cleanup keeps the current Worker version, the five most recent others with the
generations they need, and the ten newest generations.

`static_shell_overlays` is the older table, with a single copy per environment.
The scripts use it only for a Worker whose deployment message has no
`overlay=versioned`. The `:clear` commands work only there; they refuse to clear
versioned content.

## Operator commands

| Goal | Command |
| --- | --- |
| Show what's edited in staging D1 vs. git | `npm run db:diff:staging` |
| Same, machine-readable | `npm run db:diff:staging:json` |
| List what replacing production's saved content with staging's would change (recovery only) | `npm run db:copy:staging-to-production -- --dry-run` |
| List what replacing production's published content with staging's would change (recovery only) | `npm run publish:content:prod:from-staging:dry-run` |
| Force a fresh git snapshot of staging D1 | dispatch `Snapshot staging D1 to git` workflow |
| Publish content-only staging HTML without Worker deploy | `npm run publish:content:staging` |
| Publish production D1 content to production static overlay without Worker deploy | `npm run publish:content:prod` |
| Roll back staging content overlay | `npm run publish:content:staging:rollback` |
| Roll back production content overlay | `npm run publish:content:prod:rollback` |
| Clear staging content overlay (refused for versioned content) | `npm run publish:content:staging:clear` |
| List staging content overlay snapshots | `npm run publish:content:staging:snapshots` |
| Show last 10 production deploys | `npm run snapshot:prod:list` |
| Back up production's database and media to a private folder | `npm run backup:prod -- --dir=<folder>` |
| Inspect production D1 directly (rare) | `npx wrangler d1 execute SITE_ADMIN_DB --env=production --remote --command "..."` |

## What the git copy leaves out

This repository is public, so anything exported into `content/` is published.
`scripts/content/dump-content-from-db.mjs` therefore:

- leaves out every page covered by a rule in `filesystem/protected-routes.json`,
  and removes an earlier copy if the page became protected later;
- writes that rules file as `[]`, because it holds password verifiers and the
  build imports it;
- stops if the rules are missing or unreadable.

`--include-protected` keeps everything. Publishing and publication checks use it
for their throwaway snapshots, and it refuses any target git could track.

`publish:content:staging:sync-git` publishes the git copy itself, so it is
refused while staging has any access rule. `release:staging:sync-git` still works
as a backup: it commits the filtered copy and releases published content.

Protected pages and access rules therefore exist only in D1. Restore them with
D1 Time Travel or from a [private backup](./production-backup.md), not from git.

## See also

- `docs/runbooks/production-promotion.md` — the full promote flow
- `docs/runbooks/production-backup.md` — the weekly backup, and how to restore from it
- `docs/runbooks/owner-alerts.md` — the emails about background jobs that stopped
- `lib/server/promote-to-production-service.ts` — Cloudflare preflight +
  GitHub fallback URL service behind `/api/site-admin/promote-to-production`
- `scripts/content/dump-content-from-db.mjs` — the dump script (with `--diff-only`)
- `tests/release/release-from-dispatch-contract.test.mjs` — workflow guardrails
