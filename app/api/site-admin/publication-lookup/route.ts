import type { NextRequest } from "next/server";

import { lookUpPublication } from "@/lib/server/publication-lookup";
import {
  apiError,
  apiPayloadOk,
  readSiteAdminJsonCommand,
  withSiteAdminContext,
} from "@/lib/server/site-admin-api";
import { PAPER_ID_HINT, parsePaperId, type PaperId } from "@/lib/shared/publication-lookup";
import type { ParseResult } from "@/lib/site-admin/request-types";

export const runtime = "nodejs";

/** Per minute. arXiv asks for at most one request every three seconds. */
const RATE_LIMIT = { namespace: "site-admin-publication-lookup", maxRequests: 20 };

/** Takes the identifier itself. The editor has already found it in what was pasted. */
function parseCommand({ id }: Record<string, unknown>): ParseResult<PaperId> {
  const paper = typeof id === "string" ? parsePaperId(id) : null;
  if (!paper || paper.id !== id) return { ok: false, error: PAPER_ID_HINT, status: 400 };
  return { ok: true, value: paper };
}

export async function POST(req: NextRequest) {
  return withSiteAdminContext(
    req,
    async () => {
      const parsed = await readSiteAdminJsonCommand(req, parseCommand);
      if (!parsed.ok) return parsed.res;
      const result = await lookUpPublication(parsed.value);
      if (!result.ok) return apiError(result.error, { status: result.status, code: result.code });
      return apiPayloadOk({ paper: result.paper });
    },
    { rateLimit: RATE_LIMIT },
  );
}
