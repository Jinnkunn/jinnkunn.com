/** Facts that a profile page states about its person. */
export type ProfileFacts = {
  affiliation?: string;
  alternateName?: string;
};

function textOf(match: RegExpExecArray | null): string | undefined {
  const text = match?.[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
  return text || undefined;
}

/**
 * Reads the facts for search engines from the Bio page itself. They then never
 * say more than a visitor can see, and they follow every edit of the page.
 */
export function profileFacts(source: string): ProfileFacts {
  return {
    affiliation: textOf(/<dt>\s*Academic home\s*<\/dt>\s*<dd>([\s\S]*?)<\/dd>/i.exec(source)),
    alternateName: textOf(/My Chinese name is\s*(<strong>[\s\S]*?<\/strong>)/i.exec(source)),
  };
}
