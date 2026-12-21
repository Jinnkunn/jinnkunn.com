# Calendar Observation Sync

The collector writes to staging. That request only reports success after the
same observation revision, or a newer staging revision, is confirmed in Live.
The mirror updates only calendar observation state, projection exclusions,
and the revision receipt. The public projection still exposes those observations as `Busy`.

## Rollout

Before releasing the Worker that uses `calendar_observation_revision`, apply
[`011_calendar_observation_revision.sql`](../../migrations/011_calendar_observation_revision.sql)
to **both** the staging and production `SITE_ADMIN_DB` databases. Use the
normal D1 migration and [release](./production-promotion.md) procedures. The
migration is additive and idempotent; it does not change existing events.
The first verified mirror reconciles data left by the old publisher.

For scoped Docs snapshots, apply [`012_calendar_projection_exclusions.sql`](../../migrations/012_calendar_projection_exclusions.sql)
to both databases before deploying the website code that writes exclusions.
Update Docs after the website rollout and verify one full sync. Existing clients
can keep sending snapshots without scope declarations; those do not supersede
any other collector's records.

For the sign-in date in Site Admin, apply [`013_calendar_collector_logins.sql`](../../migrations/013_calendar_collector_logins.sql)
to both databases. Until then syncs still work, but Site Admin cannot show or
announce when the Docs sign-in ends.

## Keep Docs Signed In

Docs signs in through the browser and receives an app token that lasts 30 days.
When that token ends, Docs stops syncing until someone signs in again, and the
public calendar stops updating. To avoid that, Docs exchanges its token for a
new one before the old one ends.

**This only works once Docs makes the call described here.** Until then, sign in
again at least every 30 days: in Docs, open Settings → Website Calendar
(设置 → 网站日历) and choose 连接网站管理. Syncing then resumes by itself.

One browser sign-in can be renewed for up to 180 days. After that, a person has
to sign in through the browser again. The limit is `APP_SESSION_MAX_SECONDS` in
[`site-admin-app-token.ts`](../../lib/server/site-admin-app-token.ts).

### Request

Use the host that issued the token. For Docs that is staging, the same host it
sends syncs to. A token from one environment is refused by the other.

```http
POST /api/site-admin/app-auth/renew
Host: staging.jinkunchen.com
Authorization: Bearer <current token>
```

There is no request body.

### Response

```json
{
  "ok": true,
  "data": {
    "token": "<new token>",
    "login": "<signed-in login>",
    "expiresAt": "2027-02-19T12:00:00.000Z",
    "sessionExpiresAt": "2027-06-19T12:00:00.000Z",
    "renewAfter": "2027-01-28T00:00:00.000Z"
  }
}
```

| Field | Meaning |
| --- | --- |
| `token` | Replaces the current token. Its environment and login are unchanged. |
| `expiresAt` | When the new token ends: 30 days from now, or `sessionExpiresAt` if that is sooner. |
| `sessionExpiresAt` | When renewals stop working, counted from the last browser sign-in. |
| `renewAfter` | When to renew next, about a week from now. `null` means the token already lasts until `sessionExpiresAt`, so renewing again gains nothing. |

### When Docs Calls It

1. At launch and before each sync, renew if `renewAfter` has passed. Also renew
   if there is no stored `renewAfter`: the browser sign-in does not return one,
   and neither did older versions of Docs.
2. On `200`, save all returned fields together in place of the old ones, then
   sync with the new token. The old token stays valid until its own expiry, so
   if a response is lost or Docs quits before saving, it can simply ask again.
3. When `renewAfter` is `null`, stop renewing and ask for a browser sign-in
   during the last seven days before `sessionExpiresAt`.
4. Docs holds the token twice: in the app, and in the background sync agent,
   which keeps running while the app is closed. Each follows these steps for its
   own copy. That is safe because a renewal does not end older tokens, and both
   copies share one `sessionExpiresAt`.
5. The app sends its copy to the agent when calendar settings change. That copy
   can be older than the one the agent has, so the agent must then drop its
   stored `renewAfter` and renew before its next sync.

A Mac can stay off for about three weeks between renewals without losing its
sign-in.

### If It Fails

| Response | Meaning | What Docs does |
| --- | --- | --- |
| `401 APP_TOKEN_EXPIRED` | The token ended before it was renewed. | Ask for a new sign-in. |
| `401 APP_SESSION_ENDED` | The 180 days are over. | Ask for a new sign-in. |
| `401 APP_TOKEN_INVALID` | The token is missing or damaged, or the signing secret changed. | Ask for a new sign-in. |
| `401 APP_TOKEN_WRONG_ENVIRONMENT` | The token came from the other environment. | Ask for a new sign-in on this host. |
| `403 APP_LOGIN_NOT_ALLOWED` | The login is no longer an administrator, or the site no longer accepts app sign-ins. | Ask for a new sign-in. |
| `429 RATE_LIMITED` | More than 10 requests in a minute from one address. | Keep the token and wait for `Retry-After`. |
| `5xx`, a timeout, or no network | The site could not answer. | Keep the token and try again after an hour. |

To ask for a new sign-in: stop syncing, keep the selected calendars and other
settings, show a notification, and offer the existing browser sign-in. Do not
repeat the request by itself, because the answer will not change. In the last
two rows the current token still works, so keep syncing until its `expiresAt`.

### Status and Reminders

- Each accepted sync records when its token ends, as a date only. This needs no
  change in Docs.
- The Publish tab in Site Admin shows the last sync, the app it came from, and
  when its sign-in ends. The other tabs show a warning if the last sync is over
  24 hours old, or if the sign-in ends within seven days.
- The hourly **Public Calendar Health** job reports the last update, the likely
  cause, and the fix. It cannot see the sign-in, so it cannot warn in advance.
- Renewals and refusals are recorded as `app-auth.token.renew` when the
  [audit log](./site-admin-audit-log.md) is enabled.
- One token cannot be revoked on its own. To cut off access at once, take the
  login off the allowlist, or set a new `SITE_ADMIN_APP_TOKEN_SECRET`, which
  signs out every app.

## Complete Calendar Scope

- Docs includes `sources[].syncScope.completeCalendarIds` on complete snapshots
  after EventKit confirms all selected calendars were readable. Selected IDs are
  included even if they returned no events. An omitted calendar is not an empty scan.
- A complete scope can supersede an old Workspace/iOS observation only when its
  provider, account ID, and calendar ID match and its whole interval was covered.
  The old observation remains in the database. Exclusions persist when the sync
  window rolls forward or an older collector replays the same occurrence.
- The same projection also removes exact Busy copies in older public snapshots.
  A match requires a known old event ID, start, end, and all-day flag. Overlap by
  itself does not remove an occurrence, and explicitly published detail is not
  affected. Exclusion evidence stays server-side.
- Test a reschedule and an empty selected calendar, with an overlapping event
  from a separate calendar. Confirm the same changes on the website, JSON, and
  ICS before retiring any old collector. Do not bulk-delete unverified events.

## Diagnose and Retry

- `503 LIVE_DB_NOT_CONFIGURED`: the write did not start. Use the authenticated
  staging API, where `SITE_ADMIN_DB_LIVE` is bound to the production database.
- `502 LIVE_DB_WRITE_FAILED` with `stagingSaved: true`: staging committed, but
  Live did not confirm the update. After resolving the error, retry the mirror
  via authenticated `POST /api/site-admin/calendar-observations/publish-live`
  on staging. This requires no new device upload or site release.
- To compare the databases without opening private calendar records, query
  `SELECT revision, updated_at FROM calendar_observation_revision WHERE id = 1`
  in each. A non-null `updated_at` on Live records a verified mirror. If Live
  has a higher revision than staging, check for a staging restore or incorrect
  binding before attempting any manual repair.
- Docs settings distinguish local sync, the last batch accepted by staging for
  this Mac, and the verified Live receipt. The authenticated read is
  `GET /api/site-admin/calendar-observations?view=publication&collectorId=...`.
  It returns revisions and timestamps, not events. **Retry Live only** checks
  the receipt again and posts with `?revision=<staging revision>`. A changed
  revision returns `409 CALENDAR_REVISION_CHANGED`; refresh before retrying.
  This path does not read EventKit or upload a second snapshot.
- Verify the public JSON and ICS feeds after their cache windows. Use a
  dedicated test calendar for a device check; select only calendars meant to
  contribute busy times before enabling background sync.
- Inventory inactive collectors read-only before cleanup. Count future
  deduplicated entities with exclusively inactive sources separately from
  raw observations. Inactivity alone does not authorize deleting a source.

## Public Feed Verification

- Docs shows the public page and ICS revisions beside the Staging and Live
  receipts. It makes anonymous HEAD requests to the two canonical production
  feed URLs. The public header comes from the response's projected observation
  revision, not from the Live D1 receipt or the time the request ran.
- Older or fallback responses without a revision are unverified. A lower
  revision can wait for public cache convergence; it never enables another
  upload or a Live retry. Only the authenticated D1 receipt controls retries.
- Normal code releases run `npm run verify:calendar:staging` or
  `npm run verify:calendar:prod` against the activated Worker before marking it
  accepted. The checks only read; they compare unique occurrence keys, times,
  public fields, Busy privacy, and JSON/ICS revisions without printing events.
- Verify move, deletion, empty scope, and unrelated overlaps in isolated
  databases. Ordinary staging sync still mirrors to Live, so never inject
  synthetic events into the hosted staging API.
- The public event ID still owns permalinks. A reused historical ID gets a
  separate occurrence key from its public interval before time filtering.
  Already unique UIDs and the subscription URL stay unchanged; no source
  calendar identifiers, notes, or other private data are added.
- `X-Calendar-Verified-At` on both feeds reports the Live mirror receipt for
  the projected revision. The calendar retains its last accepted data on a
  failed fetch and shows a warning if that receipt is absent or over six
  hours old. Empty slots are not confirmed availability. A response time or
  build timestamp is never a substitute for this receipt.
- After production serves the header on both feeds, run **Public Calendar
  Health** manually once, then set the GitHub repository Actions variable
  `PUBLIC_CALENDAR_HEALTH_ENABLED=1` to enable the hourly schedule. The job
  uses anonymous GET requests, checks semantic agreement after a cache grace
  period, and fails if verification is over 24 hours old. It uses no secrets,
  never retries a write, and never starts a sync or a publication.

## Busy-Only Payload Prototype

The isolated `compactBusyObservationInput` proof keeps source and occurrence
identity, times, and complete calendar scope semantics. It drops the event's
note body and calendar display name, and carries at most the matching URL
token when it cannot be recovered from the location. The fixtures cover
dedupe alongside legacy collectors, move/empty-range updates, and public
JSON/ICS parity. Note that titles, locations, source identities, and URL
query data can still be sensitive. This is not an anonymous wire format.

Before adopting it on devices, compare mixed clients in an isolated
environment using a dedicated test calendar. Evaluate a versioned, keyed
matching token before dropping raw titles, locations, or links; keep the
complete-scope safety checks. No installed app, accepted payload, hosted
retention, or existing records change as part of this prototype.
