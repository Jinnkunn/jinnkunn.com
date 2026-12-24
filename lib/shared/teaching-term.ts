export const TEACHING_SEASONS = ["Fall", "Winter", "Summer"] as const;

/** The fall is in the first year of "2026/27", and the other seasons are in the second. */
const MONTHS = {
  Fall: { year: 0, starts: "09", ends: "12" },
  Winter: { year: 1, starts: "01", ends: "04" },
  Summer: { year: 1, starts: "05", ends: "08" },
};

export function parseTeachingTerm(term: string): { year: string; season: (typeof TEACHING_SEASONS)[number] | "" } | null {
  const match = term.match(/^(\d{4}\/\d{2})(?:\s+(Fall|Winter|Summer)(?:\s+Term)?)?$/i);
  return match ? {
    year: match[1],
    season: TEACHING_SEASONS.find((season) => season.toLowerCase() === (match[2] || "").toLowerCase()) || "",
  } : null;
}

/** The first and the last month, such as "2026-09" and "2026-12". */
export function teachingTermMonths(term: string): { starts: string; ends: string } | null {
  const parsed = parseTeachingTerm(term.trim());
  if (!parsed?.season) return null;
  const { year, starts, ends } = MONTHS[parsed.season];
  const calendarYear = Number(parsed.year.slice(0, 4)) + year;
  return { starts: `${calendarYear}-${starts}`, ends: `${calendarYear}-${ends}` };
}
