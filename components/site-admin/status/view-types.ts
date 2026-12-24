import type { StatusPayload } from "@/components/site-admin/status/types";
import type { ReadinessState } from "@/lib/site-admin/status-model";

export type StatusViewCoreProps = {
  payload: StatusPayload;
};

export type StatusViewDerivedProps = {
  readiness: ReadinessState;
  deploymentLink: string;
};
