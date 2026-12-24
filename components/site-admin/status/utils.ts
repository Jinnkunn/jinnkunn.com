export function fmtIso(iso?: string | null): string {
  const s = String(iso || "").trim();
  if (!s) return "—";
  return s.replace("T", " ").replace("Z", " UTC");
}
