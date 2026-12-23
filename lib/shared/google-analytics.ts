const GA4_MEASUREMENT_ID_PATTERN = /^G-[A-Z0-9]{10}$/;

export function normalizeGoogleAnalyticsId(input: unknown): string | null {
  const raw = typeof input === "string" ? input.trim().toUpperCase() : "";
  if (!raw) return "";
  return GA4_MEASUREMENT_ID_PATTERN.test(raw) ? raw : null;
}

export function isGoogleAnalyticsId(input: unknown): boolean {
  const normalized = normalizeGoogleAnalyticsId(input);
  return Boolean(normalized);
}

/**
 * Loads Google Analytics for visits to the public pages on `siteHost`. The
 * staging site, local previews, and the admin render the same layout, so the
 * browser decides: nothing is loaded or counted anywhere else.
 */
export function buildGoogleAnalyticsInitScript(input: unknown, siteHost: string): string {
  const measurementId = normalizeGoogleAnalyticsId(input);
  if (!measurementId || !siteHost) return "";
  return [
    `if (location.hostname === ${JSON.stringify(siteHost)} && !/^\\/(site-admin|auth)(\\/|$)/.test(location.pathname)) {`,
    "  window.dataLayer = window.dataLayer || [];",
    "  window.gtag = function(){dataLayer.push(arguments);};",
    "  gtag('js', new Date());",
    `  gtag('config', ${JSON.stringify(measurementId)}, { anonymize_ip: true });`,
    "  const script = document.createElement('script');",
    "  script.async = true;",
    `  script.src = ${JSON.stringify(`https://www.googletagmanager.com/gtag/js?id=${measurementId}`)};`,
    "  document.head.append(script);",
    "}",
  ].join("\n");
}
