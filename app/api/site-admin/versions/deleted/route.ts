import type { NextRequest } from "next/server";
import { DocumentOperationUnsupportedError } from "@jinnkunn/document-repository";

import { getDocumentRepository } from "@/lib/server/content-store-resolver";
import {
  apiError,
  apiPayloadOk,
  withSiteAdminContext,
} from "@/lib/server/site-admin-api";
import { toDeletedItem } from "@/lib/site-admin/deleted-items";

export const runtime = "nodejs";

const RATE_LIMIT = { namespace: "site-admin-versions-deleted" };

/** Deleted posts or pages, latest first. `POST /api/site-admin/versions`
 * restores one when `expectedFileSha` is empty. */
export async function GET(req: NextRequest) {
  return withSiteAdminContext(
    req,
    async () => {
      const kind = new URL(req.url).searchParams.get("kind");
      if (kind !== "posts" && kind !== "pages") {
        return apiError("kind must be posts or pages", { status: 400, code: "BAD_REQUEST" });
      }
      try {
        const documents = await getDocumentRepository().listDeleted(kind);
        return apiPayloadOk({
          items: documents.map(toDeletedItem).filter((item) => item !== null),
        });
      } catch (error) {
        if (!(error instanceof DocumentOperationUnsupportedError)) throw error;
        return apiError("Deleted items are only kept when content is saved in the database.", {
          status: 501,
          code: "DELETED_ITEMS_UNSUPPORTED",
        });
      }
    },
    { rateLimit: RATE_LIMIT },
  );
}
