// `/cv` sends visitors to the current CV. An uploaded file is cached for a year
// at an address made from its contents, so each new version of the CV gets a new
// address. This one stays the same.

export const CV_PATH = "/cv";

/** The published document that holds the choice, as `cvUrl`. */
export const SITE_CONFIG_SOURCE = "filesystem/site-config.json";

const UPLOADED_PDF_URL =
  /^(?:https:\/\/cdn\.jinkunchen\.com)?\/uploads\/\d{4}\/\d{2}\/[a-f0-9]{16,64}\.pdf$/;

/** The address of a PDF uploaded in Media, "" for no choice, or null for anything else. */
export function normalizeCvUrl(value: unknown): string | null {
  const url = typeof value === "string" ? value.trim() : "";
  if (!url) return "";
  return UPLOADED_PDF_URL.test(url) ? url : null;
}

/** The CV address in the text of `site-config.json`, or "" when none is set. */
export function cvUrlFromSiteConfig(source: string | null | undefined): string {
  const config: unknown = JSON.parse(source || "{}");
  return normalizeCvUrl((config as { cvUrl?: unknown } | null)?.cvUrl) || "";
}
