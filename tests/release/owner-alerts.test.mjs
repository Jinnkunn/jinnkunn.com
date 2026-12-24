import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { createD1Executor } from "../../lib/server/d1-executor.ts";
import {
  claimReleaseJob,
  completeReleaseJob,
  createReleaseJob,
  ensureReleaseJobTables,
  heartbeatReleaseAgent,
  listReleaseJobActions,
  markStaleReleaseJobs,
  saveBackupReport,
} from "../../lib/server/release-jobs-service.ts";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "../.open-next/worker.js") {
      return { url: "data:text/javascript,export default {}", shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
const { default: worker } = await import("../../cloudflare/worker-entry.mjs");

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const START = Date.parse("2026-12-21T15:37:00.000Z");
const OWNER = "owner@example.test";
const AGENT = "mac-mini";
const STATUS_URL = "https://status.jinnkunn.com/api/v1/public/status";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const iso = (time) => new Date(time).toISOString();

function database(t, ...migrations) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  for (const file of migrations) db.exec(read(`migrations/${file}.sql`));
  return db;
}

/** The part of D1's interface that the Worker uses. */
function d1(db) {
  const statement = (sql, values = []) => ({
    bind: (...next) => statement(sql, next),
    all: async () => ({
      results: db.prepare(sql).all(...values).map((row) => ({ ...row })),
      meta: { changes: db.prepare("SELECT changes() AS count").get().count },
    }),
  });
  return {
    batch: (statements) => Promise.all(statements.map((entry) => entry.all())),
    prepare: (sql) => statement(sql),
  };
}

const unreadable = { prepare: () => { throw new Error("D1 is unavailable"); } };
const mailer = (send) => ({ send: async (mail) => send(mail) });

/**
 * A production Worker whose background jobs all work until a test changes one of
 * the fields. `run(hours)` is the scheduled run that many hours after the start,
 * and returns the subjects of the emails it sent.
 */
async function openSite(t) {
  t.mock.timers.enable({ apis: ["Date"], now: START - DAY });
  const logs = ["log", "warn"].map((method) => t.mock.method(console, method, () => {}));
  t.mock.method(globalThis, "fetch", async (url, init) =>
    url === STATUS_URL ? site.statusPage(Date.now()) : site.github(Date.now(), url, init));

  const production = database(t, "007_calendar_observations", "013_calendar_collector_logins");
  const control = database(t, "014_release_backup_report");
  const executor = createD1Executor(d1(control));
  await ensureReleaseJobTables(executor);

  const sent = [];
  const site = {
    executor,
    production,
    sent,
    env: {
      ALERT_EMAIL: mailer((mail) => sent.push(mail)),
      ALERT_EMAIL_FROM: "alerts@notify.example.test",
      ALERT_EMAIL_TO: OWNER,
      SITE_ADMIN_DB: d1(production),
      SITE_ADMIN_RELEASE_DB: d1(control),
    },
    syncedAt: (now) => now,
    loginEndsAt: (now) => now + 25 * DAY,
    runnerWorks: true,
    backup: (now) => ({
      backups: 1, damaged: 0, failedStage: null, lastAttemptAt: iso(now),
      lastBackup: { at: iso(now - DAY), bytes: 48e6, files: 171, seconds: 30 },
    }),
    github: (now) => Response.json({ workflow_runs: [workflowRun(1, "success", now - DAY)] }),
    /** When the last good check of each service was. */
    services: { "Login API": (now) => now, Editor: (now) => now },
    statusPage: (now) => Response.json({
      monitors: Object.entries(site.services).map(([name, workedAt]) => watched(name, workedAt(now), now)),
    }),

    async release(action, status) {
      await createReleaseJob({ action, actor: "owner", executor });
      const { data } = await claimReleaseJob({ agentId: AGENT, executor });
      await completeReleaseJob({ id: data.job.id, status, executor });
    },
    queue: (action) => createReleaseJob({ action, actor: "owner", executor }),

    async run(hours) {
      const now = START + hours * HOUR;
      t.mock.timers.setTime(now);
      production.prepare(`INSERT OR REPLACE INTO calendar_sync_state
        VALUES ('mac', 'electron-macos:mac', 'source', 'snapshot', '', '', 1, ?, 0)`)
        .run(iso(site.syncedAt(now)));
      production.prepare("INSERT OR REPLACE INTO calendar_collector_logins VALUES ('electron-macos:mac', ?, '')")
        .run(iso(site.loginEndsAt(now)));
      if (site.runnerWorks) await heartbeatReleaseAgent({ agentId: AGENT, status: "idle", executor });
      await saveBackupReport({ report: site.backup(now), executor });
      sent.length = 0;
      await worker.scheduled({}, site.env);
      return sent.map(({ subject }) => subject);
    },
    /** Runs every hour from `first` to `last` and lists the hours that sent an email. */
    async runHourly(first, last) {
      const mails = [];
      for (let hour = first; hour <= last; hour += 1) {
        for (const subject of await site.run(hour)) mails.push([hour, subject]);
      }
      return mails;
    },
    logged: () => logs.flatMap(({ mock }) => mock.calls.flatMap((call) => call.arguments)).join("\n"),
  };
  await site.release("publish-content-production", "succeeded");
  t.mock.timers.setTime(START);
  return site;
}

/** A service on the status page, with one check a minute for the last hour. */
function watched(name, workedAt, now) {
  const heartbeats = Array.from({ length: 60 }, (_, minutes) => now - minutes * MINUTE)
    .map((time) => ({ checked_at: time / 1000, status: time > workedAt ? "down" : "up" }));
  return { name, status: heartbeats[0].status, heartbeats };
}

const workflowRun = (id, conclusion, time) => ({
  id, conclusion, updated_at: iso(time), html_url: `https://github.example.test/runs/${id}`,
});
const checkEndedWith = (conclusion) => () =>
  Response.json({ workflow_runs: [workflowRun(2, conclusion, START), workflowRun(1, "success", START - 7 * DAY)] });

// What goes wrong, the email about it, the email when it is over, and how it
// starts and ends.
const PROBLEMS = [
  ["the calendar stops syncing", "网站日历超过 24 小时没有同步", "已恢复：网站日历",
    (site) => { site.syncedAt = () => START - DAY; },
    (site) => { site.syncedAt = (now) => now; }],
  ["the calendar sign-in is about to end", "网站日历的登录快到期了", "已恢复：网站日历",
    (site) => { site.loginEndsAt = () => START + 3 * DAY; },
    (site) => { site.loginEndsAt = (now) => now + 30 * DAY; }],
  ["the calendar sign-in has ended", "网站日历的登录已到期", "已恢复：网站日历",
    (site) => { site.loginEndsAt = () => START; },
    (site) => { site.loginEndsAt = (now) => now + 30 * DAY; }],
  ["a backup fails", "网站备份失败", "已恢复：网站备份",
    (site) => { const { backup } = site; site.backup = (now) => ({ ...backup(now), failedStage: "media" }); },
    (site) => { const { backup } = site; site.backup = (now) => ({ ...backup(now), failedStage: null }); }],
  ["no new backup arrives", "网站备份已过期", "已恢复：网站备份",
    (site) => { const { backup } = site; site.backup = () => backup(START - 8 * DAY); },
    (site) => { const { backup } = site; site.backup = (now) => ({ ...backup(now), lastBackup: { at: iso(now) } }); }],
  ["publishing fails", "没有成功：发布内容到正式网站", "已恢复：发布内容到正式网站",
    (site) => site.release("publish-content-production", "failed"),
    (site) => site.release("publish-content-production", "succeeded")],
  ["publishing is stuck", "卡住了：发布内容到正式网站", "已恢复：发布内容到正式网站",
    (site) => site.queue("publish-content-production"),
    (site) => site.release("publish-content-production", "succeeded")],
  ["the Mac mini goes silent", "Mac mini 上的发布程序失联", "已恢复：Mac mini 上的发布程序",
    (site) => { site.runnerWorks = false; },
    (site) => { site.runnerWorks = true; }],
  ["the weekly check fails", "每周质量检查没有通过", "已恢复：每周质量检查",
    (site) => { site.github = checkEndedWith("failure"); },
    (site) => { site.github = checkEndedWith("success"); }],
  ["the weekly check no longer runs", "每周质量检查很久没有运行", "已恢复：每周质量检查",
    (site) => { site.github = () => Response.json({ workflow_runs: [workflowRun(1, "success", START - 9 * DAY)] }); },
    (site) => { site.github = checkEndedWith("success"); }],
  ["a service on the status page stops", "Login API 停了", "已恢复：状态页上的服务",
    (site) => { site.services["Login API"] = () => START; },
    (site) => { site.services["Login API"] = (now) => now; }],
];

for (const [name, mail, over, begin, end] of PROBLEMS) {
  test(`owner alerts: ${name}: one email, no repeat, and one when it is over`, async (t) => {
    const site = await openSite(t);
    assert.deepEqual(await site.run(0), []);
    await begin(site);
    assert.deepEqual(await site.run(2), [mail]);
    assert.match(site.sent[0].text, /\n\n怎么办：.+\n\n/, "it says what to do");
    assert.deepEqual(await site.run(3), []);
    await end(site);
    assert.deepEqual(await site.run(4), [over]);
    assert.deepEqual(await site.run(5), []);
  });
}

test("owner alerts: the email goes to the owner only, and no log shows the address", async (t) => {
  const site = await openSite(t);
  await site.run(0);
  site.runnerWorks = false;
  await site.run(2);
  const [mail] = site.sent;
  assert.equal(mail.to, OWNER);
  assert.deepEqual(mail.from, { email: "alerts@notify.example.test", name: "Site alerts" });
  assert.equal(mail.headers["Auto-Submitted"], "auto-generated");
  assert.match(mail.text, /^最后一次联系：12月21日 11:37（2 小时前）\n/);
  assert.match(site.logged(), /sent an email about runner/);
  assert.doesNotMatch(site.logged(), /owner@/);
});

test("owner alerts: a problem that turns into another one gets a new email", async (t) => {
  const site = await openSite(t);
  site.syncedAt = () => START;
  site.loginEndsAt = () => START + 5 * HOUR;
  const mails = await site.runHourly(0, 26);
  assert.deepEqual(mails, [
    [0, "网站日历的登录快到期了"], [5, "网站日历的登录已到期"], [25, "网站日历超过 24 小时没有同步"],
  ]);
});

test("owner alerts: a problem that stays is repeated once a day", async (t) => {
  const site = await openSite(t);
  await site.run(0);
  site.runnerWorks = false;
  const mail = "Mac mini 上的发布程序失联";
  assert.deepEqual(await site.runHourly(1, 60), [
    [2, mail], [26, `还没修好：${mail}`], [50, `还没修好：${mail}`],
  ]);
});

test("owner alerts: some problems are not repeated every day forever", async (t) => {
  const site = await openSite(t);
  await site.release("publish-content-production", "failed");
  site.github = checkEndedWith("timed_out");
  const failed = "没有成功：发布内容到正式网站";
  assert.deepEqual(await site.runHourly(1, 130), [
    [1, failed], [1, "每周质量检查没有通过"], [25, `还没修好：${failed}`], [49, `还没修好：${failed}`],
  ]);
  // Even days later, the owner hears that it works again.
  await site.release("publish-content-production", "succeeded");
  assert.deepEqual(await site.run(131), ["已恢复：发布内容到正式网站"]);
});

test("owner alerts: another failure of the same job is a new problem", async (t) => {
  const site = await openSite(t);
  await site.release("publish-content-production", "failed");
  assert.deepEqual(await site.run(1), ["没有成功：发布内容到正式网站"]);
  await site.release("publish-content-production", "failed");
  assert.deepEqual(await site.run(2), ["没有成功：发布内容到正式网站"]);
  // Another action that works does not mean this one does.
  await site.release("publish-content-staging", "succeeded");
  assert.deepEqual(await site.run(3), []);
});

test("owner alerts: a stuck release that is then marked as failed stays one problem", async (t) => {
  const site = await openSite(t);
  await site.queue("publish-content-production");
  await claimReleaseJob({ agentId: AGENT, executor: site.executor });
  assert.deepEqual(await site.run(2), ["卡住了：发布内容到正式网站"]);
  // Site Admin does this when somebody opens it.
  assert.equal((await markStaleReleaseJobs({ executor: site.executor })).data.staleCount, 1);
  assert.deepEqual(await site.run(3), []);
});

test("owner alerts: a release that failed long ago is no news", async (t) => {
  const site = await openSite(t);
  await site.release("smart-release", "failed");
  assert.deepEqual(await site.run(73), []);
});

test("owner alerts: a release waiting for a silent Mac mini gets no email of its own", async (t) => {
  const site = await openSite(t);
  site.runnerWorks = false;
  await site.queue("publish-content-production");
  assert.deepEqual(await site.run(2), ["Mac mini 上的发布程序失联"]);
});

test("owner alerts: every release action that changes something is watched", async (t) => {
  const site = await openSite(t);
  const actions = listReleaseJobActions().map(({ action }) => action);
  for (const action of actions) await site.release(action, "failed");
  const mails = await site.run(1);
  assert.equal(mails.length, actions.length - 2, "all but status and runner-self-test");
  assert.equal(new Set(mails).size, mails.length);
});

test("owner alerts: an email that could not be sent is sent by the next run", async (t) => {
  const site = await openSite(t);
  const working = site.env.ALERT_EMAIL;
  const refuse = (refused) => mailer((mail) => {
    if (refused(mail)) throw Object.assign(new Error(`${OWNER} was refused`), { code: "E_DELIVERY_FAILED" });
    return working.send(mail);
  });
  const isRefusal = ({ message }) => message.includes("runner: the email was not sent (E_DELIVERY_FAILED)")
    && !message.includes(OWNER);

  site.runnerWorks = false;
  site.github = checkEndedWith("failure");
  site.env.ALERT_EMAIL = refuse(({ subject }) => subject.startsWith("Mac mini"));
  await assert.rejects(site.run(2), isRefusal);
  assert.deepEqual(site.sent.map(({ subject }) => subject), ["每周质量检查没有通过"], "the others still go out");
  site.env.ALERT_EMAIL = working;
  assert.deepEqual(await site.run(3), ["Mac mini 上的发布程序失联"]);

  site.runnerWorks = true;
  site.env.ALERT_EMAIL = refuse(() => true);
  await assert.rejects(site.run(4), isRefusal);
  site.env.ALERT_EMAIL = working;
  assert.deepEqual(await site.run(5), ["已恢复：Mac mini 上的发布程序"]);
});

test("owner alerts: a database that cannot be read never counts as fine", async (t) => {
  const site = await openSite(t);
  const { SITE_ADMIN_RELEASE_DB } = site.env;
  await site.run(0);
  site.runnerWorks = false;
  assert.deepEqual(await site.run(2), ["Mac mini 上的发布程序失联"]);
  // The Mac mini is back, but the Worker cannot see that.
  site.runnerWorks = true;
  for (const broken of [unreadable, undefined, unreadable]) {
    site.env.SITE_ADMIN_RELEASE_DB = broken;
    assert.deepEqual(await site.runHourly(3, 5), []);
  }
  assert.deepEqual(await site.run(6), ["读不到发布和备份的状态"]);
  assert.deepEqual(await site.run(7), []);
  site.env.SITE_ADMIN_RELEASE_DB = SITE_ADMIN_RELEASE_DB;
  assert.deepEqual(await site.run(8), ["已恢复：Mac mini 上的发布程序", "已恢复：又能读到发布和备份的状态"]);
});

test("owner alerts: a database that is back within three hours causes no email", async (t) => {
  const site = await openSite(t);
  const { SITE_ADMIN_RELEASE_DB } = site.env;
  site.env.SITE_ADMIN_RELEASE_DB = unreadable;
  assert.deepEqual(await site.runHourly(0, 2), []);
  site.env.SITE_ADMIN_RELEASE_DB = SITE_ADMIN_RELEASE_DB;
  assert.deepEqual(await site.runHourly(3, 5), []);
});

test("owner alerts: a job that never reported anything counts as stopped", async (t) => {
  const { env, sent } = await openSite(t);
  const empty = d1(database(t, "005_release_jobs", "006_release_agents", "007_calendar_observations",
    "013_calendar_collector_logins", "014_release_backup_report"));
  await worker.scheduled({}, { ...env, SITE_ADMIN_DB: empty, SITE_ADMIN_RELEASE_DB: empty });
  assert.deepEqual(sent.map(({ subject }) => subject), [
    "网站日历超过 24 小时没有同步", "网站备份已过期", "Mac mini 上的发布程序失联",
  ]);
  for (const { text } of sent) assert.match(text, /：没有记录\n/);
});

test("owner alerts: a missing calendar table is reported, not taken for a fresh sync", async (t) => {
  const site = await openSite(t);
  const production = site.env.SITE_ADMIN_DB;
  site.env.SITE_ADMIN_DB = {
    prepare: (sql) => sql.includes("calendar_") ? unreadable.prepare() : production.prepare(sql),
  };
  assert.deepEqual(await site.runHourly(0, 5), [[3, "读不到网站日历的状态"]]);
});

test("owner alerts: without its own table a run fails and sends nothing", async (t) => {
  const site = await openSite(t);
  const production = site.env.SITE_ADMIN_DB;
  site.runnerWorks = false;
  site.env.SITE_ADMIN_DB = unreadable;
  await assert.rejects(site.run(2), /D1 is unavailable/);
  assert.equal(site.sent.length, 0);
  site.env.SITE_ADMIN_DB = production;
  assert.deepEqual(await site.run(3), ["Mac mini 上的发布程序失联"]);
});

test("owner alerts: a refused request to GitHub does not count as a failed check", async (t) => {
  const site = await openSite(t);
  const requests = [];
  site.github = (now, url, init) => {
    requests.push([url, init.headers]);
    return new Response("API rate limit exceeded", { status: 403 });
  };
  assert.deepEqual(await site.runHourly(0, 80), [[48, "读不到每周质量检查的结果"]]);
  const [url, headers] = requests[0];
  assert.match(url, /\/workflows\/prod-smoke\.yml\/runs\?branch=main&status=completed&/);
  assert.ok(headers["user-agent"], "GitHub refuses requests without one");
});

test("owner alerts: a service has to be down for half an hour", async (t) => {
  const site = await openSite(t);
  const lastWorked = (minutes) => { site.services["Login API"] = (now) => now - minutes * MINUTE; };
  lastWorked(29);
  assert.deepEqual(await site.run(1), []);
  lastWorked(30);
  assert.deepEqual(await site.run(2), ["Login API 停了"]);
  assert.match(site.sent[0].text, /^Login API：最后一次正常是 12月21日 13:07（不到 1 小时前）\n/);
  // It came back, but has stopped again since. That is not over yet.
  lastWorked(5);
  assert.deepEqual(await site.run(3), []);
  lastWorked(0);
  assert.deepEqual(await site.run(4), ["已恢复：状态页上的服务"]);
});

test("owner alerts: services that stop together get one email", async (t) => {
  const site = await openSite(t);
  site.services["Login API"] = site.services.Editor = () => START;
  assert.deepEqual(await site.run(2), ["Login API、Editor 停了"]);
  site.services["Login API"] = (now) => now;
  assert.deepEqual(await site.run(3), ["Editor 停了"]);
  // Paused on the status page, because it is meant to be off.
  site.statusPage = () => Response.json({ monitors: [{ name: "Editor", status: "paused", heartbeats: [] }] });
  assert.deepEqual(await site.run(4), ["已恢复：状态页上的服务"]);
});

test("owner alerts: a status page that cannot tell never counts as fine", async (t) => {
  const site = await openSite(t);
  const { statusPage } = site;
  site.services["Login API"] = () => START;
  assert.deepEqual(await site.run(2), ["Login API 停了"]);
  // The service is back, but the page cannot see that.
  site.services["Login API"] = (now) => now;
  const answers = [
    new Response("", { status: 503 }),
    Response.json({ monitors: [] }),
    Response.json({ monitors: [{ name: "Login API", status: "unknown", heartbeats: [] }] }),
  ];
  for (const [index, answer] of answers.entries()) {
    site.statusPage = () => answer;
    assert.deepEqual(await site.run(3 + index), []);
  }
  site.statusPage = () => Response.json({});
  assert.deepEqual(await site.run(6), ["读不到状态页"]);
  site.statusPage = statusPage;
  assert.deepEqual(await site.run(7), ["已恢复：状态页上的服务", "已恢复：又能读到状态页"]);
});

test("owner alerts: a canceled weekly check says nothing", async (t) => {
  const site = await openSite(t);
  site.github = checkEndedWith("cancelled");
  assert.deepEqual(await site.run(1), []);
});

test("owner alerts: a run without the recipient or the binding fails", async (t) => {
  const site = await openSite(t);
  site.runnerWorks = false;
  for (const name of ["ALERT_EMAIL", "ALERT_EMAIL_FROM", "ALERT_EMAIL_TO"]) {
    const { [name]: value } = site.env;
    delete site.env[name];
    await assert.rejects(site.run(2), /not set up, see docs\/runbooks\/owner-alerts\.md/, name);
    site.env[name] = value;
  }
  assert.deepEqual(await site.run(2), ["Mac mini 上的发布程序失联"]);
});

test("owner alerts: the test in the runbook sends two emails and cleans up", async (t) => {
  const site = await openSite(t);
  await site.run(0);
  const [sql] = read("docs/runbooks/owner-alerts.md").match(/INSERT INTO open_alerts [^"]+/);
  site.production.exec(sql);
  assert.deepEqual(await site.run(1), ["测试提醒"]);
  assert.deepEqual(await site.run(2), ["已恢复：测试提醒"]);
  assert.deepEqual(await site.run(3), []);
  assert.equal(site.production.prepare("SELECT COUNT(*) AS rows FROM open_alerts").get().rows, 0);
});

test("owner alerts: the Worker creates the table that the migration describes", async (t) => {
  const site = await openSite(t);
  await site.run(0);
  const columns = (db) => db.prepare("SELECT name, type, \"notnull\", pk FROM pragma_table_info('open_alerts')").all();
  assert.deepEqual(columns(site.production), columns(database(t, "015_open_alerts")));
});

test("owner alerts: the runbook links in the emails lead somewhere", () => {
  const links = [...read("lib/shared/owner-alerts.ts").matchAll(/\$\{RUNBOOKS\}\/([\w-]+\.md)(?:#([\w-]+))?/g)];
  assert.ok(links.length > 0);
  for (const [link, file, anchor] of links) {
    const anchors = read(`docs/runbooks/${file}`).match(/^#+ .+$/gm)
      .map((heading) => heading.replace(/^#+ /, "").toLowerCase().replace(/[^\w\s-]/g, "").replace(/\s/g, "-"));
    assert.ok(!anchor || anchors.includes(anchor), link);
  }
});

test("owner alerts: only production sends, and the public config names no recipient", () => {
  const config = read("wrangler.toml").replace(/^#.*$/gm, "");
  assert.deepEqual(config.match(/^\[.*(?:triggers|send_email)\]+$/gm), [
    "[env.production.triggers]", "[[env.production.send_email]]",
  ]);
  assert.match(config, /^crons = \["\d+ \* \* \* \*"\]$/m);
  assert.match(config, /^name = "ALERT_EMAIL"$/m);
  // The domain that is set up for sending in this Cloudflare account.
  assert.match(config, /^ALERT_EMAIL_FROM = "[\w-]+@mail\.jinnkunn\.com"$/m);
  assert.doesNotMatch(config, /destination_address|ALERT_EMAIL_TO/);
});
