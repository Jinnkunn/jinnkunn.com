import type { SiteAdminStatusPayload } from "./api-types.ts";

export type ReadinessState = {
  ok: boolean;
  reason: string;
  okHint?: string;
};

export type BannerState = {
  kind: "ok" | "warn";
  title: string;
  detail: string;
};

export type SiteAdminStatusDerived = {
  deploymentLink: string;
  readiness: ReadinessState;
  banner: BannerState | null;
};

export function deriveReadinessState(payload: SiteAdminStatusPayload | null): ReadinessState {
  const env = payload?.env;
  if (!env) return { ok: true, reason: "" };

  const parts: string[] = [];
  const okParts: string[] = [];

  if (!env.hasNextAuthSecret) parts.push("Missing NEXTAUTH_SECRET");
  else okParts.push("Auth secret");

  const adminAllowlistCount = env.githubAllowlistCount + env.adminEmailAllowlistCount;
  if (adminAllowlistCount <= 0) parts.push("Empty admin allowlist");
  else okParts.push("Admin allowlist");

  if (!(env.hasDeployTarget || env.hasDeployHookUrl)) parts.push("Missing deploy target");
  else okParts.push("Deploy target");

  okParts.push("Feature flags");

  return { ok: parts.length === 0, reason: parts.join("; "), okHint: okParts.join(", ") };
}

export function deriveStatusBanner(
  payload: SiteAdminStatusPayload | null,
  readiness: ReadinessState,
): BannerState | null {
  if (!payload) return null;

  const parts: string[] = [];
  if (!readiness.ok) parts.push(readiness.reason ? `Admin: ${readiness.reason}` : "Admin: needs setup");
  if (payload.source.pendingDeploy === true) {
    const head = payload.source.headSha ? payload.source.headSha.slice(0, 7) : "latest source";
    parts.push(`Deploy: pending (${head})`);
  } else if (payload.source.pendingDeploy === null && payload.source.pendingDeployReason) {
    parts.push(`Deploy: status unavailable (${payload.source.pendingDeployReason})`);
  }
  if (payload.source.error) {
    parts.push(`Source: ${payload.source.error}`);
  }
  if (payload?.preflight) {
    const pre = payload.preflight;
    const preParts: string[] = [];
    if (!pre.routeOverrides.ok) preParts.push("route overrides");
    if (!pre.navigation.ok) preParts.push("nav links");
    if (preParts.length > 0) parts.push(`Preflight: ${preParts.join(", ")}`);
  }

  if (!parts.length) {
    return {
      kind: "ok",
      title: "Up-to-date",
      detail: "This deployment looks consistent with the latest content + config.",
    };
  }
  return {
    kind: "warn",
    title: "Attention Needed",
    detail: parts.join(" · "),
  };
}

export function deriveDeploymentLink(payload: SiteAdminStatusPayload | null): string {
  const url = payload?.build?.deploymentUrl?.trim() || payload?.build?.vercelUrl?.trim() || "";
  if (!url) return "";
  return url.startsWith("http") ? url : `https://${url}`;
}

export function deriveSiteAdminStatus(payload: SiteAdminStatusPayload | null): SiteAdminStatusDerived {
  const readiness = deriveReadinessState(payload);
  const banner = deriveStatusBanner(payload, readiness);
  const deploymentLink = deriveDeploymentLink(payload);
  return { readiness, banner, deploymentLink };
}
