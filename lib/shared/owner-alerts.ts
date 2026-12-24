// Decides which emails the owner gets when a background job of the site, or a
// service on the status page, stops. This file judges and writes the texts.
// cloudflare/owner-alerts.mjs reads the data every hour, sends, and remembers what
// was sent. The setup is described in docs/runbooks/owner-alerts.md.

import { backupHealth, type BackupReport } from "./backup-health.ts";
import { calendarSyncState, type CalendarSync } from "./calendar-sync-status.ts";

export type AlertMail = { subject: string; text: string };

/** What one check found. A check that cannot tell must not return a finding. */
export type Finding = {
  /** What was checked. This is the key in the table `open_alerts`. */
  topic: string;
  /** Left out if everything is fine. */
  problem?: {
    /** A new reason counts as a new problem, which gets its own email. */
    reason: string;
    mail: AlertMail;
    /** How long the problem has to last before the first email. */
    graceMs?: number;
    /** False where a daily reminder would not help. */
    remind?: boolean;
  };
  recovered: AlertMail;
};

/** A problem from an earlier run that is not solved yet. */
export type OpenAlert = {
  reason: string;
  since: number;
  /** Null while nobody has been told. */
  sentAt: number | null;
};

export type ReleaseJob = {
  id: string;
  action: string;
  status: string;
  updatedAt: number;
  finishedAt: number | null;
};

/** The fields used from GitHub's list of workflow runs. */
export type WorkflowRun = {
  id: number;
  conclusion: string | null;
  updated_at: string;
  html_url: string;
};

/** A service on the status page, which checks each of them once a minute. */
export type WatchedService = {
  name: string;
  /** The page says `unknown` when its last check is too old. */
  status: string;
  /** The checks of the last hour. Their times are in seconds. */
  heartbeats: { checked_at: number; status: string }[];
};

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

// Runs start an hour apart, but not to the second. With a full day here, the
// reminder would come an hour later every day.
const REMIND_AFTER_MS = DAY_MS - HOUR_MS / 2;
const RUNNER_SILENT_MS = HOUR_MS;
const JOB_STUCK_MS = HOUR_MS;
// A failed release is often left alone on purpose, so the reminders stop.
const FAILED_JOB_MAX_AGE_MS = 3 * DAY_MS;
// The check runs on Mondays, and GitHub can start it a day late.
const WEEKLY_CHECK_MAX_AGE_MS = 9 * DAY_MS;
// Most outages end by themselves within minutes.
const SERVICE_DOWN_MS = HOUR_MS / 2;

const RUNBOOKS = "https://github.com/Jinnkunn/jinnkunn.com/blob/main/docs/runbooks";
export const WEEKLY_CHECK_URL =
  "https://github.com/Jinnkunn/jinnkunn.com/actions/workflows/prod-smoke.yml";
export const STATUS_PAGE = "https://status.jinnkunn.com";

/** Which email is due, and what to remember. `next: null` forgets the problem. */
export function decideAlert(
  { problem, recovered }: Finding,
  open: OpenAlert | undefined,
  now: number,
): { mail: AlertMail | null; next: OpenAlert | null } | null {
  const told = open !== undefined && open.sentAt !== null;
  if (!problem) return open ? { mail: told ? recovered : null, next: null } : null;

  const { graceMs = 0, mail, reason, remind = true } = problem;
  const same = open?.reason === reason ? open : null;
  if (same?.sentAt) {
    if (!remind || now - same.sentAt < REMIND_AFTER_MS) return null;
    return {
      mail: { ...mail, subject: `还没修好：${mail.subject}` },
      next: { ...same, sentAt: now },
    };
  }
  const since = same?.since ?? now;
  if (!told && now - since < graceMs) {
    return same ? null : { mail: null, next: { reason, since, sentAt: null } };
  }
  return { mail, next: { reason, since, sentAt: now } };
}

const clock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "America/Halifax",
  month: "long",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function when(value: string | number | null | undefined, now: number): string {
  const time = typeof value === "string" ? Date.parse(value) : (value ?? NaN);
  if (Number.isNaN(time)) return "没有记录";
  const hours = Math.floor(Math.abs(now - time) / HOUR_MS);
  const length =
    hours < 1 ? "不到 1 小时" : hours < 48 ? `${hours} 小时` : `${Math.floor(hours / 24)} 天`;
  return `${clock.format(time)}（${length}${time > now ? "后" : "前"}）`;
}

function writeMail(subject: string, facts: string[], advice?: string): AlertMail {
  const text = [
    facts.join("\n"),
    ...(advice ? [`怎么办：${advice}`] : []),
    "网站后台：https://jinkunchen.com/site-admin\n这封信由网站自动发出，不能回复。时间是 Halifax 当地时间。",
  ].join("\n\n");
  return { subject, text };
}

export function judgeCalendar(
  sync: Pick<CalendarSync, "lastSyncedAt" | "loginExpiresAt">,
  now: number,
): Finding {
  const { lastSyncedAt, loginExpiresAt } = sync;
  const facts = [`最后一次同步：${when(lastSyncedAt, now)}`];
  if (loginExpiresAt) facts.push(`网站登录到期：${when(loginExpiresAt, now)}`);
  const signIn = "在 Mac 上打开 Jinnkunn Docs，进入“设置 > 网站日历”，重新登录";
  const finding = { topic: "calendar", recovered: writeMail("已恢复：网站日历", facts) };

  const state = calendarSyncState(sync, now);
  if (state === "ok") return finding;
  if (state === "sign-in-soon") {
    const advice = `它平时会自己续期，这次没有。到期后日历会停止更新，请提前${signIn}。`;
    const mail = writeMail("网站日历的登录快到期了", facts, advice);
    return { ...finding, problem: { reason: state, mail } };
  }
  if (state === "sign-in-ended") {
    const mail = writeMail("网站日历的登录已到期", facts, `${signIn}。`);
    return { ...finding, problem: { reason: state, mail } };
  }
  const signedIn = loginExpiresAt !== null && Date.parse(loginExpiresAt) > now;
  const advice = signedIn
    ? `先看 Mac 是否开着、能上网，Jinnkunn Docs 是否在运行。都正常的话，${signIn}。`
    : `${signIn}。`;
  const mail = writeMail("网站日历超过 24 小时没有同步", facts, advice);
  return { ...finding, problem: { reason: "late", mail } };
}

const BACKUP_STAGES: Record<string, string> = {
  "backup folder": "打开备份文件夹",
  "clean-up": "清理旧备份",
  check: "核对备份",
  database: "读取数据库",
  media: "下载图片和文件",
};

export function judgeBackup(report: BackupReport | null, now: number): Finding {
  const facts = [`最新的完整备份：${when(report?.lastBackup?.at, now)}`];
  const finding = { topic: "backup", recovered: writeMail("已恢复：网站备份", facts) };
  const runbook = `${RUNBOOKS}/production-backup.md#when-a-backup-fails-or-is-late`;

  const { state } = backupHealth(report, now);
  if (state === "ok") return finding;
  if (state === "failed") {
    const stage = report?.failedStage ?? "";
    const mail = writeMail(
      "网站备份失败",
      [`停在这一步：${BACKUP_STAGES[stage] ?? stage}`, ...facts],
      `先不用管，Mac mini 明天早上会自动重试。如果又收到提醒，按手册查原因：${runbook}`,
    );
    return { ...finding, problem: { reason: `failed:${stage}`, mail } };
  }
  const advice = `看 Mac mini 是否开着、能上网。都正常的话，按手册查原因：${runbook}`;
  const mail = writeMail("网站备份已过期", facts, advice);
  return { ...finding, problem: { reason: "overdue", mail } };
}

// Actions that only look, such as `status`, are left out on purpose.
const RELEASES: Record<string, string> = {
  "deploy-staging-code": "更新测试网站的代码",
  "promote-production-code": "更新正式网站的代码",
  "publish-content-production": "发布内容到正式网站",
  "publish-content-production-from-staging": "用测试网站的内容更新正式网站",
  "publish-content-staging": "发布内容到测试网站",
  "publish-now-production-from-staging": "更新正式网站的 Now 页",
  "smart-release": "整站发布",
};

function judgeRunner(seenAt: number | null, now: number): Finding {
  const facts = [`最后一次联系：${when(seenAt, now)}`];
  const finding = { topic: "runner", recovered: writeMail("已恢复：Mac mini 上的发布程序", facts) };
  if (now - (seenAt ?? 0) <= RUNNER_SILENT_MS) return finding;
  const mail = writeMail(
    "Mac mini 上的发布程序失联",
    [...facts, "恢复之前，后台不能发布，每周备份也可能停了。"],
    `看 Mac mini 是否开着、能上网。都正常的话，按手册重启它：${RUNBOOKS}/release-runner.md#mac-mini-launchagent`,
  );
  return { ...finding, problem: { reason: "silent", mail } };
}

function judgeRelease(job: ReleaseJob, runnerWorks: boolean, now: number): Finding | null {
  const name = RELEASES[job.action];
  if (!name) return null;
  const finding = {
    topic: `release:${job.action}`,
    recovered: writeMail(`已恢复：${name}`, [`最近一次已成功：${when(job.finishedAt, now)}`]),
  };
  if (job.status === "succeeded") return finding;

  const look = "打开后台的 Publish，";
  if (job.status === "failed") {
    const failedAt = job.finishedAt ?? job.updatedAt;
    if (now - failedAt > FAILED_JOB_MAX_AGE_MS) return null;
    const facts = [`失败时间：${when(failedAt, now)}`];
    const mail = writeMail(`没有成功：${name}`, facts, `${look}展开 Publishing history 看原因，改好后再发布一次。`);
    return { ...finding, problem: { reason: job.id, mail } };
  }
  // Queued or running. If the runner is silent, its own email covers this.
  if (!runnerWorks || now - job.updatedAt <= JOB_STUCK_MS) return null;
  const facts = [`最后一次进展：${when(job.updatedAt, now)}`];
  const mail = writeMail(`卡住了：${name}`, facts, `${look}看它停在哪一步。`);
  return { ...finding, problem: { reason: job.id, mail } };
}

/** `jobs` holds the newest job of each action, without canceled ones. */
export function judgeReleases(
  jobs: ReleaseJob[],
  runnerSeenAt: number | null,
  now: number,
): Finding[] {
  const runner = judgeRunner(runnerSeenAt, now);
  return [runner, ...jobs.flatMap((job) => judgeRelease(job, !runner.problem, now) ?? [])];
}

const FAILED_RUN = new Set(["failure", "startup_failure", "timed_out"]);

/** `runs` holds the latest finished runs, newest first. */
export function judgeWeeklyCheck(runs: WorkflowRun[], now: number): Finding[] {
  // A canceled run says nothing about the site.
  const run = runs.find(
    ({ conclusion }) => conclusion === "success" || FAILED_RUN.has(String(conclusion)),
  );
  if (!run) return [];
  const facts = [`检查时间：${when(run.updated_at, now)}`];
  const finding = { topic: "weekly-check", recovered: writeMail("已恢复：每周质量检查", facts) };
  // The next result comes in a week, so a daily reminder would only be noise.
  const remind = false;
  if (now - Date.parse(run.updated_at) > WEEKLY_CHECK_MAX_AGE_MS) {
    const advice = `看它是否被 GitHub 停用，停用了就重新打开：${WEEKLY_CHECK_URL}`;
    const mail = writeMail("每周质量检查很久没有运行", facts, advice);
    return [{ ...finding, problem: { reason: "overdue", mail, remind } }];
  }
  if (run.conclusion === "success") return [finding];
  const advice = `网站不一定坏了，先看是哪一步没有通过：${run.html_url}`;
  const mail = writeMail("每周质量检查没有通过", facts, advice);
  return [{ ...finding, problem: { reason: `failed:${run.id}`, mail, remind } }];
}

const SERVICE_STATES = new Set(["up", "down", "maintenance", "paused"]);

/** One email covers all services. Throws if the page does not know how they are. */
export function judgeStatusPage(services: WatchedService[], now: number): Finding[] {
  const down = services
    .filter(({ status }) => status === "down")
    .map(({ name, heartbeats }) => {
      const good = heartbeats.filter(({ status }) => status === "up");
      // Zero if no check went well in the last hour.
      return { name, workedAt: Math.max(0, ...good.map(({ checked_at }) => checked_at)) * 1000 };
    });
  const recovered = writeMail("已恢复：状态页上的服务", [`现在没有停着的服务：${STATUS_PAGE}`]);
  const finding = { topic: "status-page", recovered };

  const stopped = down.filter(({ workedAt }) => now - workedAt >= SERVICE_DOWN_MS);
  if (stopped.length > 0) {
    const names = stopped.map(({ name }) => name).join("、");
    const facts = stopped.map(({ name, workedAt }) =>
      workedAt ? `${name}：最后一次正常是 ${when(workedAt, now)}` : `${name}：已经停了超过 1 小时`,
    );
    const advice = `几项一起停，多半是它们所在的电脑或网络断了。只停一项，就看那一项自己的程序。如果是有意关掉的，在状态页后台把它暂停，就不再提醒。详情：${STATUS_PAGE}`;
    const mail = writeMail(`${names} 停了`, facts, advice);
    return [{ ...finding, problem: { reason: names, mail } }];
  }
  if (services.length === 0 || !services.every(({ status }) => SERVICE_STATES.has(status))) {
    throw new Error("the status page does not know how every service is");
  }
  // A short outage is not a problem yet, but it is not "fine" either.
  return down.length > 0 ? [] : [finding];
}

const DATABASE = {
  advice: `可能是数据库出了故障。先看 https://www.cloudflarestatus.com ，再按手册查日志：${RUNBOOKS}/owner-alerts.md`,
  graceHours: 3,
  remind: true,
};
const SOURCES = {
  calendar: { ...DATABASE, name: "网站日历的状态" },
  release: { ...DATABASE, name: "发布和备份的状态" },
  "weekly-check": {
    // All Workers share a few addresses, so GitHub often refuses for a while.
    advice: `可能只是 GitHub 限制了访问次数，不代表检查没有通过。结果可以直接看：${WEEKLY_CHECK_URL}`,
    graceHours: 48,
    name: "每周质量检查的结果",
    remind: false,
  },
  "status-page": {
    advice: `先看状态页能不能打开：${STATUS_PAGE} 。能打开的话，按手册查日志：${RUNBOOKS}/owner-alerts.md`,
    graceHours: 3,
    name: "状态页",
    remind: true,
  },
};
export type AlertSource = keyof typeof SOURCES;

/** Not being able to look is a problem of its own. It never counts as "fine". */
export function judgeSource(source: AlertSource, readable: boolean): Finding {
  const { advice, graceHours, name, remind } = SOURCES[source];
  const finding = {
    topic: `unreadable:${source}`,
    recovered: writeMail(`已恢复：又能读到${name}`, ["之后有问题会照常提醒。"]),
  };
  if (readable) return finding;
  const facts = [`已经超过 ${graceHours} 小时没有读到，所以现在不知道它是否正常。`];
  const mail = writeMail(`读不到${name}`, facts, advice);
  return { ...finding, problem: { reason: "unreadable", mail, graceMs: graceHours * HOUR_MS, remind } };
}

/** A row with this topic, added by hand, asks for a test. */
export const TEST_TOPIC = "test";

/** One run sends the first test email. The next run sends the second and removes the row. */
export function judgeTest({ reason, sentAt }: OpenAlert): Finding {
  const finding = {
    topic: TEST_TOPIC,
    recovered: writeMail("已恢复：测试提醒", ["两封测试邮件都到了，提醒可以正常使用。"]),
  };
  if (sentAt !== null) return finding;
  const mail = writeMail("测试提醒", ["收到这封信，说明网站能发出提醒。大约一小时后还有一封“已恢复”。"]);
  return { ...finding, problem: { reason, mail } };
}
