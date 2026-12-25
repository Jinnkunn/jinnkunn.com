# Site Admin Audit Log

## Purpose

Keep a record of who changed what in Site Admin, so a change can be traced
after the Worker's own logs (7 days) are gone:

- saving, moving and deleting posts, pages and the lists (News, Teaching, …)
- uploads and deletions in Media
- settings, redirects and access rules
- publishing and release jobs
- sign-ins of the desktop app, and requests that were refused
- calendar syncs

An event holds the time, the signed-in account, the action, the result and the
address or name that was changed. It never holds the content itself, a
password or a token.

## Where the events are

On staging and production every event is a row of `site_admin_audit_logs` in
that environment's own database (the `SITE_ADMIN_DB` binding), next to the
content. Nothing has to be set up:

- The first event creates the table. `migrations/016_site_admin_audit_logs.sql`
  describes the same table for `npm run db:migrate`.
- Rows older than 365 days are removed. A Worker does that with its first event
  and then once a day at most.
- The production backup copies the table with the rest of the database.

Outside a Worker (local development, tests) the events are appended to
`content/generated/site-admin-audit.log.jsonl`.

Events from before this table existed were never stored. Until 2026-12-24 the
log needed three settings that neither environment had, so each event only
left an `audit event dropped` line in the Worker's log.

## When an event is lost

A Worker cannot write a file. If its database write fails, the event is not
stored, and the request that caused it still succeeds. The Worker's log then
has an error with `source: "site-admin-audit"` and a message that starts with
`audit event dropped`. To find one, open **Observability** of the Worker in the
Cloudflare dashboard and search for `audit event dropped`. The log keeps 7 days.

## Table

| Column | What it holds |
| --- | --- |
| `id` | counts up; the newest row has the highest |
| `at` | time of the request, ISO 8601 in UTC |
| `actor` | the signed-in account |
| `action` | for example `posts.update`, `assets.upload`, `release.job.create` |
| `result` | `success`, `source_conflict`, `not_found` or `error` |
| `endpoint`, `method`, `status` | the request and the HTTP status it got |
| `code`, `message` | the error code and text, if there was one |
| `metadata_json` | what was changed, for example `{"slug":"hello"}` |

## Reading it

Load the project's settings first (`set -a; source .env; set +a`), then:

```bash
npx wrangler d1 execute SITE_ADMIN_DB --remote --env production --command "SELECT at, actor, action, result, status, metadata_json FROM site_admin_audit_logs ORDER BY id DESC LIMIT 50"
```

Only what people did, without the half-hourly calendar sync:

```bash
npx wrangler d1 execute SITE_ADMIN_DB --remote --env production --command "SELECT at, actor, action, result, metadata_json FROM site_admin_audit_logs WHERE action NOT LIKE 'calendar.observations.%' ORDER BY id DESC LIMIT 50"
```
