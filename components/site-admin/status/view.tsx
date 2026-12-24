"use client";

import type { StatusPayload } from "@/components/site-admin/status/types";
import { SiteAdminStatusBanner } from "@/components/site-admin/status/banner";
import { SiteAdminBuildCard } from "@/components/site-admin/status/build-card";
import { SiteAdminContentCard } from "@/components/site-admin/status/content-card";
import { SiteAdminRequirementsCard } from "@/components/site-admin/status/admin-requirements-card";
import { SiteAdminDiagnosticsCard } from "@/components/site-admin/status/diagnostics-card";
import { SiteAdminPreflightCard } from "@/components/site-admin/status/preflight-card";
import type { SiteAdminDeployResult } from "@jinnkunn/contracts/api";
import type { BannerState, ReadinessState } from "@/lib/site-admin/status-model";

type SiteAdminStatusViewProps = {
  payload: StatusPayload;
  banner: BannerState | null;
  deploymentLink: string;
  readiness: ReadinessState;
  deployBusy: boolean;
  deployRes: SiteAdminDeployResult | null;
  onDeploy: () => void;
};

export function SiteAdminStatusView({
  payload,
  banner,
  deploymentLink,
  readiness,
  deployBusy,
  deployRes,
  onDeploy,
}: SiteAdminStatusViewProps) {
  return (
    <>
      {banner ? (
        <SiteAdminStatusBanner
          payload={payload}
          banner={banner}
          deployBusy={deployBusy}
          deployRes={deployRes}
          onDeploy={onDeploy}
        />
      ) : null}
      <div className="site-admin-status__grid">
        <SiteAdminBuildCard payload={payload} deploymentLink={deploymentLink} />
        <SiteAdminContentCard payload={payload} />
        <SiteAdminRequirementsCard payload={payload} readiness={readiness} />
        <SiteAdminPreflightCard payload={payload} />
        <SiteAdminDiagnosticsCard payload={payload} />
      </div>
    </>
  );
}
