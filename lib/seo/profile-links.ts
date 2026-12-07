// Profile URLs for the site owner's schema.org `Person.sameAs`, taken from the
// pages that already list them (Connect for social accounts, Publications for
// scholarly profiles), so structured data never drifts from what the site
// shows. Only hosts that identify a person profile qualify; links to papers,
// projects, or other people's pages are ignored.

const PROFILE_PATTERNS: Array<{ host: RegExp; path: RegExp }> = [
  { host: /^scholar\.google\.[a-z.]+$/, path: /^\/citations$/ },
  { host: /^orcid\.org$/, path: /^\/\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/ },
  { host: /^(www\.)?researchgate\.net$/, path: /^\/profile\/[^/]+$/ },
  { host: /^(www\.)?semanticscholar\.org$/, path: /^\/author\/[^/]+\/\d+$/ },
  { host: /^dblp\.org$/, path: /^\/pid\/[\w/-]+(\.html)?$/ },
  { host: /^([a-z]{2,3}\.)?linkedin\.com$/, path: /^\/in\/[^/]+$/ },
  { host: /^(x|twitter)\.com$/, path: /^\/[A-Za-z0-9_]{1,15}$/ },
  { host: /^github\.com$/, path: /^\/[A-Za-z0-9-]+$/ },
  { host: /^bsky\.app$/, path: /^\/profile\/[^/]+$/ },
];

const URL_IN_TEXT = /https?:\/\/[^\s)"'<>\]]+/g;

function profileUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase();
  const pathname = url.pathname.replace(/\/+$/, "") || "/";
  const match = PROFILE_PATTERNS.some((p) => p.host.test(host) && p.path.test(pathname));
  if (!match) return null;
  // Scholar identifies the profile by `user`; drop presentation params.
  if (host.startsWith("scholar.google.")) {
    const user = url.searchParams.get("user");
    if (!user) return null;
    return `https://${host}/citations?user=${encodeURIComponent(user)}`;
  }
  return `https://${host}${pathname}`;
}

/** Distinct profile URLs found in the given MDX/Markdown sources, in order. */
export function extractProfileLinks(sources: Array<string | null | undefined>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const source of sources) {
    for (const raw of String(source || "").match(URL_IN_TEXT) || []) {
      const url = profileUrl(raw);
      if (!url) continue;
      const key = url.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(url);
    }
  }
  return out;
}
