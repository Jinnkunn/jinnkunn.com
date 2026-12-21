import path from "node:path";
import { readFile } from "node:fs/promises";
import bundleAnalyzer from "@next/bundle-analyzer";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants.js";

import { BASELINE_SECURITY_HEADERS } from "./lib/shared/security-headers.mjs";
import {
  STATIC_ASSET_CACHE_RULES,
  toNextHeaderSource,
} from "./lib/shared/static-asset-cache.mjs";

// Gate the analyzer behind `ANALYZE=1 npm run build` so a normal build
// stays fast and without HTML-report side effects. The analyzer emits
// `.next/analyze/*.html` which CI artifacts can pick up.
const withBundleAnalyzer = bundleAnalyzer({
  enabled: process.env.ANALYZE === "1" || process.env.ANALYZE === "true",
  openAnalyzer: false,
});

/** @type {import('next').NextConfig} */
const nextConfig = {
  ...(process.env.NEXT_BUILD_ID
    ? {
        async generateBuildId() {
          return process.env.NEXT_BUILD_ID;
        },
      }
    : {}),
  // Avoid Next.js incorrectly inferring the repo root due to other lockfiles on the machine.
  outputFileTracingRoot: path.resolve("."),
  // Don't advertise the runtime framework via a response header.
  poweredByHeader: false,
  // Worker bundles only need the generated manifest JSON; MDX + structured
  // JSON under `content/{posts,pages,*.json}` are imported directly.
  outputFileTracingIncludes: {
    "/**": ["content/generated/**"],
  },
  turbopack: {
    root: path.resolve("."),
  },
  experimental: {
    // Behind a middleware, `next dev` and `next start` cut longer request
    // bodies off. Site Admin sends PDFs up to this size
    // (`MAX_PDF_BYTES` in lib/shared/pdf-assets.ts).
    proxyClientMaxBodySize: "20mb",
  },

  images: {
    // The Worker has no image optimizer binding: `/_next/image` ran the
    // OpenNext runtime only to hand back the original bytes with no
    // Cache-Control (the footer logo was re-downloaded on every page view).
    // Local images are pre-sized in `public/`, and CDN media is resized by
    // Cloudflare Image Transformations (`cdn-cgi/image`), so emit plain URLs.
    unoptimized: true,
  },

  async redirects() {
    const out = [];

    // Notion-imported media still lives under `/notion-assets/<hash>.png`
    // in the admin's content because that's the path the legacy
    // `scripts/content/sync-notion.mjs` writer used. The deployed Cloudflare
    // Worker doesn't serve from `public/`, so the actual asset lives on
    // R2 (cdn.jinkunchen.com). Redirect any `/notion-assets/*` request
    // to its CDN counterpart so admin-saved relative URLs keep working
    // without us having to rewrite content/home.json on every save.
    // Permanent (308) so browsers + Cloudflare cache the bounce.
    out.push({
      source: "/notion-assets/:path*",
      destination: "https://cdn.jinkunchen.com/notion-assets/:path*",
      permanent: true,
    });

    // Each successful page/post rename appends an entry to
    // content/redirects.json. Read it at build time and emit Next-shaped
    // 308 redirects so /pages/<oldSlug> and /blog/<oldSlug> keep
    // resolving after the slug changes. Missing or unparsable file is
    // treated as "no redirects" — never block a build on this.
    try {
      const raw = await readFile(
        path.join(path.resolve("."), "content/redirects.json"),
        "utf8",
      );
      const data = JSON.parse(raw);
      const pages =
        data && typeof data === "object" && data.pages && typeof data.pages === "object"
          ? data.pages
          : {};
      const posts =
        data && typeof data === "object" && data.posts && typeof data.posts === "object"
          ? data.posts
          : {};
      for (const [from, to] of Object.entries(pages)) {
        if (typeof from !== "string" || typeof to !== "string" || !from || !to) continue;
        if (from === to) continue;
        out.push({ source: `/pages/${from}`, destination: `/pages/${to}`, permanent: true });
        // Pages also serve at the bare /<slug> via the root catch-all.
        out.push({ source: `/${from}`, destination: `/${to}`, permanent: true });
      }
      for (const [from, to] of Object.entries(posts)) {
        if (typeof from !== "string" || typeof to !== "string" || !from || !to) continue;
        if (from === to) continue;
        out.push({ source: `/blog/${from}`, destination: `/blog/${to}`, permanent: true });
      }
      return out;
    } catch (err) {
      if (err && err.code === "ENOENT") return out;
      console.warn("[next.config.redirects] failed to load content/redirects.json:", err);
      return out;
    }
  },

  async headers() {
    // Static asset caching comes from the same list that generates the
    // Workers Assets `_headers` file (lib/shared/static-asset-cache.mjs). In
    // production the asset server answers those paths before the Worker, so
    // only `_headers` applies there; these rules cover `next dev`/`next start`.
    const staticAssetCacheRules = STATIC_ASSET_CACHE_RULES.map(([pattern, value]) => ({
      source: toNextHeaderSource(pattern),
      headers: [{ key: "Cache-Control", value }],
    }));
    // Baseline hardening applied to every response. Kept deliberately small:
    // a full CSP is enforced separately for /site-admin below, because the
    // public pages inline KaTeX/Prism styling that a strict policy would break.
    // Only OpenNext responses reach this block; the Cloudflare `_headers` file
    // and cloudflare/worker-entry.mjs apply the same shared list elsewhere.
    const baselineSecurityHeaders = BASELINE_SECURITY_HEADERS.map(([key, value]) => ({
      key,
      value,
    }));
    return [
      {
        source: "/:path*",
        headers: baselineSecurityHeaders,
      },
      {
        // The admin console is a full editing surface with deploy powers, so it
        // must never be framed, and it must not be cached by any shared proxy.
        source: "/site-admin/:path*",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Cache-Control", value: "private, no-store, max-age=0" },
        ],
      },
      {
        // Admin APIs return content drafts and release state; never cache them.
        source: "/api/site-admin/:path*",
        headers: [
          { key: "Cache-Control", value: "private, no-store, max-age=0" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
        ],
      },
      ...staticAssetCacheRules,
    ];
  },
};

function configForPhase(phase) {
  return withBundleAnalyzer({
    ...nextConfig,
    // Do not let a local server load a middleware bundle from a Worker build.
    ...(phase === PHASE_DEVELOPMENT_SERVER ? { distDir: ".next-local" } : {}),
  });
}

export default configForPhase;
