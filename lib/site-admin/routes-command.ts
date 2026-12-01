import { compactId, normalizeRoutePath } from "../shared/route-utils.ts";
import {
  normalizeAccessMode,
  type AccessMode,
} from "../shared/access.ts";
import { siteAdminRoutesCommandInputSchema } from "@jinnkunn/contracts/schemas";
import type { ParseResult } from "./request-types.ts";

export type SiteAdminRoutesCommand =
  | {
      kind: "override";
      pageId: string;
      routePath: string;
      expectedSiteConfigSha: string;
    }
  | {
      kind: "protected";
      pageId: string;
      path: string;
      authKind: AccessMode;
      password: string;
      mode?: "exact" | "prefix";
      expectedProtectedRoutesSha: string;
    };

function bad(error: string, status = 400): ParseResult<never> {
  return { ok: false, error, status };
}

function readString(
  raw: unknown,
  opts?: { trim?: boolean; maxLen?: number },
): string {
  const s =
    typeof raw === "string" ? raw : raw === null || raw === undefined ? "" : String(raw);
  const out = opts?.trim === false ? s : s.trim();
  if (opts?.maxLen && out.length > opts.maxLen) return out.slice(0, opts.maxLen);
  return out;
}

function normalizeOptionalRoutePath(rawPath: string): string {
  if (!rawPath) return "";
  return normalizeRoutePath(rawPath);
}

export function parseSiteAdminRoutesCommand(
  body: Record<string, unknown>,
): ParseResult<SiteAdminRoutesCommand> {
  const parsedBody = siteAdminRoutesCommandInputSchema.safeParse(body);
  if (!parsedBody.success) return bad("Unsupported kind", 400);
  const command = parsedBody.data;
  const kind = command.kind;

  if (kind === "override") {
    const pageId = compactId(readString(command.pageId));
    if (!pageId) return bad("Missing pageId", 400);
    const expectedSiteConfigSha = readString(command.expectedSiteConfigSha, {
      maxLen: 128,
    });
    if (!expectedSiteConfigSha) return bad("Missing expectedSiteConfigSha", 400);
    const routePathInput = readString(command.routePath, { maxLen: 300 });
    const routePath = normalizeOptionalRoutePath(routePathInput);
    if (routePathInput && !routePath) return bad("Invalid routePath", 400);
    return { ok: true, value: { kind, pageId, routePath, expectedSiteConfigSha } };
  }

  const path = normalizeRoutePath(readString(command.path, { maxLen: 300 }));
  if (!path) return bad("Missing path", 400);
  const pageId = compactId(readString(command.pageId));

  const authKind = normalizeAccessMode(command.auth, "password");
  const password = readString(command.password, { maxLen: 160 });
  const expectedProtectedRoutesSha = readString(command.expectedProtectedRoutesSha, {
    maxLen: 128,
  });
  if (!expectedProtectedRoutesSha) return bad("Missing expectedProtectedRoutesSha", 400);
  if (authKind === "public" && password) {
    return bad("Public auth does not use a password", 400);
  }
  if (authKind === "github" && password) {
    return bad("GitHub auth does not use a password", 400);
  }

  return {
    ok: true,
    value: {
      kind,
      pageId,
      path,
      authKind,
      password,
      ...(command.mode ? { mode: command.mode } : {}),
      expectedProtectedRoutesSha,
    },
  };
}
