"use client";

import { StatusBadge } from "@/components/site-admin/status/badge";
import { Card } from "@/components/ui/card";
import { fmtIso } from "@/components/site-admin/status/utils";
import type { StatusViewCoreProps } from "@/components/site-admin/status/view-types";

function formatPendingDeployReason(reason: string | null | undefined): string {
  const raw = String(reason || "").trim();
  if (raw === "ACTIVE_DEPLOYMENT_SOURCE_SHA_UNAVAILABLE") {
    return "Active deployment does not expose source sha";
  }
  if (raw === "ACTIVE_DEPLOYMENT_SHA_UNAVAILABLE") {
    return "Active deployment sha unavailable";
  }
  if (raw === "SOURCE_HEAD_UNAVAILABLE") {
    return "Source head sha unavailable";
  }
  return raw;
}

export function SiteAdminContentCard({ payload }: StatusViewCoreProps) {
  const hasDeployTarget = payload.env.hasDeployTarget || payload.env.hasDeployHookUrl;
  return (
    <Card className="site-admin-card">
      <div className="site-admin-card__title">Content</div>
      <dl className="site-admin-kv">
        <div className="site-admin-kv__row">
          <dt>Source Store</dt>
          <dd>
            <code className="code">{payload.source.storeKind}</code>
          </dd>
        </div>
        <div className="site-admin-kv__row">
          <dt>Source Repo</dt>
          <dd>
            {payload.source.repo ? <code className="code">{payload.source.repo}</code> : <span>—</span>}
          </dd>
        </div>
        <div className="site-admin-kv__row">
          <dt>Source Branch</dt>
          <dd>
            {payload.source.branch ? <code className="code">{payload.source.branch}</code> : <span>—</span>}
          </dd>
        </div>
        <div className="site-admin-kv__row">
          <dt>Source Head</dt>
          <dd>
            {payload.source.headSha ? <code className="code">{payload.source.headSha.slice(0, 12)}</code> : <span>—</span>}
          </dd>
        </div>
        <div className="site-admin-kv__row">
          <dt>Head Time</dt>
          <dd>
            {payload.source.headCommitTime ? (
              <code className="code">{fmtIso(payload.source.headCommitTime)}</code>
            ) : (
              <span>—</span>
            )}
          </dd>
        </div>
        <div className="site-admin-kv__row">
          <dt>Pending Deploy</dt>
          <dd>
            {payload.source.pendingDeploy === null ? (
              <>
                <span>—</span>
                <span className="site-admin-status__hint">
                  {" "}
                  {formatPendingDeployReason(payload.source.pendingDeployReason)}
                </span>
              </>
            ) : (
              <StatusBadge ok={!payload.source.pendingDeploy}>
                {payload.source.pendingDeploy ? "yes" : "no"}
              </StatusBadge>
            )}
          </dd>
        </div>
        <div className="site-admin-kv__row">
          <dt>Action</dt>
          <dd>
            {payload.source.pendingDeploy === true && hasDeployTarget ? (
              <span>Deploy recommended</span>
            ) : (
              <span>—</span>
            )}
          </dd>
        </div>
        <div className="site-admin-kv__row">
          <dt>Source Error</dt>
          <dd>{payload.source.error ? <span>{payload.source.error}</span> : <span>—</span>}</dd>
        </div>
        <div className="site-admin-kv__row">
          <dt>Routes</dt>
          <dd>{payload.content.routesDiscovered}</dd>
        </div>
        <div className="site-admin-kv__row">
          <dt>Search Index</dt>
          <dd>{typeof payload.content.searchIndexItems === "number" ? <span>{payload.content.searchIndexItems} items</span> : <span>—</span>}</dd>
        </div>
      </dl>
    </Card>
  );
}
