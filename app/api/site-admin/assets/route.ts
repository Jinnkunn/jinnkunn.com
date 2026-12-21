import type { NextRequest } from "next/server";

import {
  apiError,
  apiPayloadOk,
  fromParsedCommand,
  readSiteAdminJsonCommand,
  withSiteAdminContext,
} from "@/lib/server/site-admin-api";
import { writeSiteAdminAuditLog } from "@/lib/server/site-admin-audit-log";
import {
  AssetsValidationError,
  deleteAsset,
  listAssets,
  listBucketFiles,
  uploadAsset,
} from "@/lib/server/assets-store";
import { readBytesWithLimit } from "@/lib/server/request-guards";
import {
  ASSET_FILENAME_HEADER,
  MAX_PDF_BYTES,
  PDF_MIME_TYPE,
  PDF_TOO_LARGE_MESSAGE,
} from "@/lib/shared/pdf-assets";
import type { ParseResult } from "@/lib/site-admin/request-types";
import { loadAssetUsage } from "@/lib/server/asset-reference-service";

export const runtime = "nodejs";

const RATE_LIMIT = { namespace: "site-admin-assets", maxRequests: 20 };
const ASSET_UPLOAD_BODY_MAX_BYTES = 8 * 1024 * 1024;

type UploadCommand = {
  filename?: string;
  contentType: string;
  data: Uint8Array;
};

const DATA_URL_RE = /^data:([^;]+);base64,([\s\S]+)$/;

function parseUploadCommand(
  body: Record<string, unknown>,
): ParseResult<UploadCommand> {
  const filenameRaw = typeof body.filename === "string" ? body.filename.trim() : "";
  const filename = filenameRaw || undefined;
  const rawBase64 = typeof body.base64 === "string" ? body.base64.trim() : "";
  const rawData = typeof body.data === "string" ? body.data.trim() : "";
  const data = rawBase64 || rawData;
  if (!data)
    return { ok: false, error: "base64 data is required", status: 400 };
  let contentType =
    typeof body.contentType === "string" ? body.contentType.trim() : "";

  // Accept a data URL shape and peel off the prefix.
  const dataUrl = DATA_URL_RE.exec(data);
  const payload = dataUrl ? dataUrl[2] : data;
  if (dataUrl && !contentType) contentType = dataUrl[1];

  if (!contentType)
    return { ok: false, error: "contentType is required", status: 400 };

  const base64 = payload.replace(/\s+/g, "");
  return {
    ok: true,
    value: { filename, contentType, data: Uint8Array.from(Buffer.from(base64, "base64")) },
  };
}

/**
 * A PDF is sent as the request body itself. A Worker has 128 MB of memory:
 * measured in the built Worker, a 20 MB file takes it to 78 MB this way, and
 * to 110 MB or more as base64 in JSON.
 */
async function readPdfUpload(req: Request): Promise<ParseResult<UploadCommand>> {
  const body = await readBytesWithLimit(req, MAX_PDF_BYTES);
  if (!body.ok) {
    return body.reason === "body-too-large"
      ? { ok: false, error: PDF_TOO_LARGE_MESSAGE, status: 413 }
      : { ok: false, error: "The upload was cut off. Upload the file again.", status: 400 };
  }
  let filename: string | undefined;
  try {
    filename = decodeURIComponent(req.headers.get(ASSET_FILENAME_HEADER) || "").trim() || undefined;
  } catch {
    // Not URL-encoded. The name is only a label, so go on without it.
  }
  return { ok: true, value: { filename, contentType: PDF_MIME_TYPE, data: body.data } };
}

type DeleteCommand = {
  key: string;
  version: string;
};

function parseDeleteCommand(
  body: Record<string, unknown>,
): ParseResult<DeleteCommand> {
  const key = typeof body.key === "string" ? body.key.trim() : "";
  const version = typeof body.version === "string" ? body.version.trim() : "";
  if (!key) return { ok: false, error: "key is required", status: 400 };
  if (!version) return { ok: false, error: "version is required", status: 400 };
  return { ok: true, value: { key, version } };
}

export async function GET(req: NextRequest) {
  return withSiteAdminContext(
    req,
    async () => {
      if (new URL(req.url).searchParams.get("scope") === "bucket") {
        return apiPayloadOk({ files: await listBucketFiles() });
      }
      const assets = await listAssets();
      const usage = await loadAssetUsage(assets);
      return apiPayloadOk({
        assets: assets.map((asset) => ({
          key: asset.key,
          url: asset.url,
          filename: asset.filename,
          size: asset.size,
          contentType: asset.contentType,
          version: asset.sha,
          uploadedAt: asset.uploadedAt,
          usageVerified: usage.verified,
          references: usage.references[asset.key] || [],
        })),
      });
    },
    { rateLimit: RATE_LIMIT },
  );
}

export async function POST(req: NextRequest) {
  return withSiteAdminContext(
    req,
    async (ctx) => {
      const parsed = req.headers.get("content-type") === PDF_MIME_TYPE
        ? fromParsedCommand(await readPdfUpload(req))
        : await readSiteAdminJsonCommand(req, parseUploadCommand, {
            maxBytes: ASSET_UPLOAD_BODY_MAX_BYTES,
          });
      if (!parsed.ok) return parsed.res;
      const { filename, contentType, data } = parsed.value;

      let result: "success" | "error" = "success";
      let code = "OK";
      let message = "";
      let status = 201;
      try {
        const uploaded = await uploadAsset({ filename, contentType, data });
        await writeSiteAdminAuditLog({
          actor: ctx.login,
          action: "assets.upload",
          endpoint: "/api/site-admin/assets",
          method: "POST",
          status,
          result,
          code,
          message,
          metadata: {
            key: uploaded.key,
            url: uploaded.url,
            size: uploaded.size,
            contentType: uploaded.contentType,
          },
        });
        return apiPayloadOk(
          {
            key: uploaded.key,
            url: uploaded.url,
            size: uploaded.size,
            contentType: uploaded.contentType,
            version: uploaded.sha,
          },
          { status },
        );
      } catch (err) {
        if (err instanceof AssetsValidationError) {
          result = "error";
          code = "BAD_REQUEST";
          message = err.message;
          status = 400;
        } else {
          result = "error";
          code = "ASSET_UPLOAD_FAILED";
          message = err instanceof Error ? err.message : "unexpected error";
          status = 500;
        }
        await writeSiteAdminAuditLog({
          actor: ctx.login,
          action: "assets.upload",
          endpoint: "/api/site-admin/assets",
          method: "POST",
          status,
          result,
          code,
          message,
          metadata: { filename: filename ?? null, contentType },
        });
        return apiError(message, { status, code });
      }
    },
    { rateLimit: RATE_LIMIT },
  );
}

export async function DELETE(req: NextRequest) {
  return withSiteAdminContext(
    req,
    async (ctx) => {
      const parsed = await readSiteAdminJsonCommand(req, parseDeleteCommand);
      if (!parsed.ok) return parsed.res;
      const { key, version } = parsed.value;

      let result: "success" | "error" = "success";
      let code = "OK";
      let message = "";
      let status = 200;
      try {
        const assets = await listAssets();
        const asset = assets.find((item) => item.key === key);
        if (!asset) return apiError("Asset not found. Refresh the media library.", { status: 404, code: "ASSET_NOT_FOUND" });
        const usage = await loadAssetUsage([asset]);
        if (!usage.verified) return apiError("Could not verify draft and published references in both environments. No file was deleted. Retry after refreshing.", { status: 503, code: "ASSET_USAGE_UNAVAILABLE" });
        const references = usage.references[key] || [];
        if (references.length) return apiError(`This file is still used by ${references.length} draft or published document(s). Remove those references and publish the changes before deleting it.`, { status: 409, code: "ASSET_IN_USE" });
        await deleteAsset(key, version);
        await writeSiteAdminAuditLog({
          actor: ctx.login,
          action: "assets.delete",
          endpoint: "/api/site-admin/assets",
          method: "DELETE",
          status,
          result,
          code,
          message,
          metadata: { key, version },
        });
        return apiPayloadOk({ deleted: true });
      } catch (err) {
        result = "error";
        if (err instanceof AssetsValidationError) {
          code = "BAD_REQUEST";
          message = err.message;
          status = 400;
        } else {
          code = "ASSET_DELETE_FAILED";
          message = err instanceof Error ? err.message : "unexpected error";
          status = 500;
        }
        await writeSiteAdminAuditLog({
          actor: ctx.login,
          action: "assets.delete",
          endpoint: "/api/site-admin/assets",
          method: "DELETE",
          status,
          result,
          code,
          message,
          metadata: { key, version },
        });
        return apiError(message, { status, code });
      }
    },
    { rateLimit: RATE_LIMIT },
  );
}
