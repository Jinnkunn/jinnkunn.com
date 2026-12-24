# Alert Emails

Once an hour the production Worker checks the jobs that run in the background and the
services on the [status page](https://status.jinnkunn.com), and emails the owner when
one of them stops. Without this, the owner finds out only by opening Site Admin or the
status page.

| Checked | An email goes out when | Read from |
| --- | --- | --- |
| Calendar | Nothing has synced for 24 hours, or the website sign-in of Jinnkunn Docs has ended or ends within 7 days | Production D1 |
| Weekly backup | The last run failed, or the newest backup is more than 8 days old | Control-plane D1 (staging) |
| Publishing and releases | The newest job of an action failed, or has made no progress for an hour | Control-plane D1 |
| Mac mini | Its release agent has been silent for an hour | Control-plane D1 |
| Weekly quality check | The last `prod-smoke.yml` run failed, or is more than 9 days old | GitHub's public API |
| Services on the status page | One has had no good check for half an hour | Its public API |
| The checks above | A database or the status page could not be read for 3 hours, or GitHub for 48 hours | |

- Each problem gets one email when it starts and one when it is over. While it lasts,
  a reminder follows once a day. The exceptions: reminders about a failed release stop
  after three days, and there are none about the weekly check.
- Services that stop together get one email. When the list of stopped services changes,
  a new one follows.
- To leave a service off without reminders, pause it in the admin of the status page.
  A new service needs no change here: every service on that page is watched.
- Data that cannot be read never counts as "fine". A known problem then stays open.
- An email that could not be sent is tried again an hour later.

The emails are in Chinese. The rules and texts are in `lib/shared/owner-alerts.ts`.
`cloudflare/owner-alerts.mjs` reads the data, sends, and remembers the open problems
in the table `open_alerts` in the production D1.

## Switch it on

Do this once, in this order. The commands need the token from `.env`:

```bash
set -a; source .env; set +a
```

1. **Sender.** The emails come from `alerts@mail.jinnkunn.com`. In the Cloudflare
   dashboard, **Compute → Email Service → Email Sending** must list that domain as
   *Enabled* and *Configured*.

   To send from another domain, onboard it there first, then change `ALERT_EMAIL_FROM`
   in `wrangler.toml`. Neither `jinkunchen.com` nor `mail.jinkunchen.com` is free for
   this: their mail records belong to Microsoft 365 and Alibaba Cloud.

2. **Recipient.** Open **Compute → Email Service → Email Routing → Destination
   Addresses**, add the address, and click the link in the email that arrives. Emails
   to a verified address are free. Do not onboard a domain on this page: that is for
   receiving mail.

3. **Secret.** Store the same address in the Worker. The command asks for it:

   ```bash
   npx wrangler versions secret put ALERT_EMAIL_TO --env production
   ```

   This makes a Worker version that is not live yet. Wrangler then suggests
   `wrangler versions deploy`. **Do not run that, and do not use `wrangler secret put`.**
   Both put a version live that has no publication, and all public pages would answer
   `503`. The next step brings the secret live.

   Never write the address into this repository, because it is public.

4. **Release** the code to staging and production as usual
   ([production-promotion.md](./production-promotion.md)). The new version keeps the
   secret.

5. **Schedule.** A release does not apply `crons` from `wrangler.toml`. In a checkout
   of the released commit, look at the difference first:

   ```bash
   mkdir -p .open-next/assets
   npx wrangler triggers deploy --env production --dry-run --show-diff
   ```

   The new schedule must be the only difference. Then apply it:

   ```bash
   npx wrangler triggers deploy --env production
   ```

   If Cloudflare refuses, add `37 * * * *` by hand under **Workers & Pages →
   jinnkunn-site → Settings → Triggers → Cron Triggers**.

   It can take 15 minutes until the schedule is active. From then on the check runs at
   37 minutes past every hour. Later releases leave the schedule alone.

6. [Send a test](#send-a-test).

To change the recipient later, repeat steps 2 to 4 and the test.

## Send a test

The first run creates the table, so wait for it. Then ask for a test:

```bash
npx wrangler d1 execute SITE_ADMIN_DB --env production --remote \
  --command "INSERT INTO open_alerts (topic, reason, since) VALUES ('test', 'test', 0)"
```

The next run sends “测试提醒”. The run after it sends “已恢复：测试提醒” and removes
the row. Real alerts take the same way.

The first time, look in the junk folder too, and mark the email as "not junk". Never
mark an alert as junk: Cloudflare may then stop sending to that address for good.

## Switch it off

- **At once:** in the dashboard, open **Workers & Pages → jinnkunn-site → Settings →
  Triggers** and delete the cron trigger.
- **For good:** also set `crons = []` in `wrangler.toml`. Otherwise the next
  `wrangler triggers deploy` brings it back. Deleting the line is not enough, because
  Wrangler then leaves the schedule as it is.

## When an email is missing

1. In the dashboard, open **Workers & Pages → jinnkunn-site → Settings → Trigger
   Events → View events**. It lists the last 100 runs. A run that could not do
   everything is marked as failed.
2. Open **Observability** of the same Worker and search for `[owner-alerts]`. Logs are
   kept for 7 days. They name the job and Cloudflare's error code, never the address:

   | Log says | Do this |
   | --- | --- |
   | `not set up` | Repeat steps 3 and 4 |
   | `E_SENDER_DOMAIN_…`, `E_EMAIL_SENDING_NOT_READY` | Check step 1 |
   | `E_RECIPIENT_NOT_ALLOWED`, `E_RECIPIENT_PLAN_RESTRICTED` | Check step 2 |
   | `E_RECIPIENT_SUPPRESSED` | The address bounced, or an email was marked as spam. Remove it under **Email Sending → Suppressions** |
   | `could not read …` | Nothing at first. An email follows if it lasts |

3. If the run was fine, look at the **Activity log** under Email Sending. The Worker
   only knows that Cloudflare accepted an email, not that it arrived.

To see which problems are open:

```bash
npx wrangler d1 execute SITE_ADMIN_DB --env production --remote \
  --command "SELECT topic, reason, datetime(since / 1000, 'unixepoch') AS since_utc FROM open_alerts"
```

## What it cannot do

- If the production Worker or its database is down, it cannot send anything. The checks
  on GitHub stay in place for that, and GitHub itself emails about a failed run. They
  are slower: `prod-smoke.yml` looks at the site once a week, and
  `public-calendar-health.yml` is planned every hour but starts only every few hours.
- It looks once an hour. The email about a stopped service therefore comes 30 to 90
  minutes after the last good check, and an outage that ends before then may bring none.

## See also

- [Production Backup](./production-backup.md#when-a-backup-fails-or-is-late)
- [Remote Release Runner](./release-runner.md): the Mac mini and its LaunchAgents
- [Release Runner Secrets](./runner-secrets.md)
