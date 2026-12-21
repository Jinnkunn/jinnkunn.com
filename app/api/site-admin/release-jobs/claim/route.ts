import type { NextRequest } from "next/server";

import { apiError, apiPayloadOk } from "@/lib/server/site-admin-api";
import { requireReleaseAgent } from "@/lib/server/release-agent-auth";
import { claimReleaseJob, saveBackupReport } from "@/lib/server/release-jobs-service";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const auth = requireReleaseAgent(req);
  if (!auth.ok) return auth.res;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const agentId =
    typeof body.agentId === "string" && body.agentId.trim()
      ? body.agentId.trim()
      : auth.agentId;
  if (body.backup) {
    // A problem with this report must not keep the agent from its jobs.
    await saveBackupReport({ report: body.backup }).catch(() => undefined);
  }
  const out = await claimReleaseJob({
    agentId,
    capabilities: Array.isArray(body.capabilities) ? body.capabilities : undefined,
    preferredJobId: body.preferredJobId,
  });
  if (!out.ok) return apiError(out.error, { status: out.status, code: out.code });
  return apiPayloadOk(out.data);
}
