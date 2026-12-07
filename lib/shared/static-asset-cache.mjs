// Cache-Control for files served straight from Workers Assets: `public/` and
// the content-hashed `/_next/static` build output.
//
// The asset server answers these before the Worker runs, so it only honours
// the `_headers` file emitted by scripts/build/export-static-shell-assets.mjs —
// never `next.config.mjs headers()`. Both are built from this one list; rules
// that existed only in next.config (`/web_image/*`, `/styles/*`) silently
// shipped as `max-age=0, must-revalidate`.
//
// Patterns use the `_headers` syntax (`/dir/*` or an exact path).

export const IMMUTABLE_ASSET_CACHE = "public, max-age=31536000, immutable";
// Files under `public/` keep their names across deploys, so they get a week
// plus a day of stale-while-revalidate rather than `immutable`.
export const PUBLIC_ASSET_CACHE = "public, max-age=604800, stale-while-revalidate=86400";

export const STATIC_ASSET_CACHE_RULES = Object.freeze([
  ["/_next/static/*", IMMUTABLE_ASSET_CACHE],
  ["/assets/*", PUBLIC_ASSET_CACHE],
  ["/fonts/*", PUBLIC_ASSET_CACHE],
  ["/styles/*", PUBLIC_ASSET_CACHE],
  ["/web_image/*", PUBLIC_ASSET_CACHE],
  ["/favicon.ico", PUBLIC_ASSET_CACHE],
  ["/apple-touch-icon.png", PUBLIC_ASSET_CACHE],
  ["/apple-touch-icon-precomposed.png", PUBLIC_ASSET_CACHE],
]);

/** `/dir/*` -> `/dir/:path*` for next.config `headers()` sources. */
export function toNextHeaderSource(pattern) {
  return pattern.endsWith("/*") ? `${pattern.slice(0, -2)}/:path*` : pattern;
}

/** The Cache-Control blocks of the `_headers` file, one rule per pattern. */
export function staticAssetCacheHeadersFile() {
  return STATIC_ASSET_CACHE_RULES.map(
    ([pattern, value]) => `${pattern}\n  Cache-Control: ${value}\n`,
  ).join("\n");
}
