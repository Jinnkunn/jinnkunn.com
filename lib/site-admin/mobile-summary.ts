import type { BackupHealth } from "../shared/backup-health.ts";
import type { CalendarSync } from "../shared/calendar-sync-status.ts";
import type {
  SiteAdminNowData,
  SiteAdminStatusPayload,
} from "./api-types.ts";
import {
  buildSiteAdminReleaseProgress,
  selectActiveReleaseJob,
  type SiteAdminReleaseJobLike,
  type SiteAdminReleaseProgress,
  type SiteAdminReleaseRunnerLike,
} from "./release-progress.ts";

export type SiteAdminMobileStatusLike = Omit<SiteAdminStatusPayload, "ok"> & {
  ok?: true;
};

export type SiteAdminMobileReleaseActionKind =
  | "smart-release"
  | "watch-release"
  | "refresh"
  | "noop";

export type SiteAdminMobileJobLike = SiteAdminReleaseJobLike;

export type SiteAdminMobileRunnerLike = SiteAdminReleaseRunnerLike;

export type SiteAdminMobileSummary = {
  /** Null when it could not be read. */
  backup: BackupHealth | null;
  generatedAt: string;
  site: {
    name: string;
    environment: string;
    runtime: string;
  };
  now: {
    text: string;
    context: string;
    location: string;
    updatedAt: string;
    historyCount: number;
  };
  calendar: {
    generatedAt: string;
    eventCount: number;
    rangeStartsAt: string;
    rangeEndsAt: string;
    /**
     * Last upload from the calendar app; absent if it could not be read.
     * `generatedAt` is not that time: saving calendar settings moves it too.
     */
    sync?: CalendarSync;
  };
  content: {
    posts: number;
    pages: number;
  };
  release: {
    headline: string;
    detail: string;
    recommendedAction: {
      kind: SiteAdminMobileReleaseActionKind;
      label: string;
      destructive: boolean;
    };
    runningJob: SiteAdminMobileJobLike | null;
    latestJob: SiteAdminMobileJobLike | null;
    runners: SiteAdminMobileRunnerLike[];
    progress?: SiteAdminReleaseProgress | null;
  };
  source: {
    storeKind: string;
    branch: string;
    codeSha: string;
    contentSha: string;
    pendingDeploy: boolean | null;
    deployableVersionReady: boolean | null;
  };
  livePublication?: SiteAdminStatusPayload["livePublication"];
};

export type BuildSiteAdminMobileSummaryInput = {
  backup?: BackupHealth | null;
  calendar?: {
    generatedAt?: string;
    eventCount?: number;
    rangeStartsAt?: string;
    rangeEndsAt?: string;
    sync?: CalendarSync;
  };
  content?: {
    posts?: number;
    pages?: number;
  };
  generatedAt?: string;
  jobs?: SiteAdminMobileJobLike[];
  now?: SiteAdminNowData | null;
  runners?: SiteAdminMobileRunnerLike[];
  status?: SiteAdminMobileStatusLike | null;
};

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function shortSha(value: unknown): string {
  return str(value).slice(0, 7);
}

function boolOrNull(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function latestJob(jobs: SiteAdminMobileJobLike[]): SiteAdminMobileJobLike | null {
  return jobs[0] ?? null;
}

function releaseState(input: {
  job: SiteAdminMobileJobLike | null;
  status: SiteAdminMobileStatusLike | null;
}): Omit<SiteAdminMobileSummary["release"], "progress"> {
  const { job, status } = input;
  if (job) {
    const label = job.status === "queued" ? "Queued" : "Running";
    return {
      headline: `${label}: ${job.script}`,
      detail: job.phase || "Release job is active.",
      recommendedAction: {
        kind: "watch-release",
        label: "View Release",
        destructive: false,
      },
      runningJob: job,
      latestJob: null,
      runners: [],
    };
  }

  if (!status) {
    return {
      headline: "Status unavailable",
      detail: "Refresh before running a release.",
      recommendedAction: {
        kind: "refresh",
        label: "Refresh",
        destructive: false,
      },
      runningJob: null,
      latestJob: null,
      runners: [],
    };
  }

  const source = status.source;
  const needsRelease =
    source.pendingDeploy === true || source.deployableVersionReady === false;
  if (needsRelease) {
    return {
      headline: "Release needed",
      detail:
        source.deployableVersionReady === false
          ? source.deployableVersionReason || "Staging code needs a fresh deploy."
          : source.pendingDeployReason || "Saved content is ahead of the active deployment.",
      recommendedAction: {
        kind: "smart-release",
        label: "Smart Release",
        destructive: false,
      },
      runningJob: null,
      latestJob: null,
      runners: [],
    };
  }

  const liveVerified = source.storeKind === "db" && Boolean(status.livePublication?.verifiedAt);
  const unconfirmed = source.pendingDeploy === null && !liveVerified;
  return {
    headline: unconfirmed ? "Status unavailable" : liveVerified ? "Live snapshot verified" : "Up to date",
    detail: unconfirmed ? (source.pendingDeployReason || "There is no matching verification receipt for the live snapshot.")
      : liveVerified ? "Saved database drafts are reviewed separately." : "No mobile release action is needed.",
    recommendedAction: {
      kind: unconfirmed ? "refresh" : "noop",
      label: unconfirmed ? "Refresh" : "Current",
      destructive: false,
    },
    runningJob: null,
    latestJob: null,
    runners: [],
  };
}

export function buildSiteAdminMobileSummary(
  input: BuildSiteAdminMobileSummaryInput,
): SiteAdminMobileSummary {
  const status = input.status ?? null;
  const source = status?.source;
  const jobs = input.jobs ?? [];
  const running = selectActiveReleaseJob(jobs);
  const release = releaseState({ job: running, status });
  const now = input.now;
  const calendar = input.calendar ?? {};
  const generatedAt = input.generatedAt || new Date().toISOString();
  const generatedAtMs = Date.parse(generatedAt);
  const runners = input.runners ?? [];

  return {
    ...(status?.livePublication ? { livePublication: status.livePublication } : {}),
    backup: input.backup ?? null,
    generatedAt,
    site: {
      name: status?.content?.siteName || "jinkunchen.com",
      environment: status?.build?.branch || source?.branch || "",
      runtime: status?.env?.runtimeProvider || "unknown",
    },
    now: {
      text: str(now?.current?.text),
      context: str(now?.current?.context),
      location: str(now?.current?.location),
      updatedAt: str(now?.current?.updatedAt),
      historyCount: now?.updates?.length ?? 0,
    },
    calendar: {
      generatedAt: str(calendar.generatedAt),
      eventCount: Number(calendar.eventCount || 0),
      rangeStartsAt: str(calendar.rangeStartsAt),
      rangeEndsAt: str(calendar.rangeEndsAt),
      ...(calendar.sync ? { sync: calendar.sync } : {}),
    },
    content: {
      posts: Number(input.content?.posts || 0),
      pages: Number(input.content?.pages || 0),
    },
    release: {
      ...release,
      latestJob: latestJob(jobs),
      runners,
      progress: running
        ? buildSiteAdminReleaseProgress({
            job: running,
            jobs,
            runners,
            now: Number.isFinite(generatedAtMs) ? generatedAtMs : Date.now(),
          })
        : null,
    },
    source: {
      storeKind: str(source?.storeKind),
      branch: str(source?.contentBranch || source?.branch),
      codeSha: shortSha(source?.codeSha),
      contentSha: shortSha(source?.contentSha),
      pendingDeploy: boolOrNull(source?.pendingDeploy),
      deployableVersionReady: boolOrNull(source?.deployableVersionReady),
    },
  };
}
