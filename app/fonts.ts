import localFont from "next/font/local";

// The same Geist files `geist/font/sans` and `geist/font/mono` load, declared
// here so two loading options can differ from the package presets. The const
// names stay `GeistSans` / `GeistMono` because next/font derives the
// @font-face family name from them, so computed `font-family` values (and the
// `--font-geist-*` variables) are unchanged.

// `optional`, not the package's `swap`: on a slow first visit the swap landed
// ~3 s in and re-wrapped the home intro paragraph (CLS 0.093 on throttled
// mobile; 0 with the font blocked). With `optional` the browser uses Geist if
// the preloaded file is ready within the short block period and otherwise
// keeps the metric-matched fallback for that page view; the next page view
// reads Geist from cache.
export const GeistSans = localFont({
  src: "../node_modules/geist/dist/fonts/geist-sans/Geist-Variable.woff2",
  variable: "--font-geist-sans",
  weight: "100 900",
  display: "optional",
});

// Mono only styles code blocks, which most pages do not have, so it is not
// preloaded: the package preset preloaded its 70 KB on every page.
export const GeistMono = localFont({
  src: "../node_modules/geist/dist/fonts/geist-mono/GeistMono-Variable.woff2",
  variable: "--font-geist-mono",
  weight: "100 900",
  preload: false,
  adjustFontFallback: false,
  fallback: [
    "ui-monospace",
    "SFMono-Regular",
    "Roboto Mono",
    "Menlo",
    "Monaco",
    "Liberation Mono",
    "DejaVu Sans Mono",
    "Courier New",
    "monospace",
  ],
});
