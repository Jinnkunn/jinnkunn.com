// Runs every hour in production. It looks at the background jobs and the status page
// and emails the owner when something stops, once a day while it stays broken, and
// when it works again. The rules and the texts are in lib/shared/owner-alerts.ts. How
// to switch this on, test it and switch it off: docs/runbooks/owner-alerts.md.

import { COLLECTOR_LOGIN_SQL, CURRENT_COLLECTOR_SQL } from "../lib/server/calendar-collector-sql.ts";
import { parseBackupReport } from "../lib/shared/backup-health.ts";
import {
  STATUS_PAGE,
  TEST_TOPIC,
  decideAlert,
  judgeBackup,
  judgeCalendar,
  judgeReleases,
  judgeSource,
  judgeStatusPage,
  judgeTest,
  judgeWeeklyCheck,
} from "../lib/shared/owner-alerts.ts";

const WEEKLY_RUNS_URL =
  "https://api.github.com/repos/Jinnkunn/jinnkunn.com/actions/workflows/prod-smoke.yml/runs?branch=main&status=completed&per_page=10";

// The same table as in migrations/015_open_alerts.sql.
const CREATE_TABLE_SQL = `CREATE TABLE IF NOT EXISTS open_alerts (
  topic         TEXT PRIMARY KEY,
  reason        TEXT NOT NULL,
  since         INTEGER NOT NULL,
  last_sent_at  INTEGER
)`;

async function query(db, sql, ...values) {
  if (!db) throw new Error("the database is not bound");
  return (await db.prepare(sql).bind(...values).all()).results;
}

async function checkCalendar(env, now) {
  const db = env.SITE_ADMIN_DB;
  const [collector] = await query(db, CURRENT_COLLECTOR_SQL);
  const [login] = collector ? await query(db, COLLECTOR_LOGIN_SQL, collector.collector_id) : [];
  const sync = {
    lastSyncedAt: collector?.last_synced_at ?? "",
    loginExpiresAt: login?.login_expires_at ?? null,
  };
  return [judgeCalendar(sync, now)];
}

/** Backups, release jobs and the runner share the control-plane database on staging. */
async function checkRelease(env, now) {
  const db = env.SITE_ADMIN_RELEASE_DB;
  const [[backup], jobs, [runner]] = await Promise.all([
    query(db, "SELECT report_json FROM release_backup_report WHERE id = 'production'"),
    // With MAX(), SQLite takes the other columns from the row that has the maximum.
    query(db, `SELECT id, action, status, updated_at, finished_at, MAX(created_at)
                 FROM release_jobs WHERE status <> 'canceled' GROUP BY action`),
    query(db, "SELECT MAX(last_seen_at) AS seen_at FROM release_agents"),
  ]);
  return [
    judgeBackup(backup ? parseBackupReport(JSON.parse(backup.report_json)) : null, now),
    ...judgeReleases(
      jobs.map((job) => ({ ...job, updatedAt: job.updated_at, finishedAt: job.finished_at })),
      runner.seen_at,
      now,
    ),
  ];
}

async function checkWeeklyCheck(_env, now) {
  const response = await fetch(WEEKLY_RUNS_URL, {
    // GitHub refuses requests without a user agent.
    headers: { accept: "application/vnd.github+json", "user-agent": "site-monitor" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
  return judgeWeeklyCheck((await response.json()).workflow_runs, now);
}

async function checkStatusPage(_env, now) {
  const response = await fetch(`${STATUS_PAGE}/api/v1/public/status`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`the status page answered ${response.status}`);
  return judgeStatusPage((await response.json()).monitors, now);
}

const CHECKS = {
  calendar: checkCalendar,
  release: checkRelease,
  "weekly-check": checkWeeklyCheck,
  "status-page": checkStatusPage,
};

async function send(env, { subject, text }) {
  try {
    await env.ALERT_EMAIL.send({
      // Not the name of the site: it differs from the domain of the sender, and
      // spam filters take that for a forgery.
      from: { email: env.ALERT_EMAIL_FROM, name: "Site alerts" },
      to: env.ALERT_EMAIL_TO,
      subject,
      text,
      headers: { "Auto-Submitted": "auto-generated" },
    });
  } catch (error) {
    // The original message can contain the address, and logs are kept.
    throw new Error(`the email was not sent (${error.code ?? error.name})`);
  }
}

async function remember(db, topic, alert) {
  if (!alert) return query(db, "DELETE FROM open_alerts WHERE topic = ?", topic);
  return query(
    db,
    "INSERT OR REPLACE INTO open_alerts (topic, reason, since, last_sent_at) VALUES (?, ?, ?, ?)",
    topic,
    alert.reason,
    alert.since,
    alert.sentAt,
  );
}

/** Rejects if anything is left to do, so that Cloudflare lists the run as failed. */
export async function runOwnerAlerts(env, now = Date.now()) {
  if (!env.ALERT_EMAIL || !env.ALERT_EMAIL_FROM || !env.ALERT_EMAIL_TO) {
    throw new Error("[owner-alerts] not set up, see docs/runbooks/owner-alerts.md");
  }
  const db = env.SITE_ADMIN_DB;
  await query(db, CREATE_TABLE_SQL);
  const open = new Map(
    (await query(db, "SELECT topic, reason, since, last_sent_at FROM open_alerts")).map((row) => [
      row.topic,
      { reason: row.reason, since: row.since, sentAt: row.last_sent_at },
    ]),
  );

  const checks = Object.entries(CHECKS).map(async ([source, check]) => {
    try {
      return [...(await check(env, now)), judgeSource(source, true)];
    } catch (error) {
      console.warn(`[owner-alerts] could not read ${source}: ${error.message}`);
      return [judgeSource(source, false)];
    }
  });
  const findings = (await Promise.all(checks)).flat();
  if (open.has(TEST_TOPIC)) findings.push(judgeTest(open.get(TEST_TOPIC)));

  const failures = [];
  for (const finding of findings) {
    const { topic } = finding;
    const step = decideAlert(finding, open.get(topic), now);
    if (!step) continue;
    try {
      // Send first. If the second step fails, the owner gets the email twice,
      // which is better than never.
      if (step.mail) await send(env, step.mail);
      await remember(db, topic, step.next);
      if (step.mail) console.log(`[owner-alerts] sent an email about ${topic}`);
    } catch (error) {
      failures.push(`${topic}: ${error.message}`);
    }
  }
  if (failures.length) {
    throw new Error(`[owner-alerts] the next run tries again. ${failures.join("; ")}`);
  }
}
