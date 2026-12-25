# Content Draft/Live Runbook

Code and content have separate release paths:

- Each environment's D1 is its saved-content workspace. Saving there does not publish.
- The public site serves a published static overlay. The code build's own static shell is used only when the overlay is turned off; it never stands in for a page the publication leaves out.
- Git is the code source of truth and a backup/export target for content, not the daily content editing path.

## Daily Content Flow

1. Edit content in Site Admin, iOS, Tauri, or MCP.
2. Save writes a draft to the active environment's D1. Home, Now, announcements, documents, collections, moves, deletions, and history restores all follow this rule.
3. In the web console, choose **Publish…**. In an editor it saves what is open first, and starts with that document or collection entry. On the **Publish** tab it starts with everything that is saved, including saves from other sessions. The title of the window names the site it goes to. Confirm only after checking the scope and affected routes.
4. The review SHA is checked both before queueing and after the runner dumps D1. A changed snapshot must be reviewed again; newer drafts saved during the build remain pending.

The browser console autosaves Home, Now, announcements, posts, pages, and collections to drafts. A recovery copy is kept on the current device and is scoped to the signed-in author. Failed saves pause until a retry or network reconnection. Restoring a copy based on an older server version requires explicit review and a manual save; it never silently replaces the server draft. Now current-status edits update one history row rather than recording every autosave as a new update.

Every save, move, and deletion in D1 keeps the text it replaces in `content_files_history`, in the same transaction. Editors list earlier versions under **Version history** (Home, Now, announcements) or **Inspector → Version history** (posts, pages, collections). Saves by the same author with pauses of up to 30 minutes are one edit and share a row, so the version before an edit is the next row down. A row compares and restores the last save of its edit, and opens to show every save. **Deleted posts** and **Deleted pages** above the content lists bring a deleted document back to its old address as a draft. Settings, access rules, and page order have no version list; see [D1 Bindings](./d1-bindings.md#copying-saved-content-between-environments). Uploaded files are not versioned.

Publication review shows collection additions/removals, field changes, and links to affected public routes. Of a long text it shows only the lines that changed. Full JSON/MDX remains available under **Advanced source comparison**. A page or post that is hidden stays hidden after publishing: the window says so and offers **Make it visible**. A single News, Teaching, Works, or Publications entry, or an independent document edit, can publish by replacing only that change in the Live baseline. Other saved drafts stay untouched. If the selection is no longer eligible, the editor does not switch to all changes. Collection moves, removals, and dependent edits need deliberate group review; page moves and routing changes need the all-changes review. Older Teaching/Works collections must first publish their stable entry IDs before inserting rows independently. For News, every entry in the saved draft needs an ID. A successful job shows **Published.** only after the runner verifies the serving snapshot. Restart the release runner on the upgraded code before the first scoped publication.

For a saved page or post, open **Inspector → Access** to set who can open it. **Save access** saves the route rule as a draft. **Publish…** opens the review with the affected paths and password updates under **Page access**. Publishing the reviewed snapshot makes the password prompt available to visitors. GitHub sign-in changes also require a Worker release.

Content lists use the review's inventory for their badges: **Not yet published**, **Hidden**, and the number of issues. A row without a badge is published and fine. The number on the **Publish** tab counts what is not published yet, and that tab lists it. **Changed in the last 30 days** means the last 30 days of storage write timestamps, never a post's publication date. Filtering Pages preserves contextual ancestors and their human titles. Pins are device-local preferences scoped to the signed-in author; they do not modify content or publish anything.

Invalid documents remain visible in the inventory even if their normal metadata cannot be parsed. Their authenticated `?raw=1` read keeps the original source and version available for repair. Source-only repairs keep local recovery but require explicit Save; normal version checks still apply. Collection list problems and field errors use the same framework-free validation models.

Page preview uses the current editor source and a published site-context snapshot. It includes the matching announcement and monochrome setting, plus explicit desktop/mobile and light/dark controls. An announcement preview substitutes the unsaved announcement without changing its saved status. Preview is script-free; unsupported MDX is labeled approximate, failed refreshes keep the previous preview, and closing restores editor scroll/focus. No preview queues publication.

Blog posts with at least 600 words and three H2/H3 headings expose an inline collapsible outline. Targets come from the compiled heading IDs, not a second Markdown slugger. The existing anchor behavior handles keyboard focus and reduced motion; the active section follows scrolling, including the last section near the page bottom.

For an explicitly authorized CLI publication to staging:

```bash
npm run publish:content:staging
```

Routine production content edits do not need a staging code release. Publish production D1 to the production static overlay with:

```bash
npm run publish:content:prod
```

Use this only when intentionally replacing everything production publishes with verified staging content, rather than publishing production's own saved drafts:

```bash
npm run publish:content:prod:from-staging:dry-run
npm run publish:content:prod:from-staging
```

Both list the pages that would change. The real run refuses while production may be newer, or has pages staging lacks, unless you confirm that exact list; see [Production Promotion](./production-promotion.md#replacing-productions-content-with-stagings).

This path should not create git commits and should not dirty the repository. It builds any temporary static shell overlay from an ignored release snapshot under `.cache/release`.

## Validation and QA

Incomplete titles, dates and bodies can be saved as drafts without replacement text or an invented date. Malformed frontmatter and unsafe image references remain save errors. Publication checks the exact candidate: a scoped candidate combines Live with the selected edit, so an unrelated incomplete draft does not block it. The API and runner repeat the check and refuse stale reviews. Formulas that KaTeX cannot read never block it: the review lists them under **Worth checking**, and those in hidden drafts with the other draft warnings.

Page preview shares the public article/page presenters, including metadata, breadcrumbs, headings and neighbouring posts. It reads reusable blocks from the published snapshot, replacing only the explicitly previewed collection. MDX previews accept literal data, not executable JavaScript. Unsupported content is labeled approximate.

- `npm run smoke:site-admin:write:local` runs an isolated in-memory SQLite database through the real D1 adapter, document repository and release queue. It covers conflicts, validation, failed-runner retry and HTML/search snapshots without network access.
- Use Node 22 (`.nvmrc`). `npm run verify:release:local` builds and exercises the real Worker and middleware with a temporary D1, including protected routes, failure rollback, and announcement time boundaries. `-- --skip-build` reuses an already-built Worker. This never uploads or deploys.
- `npm run dev` generates local indexes without pulling remote content. It keeps development output in `.next-local`, separate from Worker builds. If an older build left a Worker-only middleware patch inside `node_modules/next`, reinstall the locked dependencies with `npm ci` before starting.
- `npm run smoke:site-admin:write:staging` checks staging readiness without writing.
- `npm run smoke:site-admin:write:staging:execute` requires an explicitly authorized staging test window. It refuses any pre-existing pending drafts or active release, creates one uniquely named test post, verifies publication/search and removes it using its own version token. If another session edits or an uncertain runner remains active, it stops instead of publishing unrelated content or deleting another version. Inspect the reported post/job before retrying.
- Production is not a permitted write-smoke target. Ordinary production releases continue through the guarded manual paths.
- `node scripts/content/validate-publication.mjs --env=staging` (or `production`) dumps into a temporary directory and validates without writing remote content. `--root=.` validates the local snapshot.

## Published Content Reads

Public routes such as `/`, `/blog`, `/publications`, `/news`, `/works`, `/teaching`, `/bio`, and `/pages/*` use prerendered HTML. They do not read unreviewed drafts on each visit. Serving them does not run the Next.js runtime.

- `/api/public/now` reads only the published `now.json` source, not the saved draft.
- `/api/search` reads the search index attached to the same private publication-baseline row. Its `x-publication-snapshot` header is checked after content publication. Hidden/protected/removed routes cannot return via an old route manifest. An overlay with a missing or mismatched search snapshot fails explicitly rather than silently serving stale results; use the guarded code release and republish content when upgrading an older overlay.
- The legacy `publish:now:prod:from-staging` command copies only the saved Now draft; follow it with a production publication review. It no longer changes the public feed merely by copying D1. It refuses to replace a newer production Now draft unless you confirm the overwrite; see [D1 Bindings](./d1-bindings.md#copying-saved-content-between-environments).
- The private `/__admin/publication-baseline.json` is part of each immutable generation. The Worker returns 404 for that path. One per-Worker pointer chooses HTML, the access policy, and the search snapshot together.
- Publications is the first versioned JSON collection. The logical `components/publications.mdx` key remains stable; existing MDX is read without writing it. A Publications save stores JSON v1 and projects MDX back to older clients. Verify legacy conversion with `node --test tests/content/publications-document.test.mjs` before rollout. If reverting to a Worker that predates JSON v1, leave Publications drafts untouched until the new reader is restored.
- Every paper on a public `/publications` has a page of its own at `/publications/<address>`, built from its entry when content is published. The address comes from the title. When a published paper gets a new title, or an earlier version of the list is restored, saving stores the current address in the entry's `slug` field, so existing links keep working. A published page under `publications/` that has the paper's title or address supplies the text and keeps its own address. `lib/publications/paper-pages.ts` holds these rules for the pages, search, and `/sitemap-publications.xml`.
- The page of a paper shows the entry's abstract above any text written by hand, so leave the abstract out of that text. An abstract is plain text: a blank line starts a paragraph, formulas stand in dollar signs, and web addresses become links. Looking up a paper fills it in when arXiv or Crossref has it. Slides, poster and video have their own link fields in the entry, and their links appear on the page and in the list.
- `/sitemap-pages.xml`, `/sitemap-blog.xml`, `/sitemap-teaching.xml` and `/sitemap-publications.xml` list the pages of the active publication, read from the same private publication-baseline row as search. A page is listed as soon as it is published and leaves the list as soon as it is taken down, with no code release; `cache-control` still lets a client keep the copy it has for an hour. The page access rules and the sitemap settings that apply are the published ones. Each answer names its publication in `x-publication-snapshot`. If the active publication cannot be read, these sitemaps answer with an error, as search does: the list compiled into the Worker dates from the last release and may name pages that have since been taken down or put behind a password. Local development and `next start` have no publication and list the pages of the build.
- The `/sitemap` page is prerendered like any other public page, so every publication stores its own copy, built from that publication's pages.
- A sitemap dates a page by when its published text was saved, or by the date in its own header. Publishing content and releasing code both read those save times from the database before they build, and store each page's date with the publication (`sitemap` in the publication-baseline row), so neither makes every page look changed. A page with no date on record is listed without one: `/calendar` and `/sitemap`, a page whose text, or the text of a list shown on it, was never saved in that database, and every page of a publication whose record has no `sitemap` (made before dates were stored, or published by hand with `--skip-build` or from a checkout). `/blog` carries the date of its newest post. Publishing from staging to production reads the save times on staging, where the text was written.
- Scheduled announcements switch at their published start/end times without a new build. The time-bound endpoint returns only the currently active announcement; drafts and future announcement bodies are not returned by it. Date-only values use Halifax time. Monochrome has an independent schedule.

Calendar observations and security/access controls retain their dedicated runtime behavior; they are not ordinary publication drafts. Preview rendering is read-only and does not publish or execute client-only blocks.

## Code Release Flow

Use code release only when code, styles, components, build config, or runtime behavior changed:

```bash
npm run release:staging
npm run release:prod:from-staging
```

Code release builds from the destination's last verified published snapshot, not its draft D1 tables or another environment. It prepares the new version's overlay before activating that Worker.

## Backup D1 Content to Git

Only use this when intentionally exporting Draft content into git for backup/review:

```bash
npm run release:staging:sync-git
```

or, for content overlay publishing (refused while staging has password-protected
pages, which the git copy leaves out; see `d1-bindings.md`):

```bash
npm run publish:content:staging:sync-git
```

These commands may create and push content commits. They are recovery/backup tools, not the default publishing path.
