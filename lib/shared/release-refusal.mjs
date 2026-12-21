// The content commands refuse to discard newer content and print why. This
// finds that reason in a job's output, so the release agent and the desktop app
// can show it instead of an exit code:
//
//   [publish-content] refused, nothing was changed: <reason>
//     - <what speaks against it>
//     - CONFIRM_CONTENT_OVERWRITE=1 is required
//
// Printed by scripts/_lib/published-content-guard.mjs and
// scripts/content/copy-content-db.mjs.

export function releaseRefusal(output) {
  const lines = String(output || "").split(/\r?\n/);
  const start = lines.findLastIndex((line) =>
    /^\[[\w-]+\] refused, nothing was changed: /.test(line),
  );
  if (start < 0) return "";
  const details = [];
  for (const line of lines.slice(start + 1)) {
    const detail = /^\s+- (.+)$/.exec(line)?.[1];
    if (!detail) break;
    // A confirmation is typed in a terminal, so it is no help in an app.
    if (!detail.startsWith("CONFIRM_")) details.push(detail);
  }
  const reason = lines[start].replace(/^\[[\w-]+\] refused/, "Refused").trimEnd();
  return details.length > 0 ? `${reason} (${details.join("; ")}).` : `${reason}.`;
}
