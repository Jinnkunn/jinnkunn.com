import { formatMonthRangePeriod, parseMonthRangePeriod, type MonthRangeValue } from "../../lib/shared/month-range.ts";
import { teachingTermMonths } from "../../lib/shared/teaching-term.ts";

export { TEACHING_SEASONS, parseTeachingTerm } from "../../lib/shared/teaching-term.ts";

export function formatTeachingTerm(year: string, season: string) {
  if (!year) return "";
  return season ? `${year} ${season} Term` : year;
}

export function teachingAcademicYears(currentYear: number, existing = "") {
  const years = Array.from({ length: 32 }, (_, index) => {
    const year = currentYear + 2 - index;
    return `${year}/${String(year + 1).slice(-2)}`;
  });
  return existing && !years.includes(existing) ? [existing, ...years] : years;
}

/** The usual months of a term. A custom term has none. */
export function teachingTermPeriod(term: string): string {
  const months = teachingTermMonths(term);
  return months ? formatMonthRangePeriod({ start: months.starts, end: months.ends, ongoing: false }) : "";
}

/** The months go along with the term, because the public page is sorted by them. Unusual months stay. */
export function withTeachingTerm<T extends { term: string; period: string; periodRange?: MonthRangeValue }>(item: T, term: string): T {
  const before = teachingTermPeriod(item.term), period = teachingTermPeriod(term);
  const usual = before ? formatMonthRangePeriod(parseMonthRangePeriod(item.period)) === before : !item.period.trim();
  return { ...item, term, ...(period && usual ? { period, periodRange: undefined } : {}) };
}
