import "server-only";

import { siteAdminConfigCommandInputSchema } from "@jinnkunn/contracts/schemas";
import { compactId } from "@/lib/shared/route-utils";
import {
  parseSiteAdminRoutesCommand,
  type SiteAdminRoutesCommand,
} from "@/lib/site-admin/routes-command";
import type { ParseResult } from "@/lib/site-admin/request-types";
import type { NavItemRow, SiteSettings } from "@jinnkunn/contracts/site-admin";
import { normalizeCvUrl } from "@/lib/shared/cv-link";
import { normalizeDepthString } from "@/lib/shared/depth";
import { normalizeGoogleAnalyticsId } from "@/lib/shared/google-analytics";
import {
  getBoolean,
  getEnum,
  getNumber,
  getString,
  isObject,
  parseJsonObject,
} from "@/lib/server/validate";
import { readTextWithLimit } from "@/lib/server/request-guards";

export type SiteAdminSettingsPatch = Partial<Omit<SiteSettings, "rowId">>;
export type SiteAdminNavPatch = Partial<Omit<NavItemRow, "rowId">>;
export type SiteAdminNavCreateInput = Omit<NavItemRow, "rowId">;

export type SiteAdminConfigCommand =
  | {
      kind: "settings";
      rowId: string;
      patch: SiteAdminSettingsPatch;
      expectedSiteConfigSha: string;
      allowStaleSiteConfigSha: boolean;
    }
  | {
      kind: "nav-update";
      rowId: string;
      patch: SiteAdminNavPatch;
      expectedSiteConfigSha: string;
    }
  | {
      kind: "nav-create";
      input: SiteAdminNavCreateInput;
      expectedSiteConfigSha: string;
    };

function asString(raw: unknown): string {
  if (typeof raw === "string") return raw.trim();
  if (raw === null || raw === undefined) return "";
  return String(raw).trim();
}

function bad(error: string, status = 400): ParseResult<never> {
  return { ok: false, error, status };
}

export type ParseJsonCommandOptions = {
  invalidJsonError?: string;
  invalidJsonStatus?: number;
  /** Hard cap on the request body, enforced while it streams in — a */
  /*  missing or under-declared Content-Length cannot get past it. */
  /*  Defaults to 256KB: saving sends the whole document, and the list */
  /*  of papers holds their abstracts. A malicious caller still cannot */
  /*  exhaust Worker RAM. */
  maxBytes?: number;
};

const DEFAULT_ADMIN_BODY_MAX_BYTES = 256 * 1024;

export async function parseSiteAdminJsonCommand<T>(
  req: Request,
  parseBody: (body: Record<string, unknown>) => ParseResult<T>,
  opts?: ParseJsonCommandOptions,
): Promise<ParseResult<T>> {
  const maxBytes = opts?.maxBytes ?? DEFAULT_ADMIN_BODY_MAX_BYTES;
  const read = await readTextWithLimit(req, maxBytes).catch(() => null);
  if (!read) {
    return bad(opts?.invalidJsonError || "Invalid JSON", opts?.invalidJsonStatus ?? 400);
  }
  if (!read.ok) {
    return bad("Request body too large", 413);
  }

  const body = parseJsonObject(read.body);
  if (!body) {
    return bad(opts?.invalidJsonError || "Invalid JSON", opts?.invalidJsonStatus ?? 400);
  }
  return parseBody(body);
}

export function parseSiteAdminConfigCommand(
  body: Record<string, unknown>,
): ParseResult<SiteAdminConfigCommand> {
  const parsedBody = siteAdminConfigCommandInputSchema.safeParse(body);
  if (!parsedBody.success) return bad("Unknown kind", 400);
  const command = parsedBody.data;
  const kind = command.kind;

  if (kind === "settings") {
    const rowId = compactId(asString(command.rowId));
    if (!rowId) return bad("Missing rowId", 400);
    const expectedSiteConfigSha = asString(command.expectedSiteConfigSha);
    if (!expectedSiteConfigSha) return bad("Missing expectedSiteConfigSha", 400);

    const patch = isObject(command.patch) ? command.patch : {};
    const outPatch: SiteAdminSettingsPatch = {};

    if (patch.siteName !== undefined) {
      outPatch.siteName = getString(patch, "siteName", { maxLen: 240 });
    }
    if (patch.lang !== undefined) {
      outPatch.lang = getString(patch, "lang", { maxLen: 24 }) || "en";
    }
    if (patch.seoTitle !== undefined) {
      outPatch.seoTitle = getString(patch, "seoTitle", { maxLen: 300 });
    }
    if (patch.seoDescription !== undefined) {
      outPatch.seoDescription = getString(patch, "seoDescription", { maxLen: 800 });
    }
    if (patch.favicon !== undefined) {
      outPatch.favicon = getString(patch, "favicon", { maxLen: 500 });
    }
    if (patch.ogImage !== undefined) {
      outPatch.ogImage = getString(patch, "ogImage", { maxLen: 1000 });
    }
    if (patch.cvUrl !== undefined) {
      const cvUrl = normalizeCvUrl(getString(patch, "cvUrl", { maxLen: 500 }));
      if (cvUrl === null) return bad("Choose a PDF uploaded in Media for the CV.", 400);
      outPatch.cvUrl = cvUrl;
    }
    if (patch.seoPageOverrides !== undefined) {
      outPatch.seoPageOverrides = getString(patch, "seoPageOverrides", { maxLen: 1800 });
    }
    if (patch.googleAnalyticsId !== undefined) {
      const googleAnalyticsId = normalizeGoogleAnalyticsId(
        getString(patch, "googleAnalyticsId", { maxLen: 64 }),
      );
      if (googleAnalyticsId === null) {
        return bad("Invalid Google Analytics ID", 400);
      }
      outPatch.googleAnalyticsId = googleAnalyticsId;
    }
    if (patch.contentGithubUsers !== undefined) {
      outPatch.contentGithubUsers = getString(patch, "contentGithubUsers", { maxLen: 800 });
    }
    if (patch.monochromeEnabled !== undefined) {
      outPatch.monochromeEnabled = getBoolean(patch, "monochromeEnabled") ?? false;
    }
    if (patch.monochromeScope !== undefined) {
      outPatch.monochromeScope = getEnum(
        patch,
        "monochromeScope",
        ["home", "all-public"] as const,
        "all-public",
      );
    }
    if (patch.monochromeDesaturateMedia !== undefined) {
      outPatch.monochromeDesaturateMedia =
        getBoolean(patch, "monochromeDesaturateMedia") ?? true;
    }
    const appearanceTextLimits = {
      monochromeStartsAt: 40,
      monochromeEndsAt: 40,
    } as const;
    for (const [field, maxLen] of Object.entries(appearanceTextLimits)) {
      if (patch[field] !== undefined) {
        (outPatch as Record<string, unknown>)[field] = getString(patch, field, { maxLen });
      }
    }
    if (patch.sitemapExcludes !== undefined) {
      outPatch.sitemapExcludes = getString(patch, "sitemapExcludes", { maxLen: 3000 });
    }
    if (patch.sitemapAutoExcludeEnabled !== undefined) {
      const enabled = getBoolean(patch, "sitemapAutoExcludeEnabled");
      outPatch.sitemapAutoExcludeEnabled = enabled ?? true;
    }
    if (patch.sitemapAutoExcludeSections !== undefined) {
      outPatch.sitemapAutoExcludeSections = getString(patch, "sitemapAutoExcludeSections", {
        maxLen: 400,
      });
    }
    if (patch.sitemapAutoExcludeDepthPages !== undefined) {
      outPatch.sitemapAutoExcludeDepthPages = normalizeDepthString(
        patch.sitemapAutoExcludeDepthPages,
      );
    }
    if (patch.sitemapAutoExcludeDepthBlog !== undefined) {
      outPatch.sitemapAutoExcludeDepthBlog = normalizeDepthString(
        patch.sitemapAutoExcludeDepthBlog,
      );
    }
    if (patch.sitemapAutoExcludeDepthPublications !== undefined) {
      outPatch.sitemapAutoExcludeDepthPublications = normalizeDepthString(
        patch.sitemapAutoExcludeDepthPublications,
      );
    }
    if (patch.sitemapAutoExcludeDepthTeaching !== undefined) {
      outPatch.sitemapAutoExcludeDepthTeaching = normalizeDepthString(
        patch.sitemapAutoExcludeDepthTeaching,
      );
    }
    if (patch.rootPageId !== undefined) {
      outPatch.rootPageId = getString(patch, "rootPageId", { maxLen: 64 });
    }
    if (patch.homePageId !== undefined) {
      outPatch.homePageId = getString(patch, "homePageId", { maxLen: 64 });
    }

    return {
      ok: true,
      value: {
        kind,
        rowId,
        patch: outPatch,
        expectedSiteConfigSha,
        allowStaleSiteConfigSha:
          getBoolean(command, "allowStaleSiteConfigSha") ?? false,
      },
    };
  }

  if (kind === "nav-update") {
    const rowId = compactId(asString(command.rowId));
    if (!rowId) return bad("Missing rowId", 400);
    const expectedSiteConfigSha = asString(command.expectedSiteConfigSha);
    if (!expectedSiteConfigSha) return bad("Missing expectedSiteConfigSha", 400);

    const patch = isObject(command.patch) ? command.patch : {};
    const outPatch: SiteAdminNavPatch = {};

    if (patch.label !== undefined) {
      outPatch.label = getString(patch, "label", { maxLen: 120 });
    }
    if (patch.href !== undefined) {
      outPatch.href = getString(patch, "href", { maxLen: 300 });
    }
    if (patch.group !== undefined) {
      outPatch.group = getEnum(patch, "group", ["top", "more"] as const, "more");
    }
    if (patch.order !== undefined) {
      outPatch.order = getNumber(patch, "order") ?? 0;
    }
    if (patch.enabled !== undefined) {
      const enabled = getBoolean(patch, "enabled");
      if (enabled !== null) outPatch.enabled = enabled;
    }

    return { ok: true, value: { kind, rowId, patch: outPatch, expectedSiteConfigSha } };
  }

  const expectedSiteConfigSha = asString(command.expectedSiteConfigSha);
  if (!expectedSiteConfigSha) return bad("Missing expectedSiteConfigSha", 400);
  const input = isObject(command.input) ? command.input : {};
  return {
    ok: true,
    value: {
      kind,
      expectedSiteConfigSha,
      input: {
        label: getString(input, "label", { maxLen: 120 }),
        href: getString(input, "href", { maxLen: 300 }),
        group: getEnum(input, "group", ["top", "more"] as const, "more"),
        order: getNumber(input, "order") ?? 0,
        enabled: getBoolean(input, "enabled") ?? true,
      },
    },
  };
}

export { parseSiteAdminRoutesCommand };
export type { SiteAdminRoutesCommand };
