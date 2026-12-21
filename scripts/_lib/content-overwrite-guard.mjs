// Shared by the two commands that replace one environment's content with the
// other's: `db:copy:staging-to-production` (saved drafts) and
// `publish:content:prod:from-staging` (published pages). Each one compares both
// sides, prints what it would change, and refuses to discard content until the
// operator confirms that exact list:
//
//   CONFIRM_CONTENT_OVERWRITE=1 CONFIRM_CONTENT_PLAN=<plan id>

import { createHash } from "node:crypto";

const OVERWRITE_VARIABLE = "CONFIRM_CONTENT_OVERWRITE";
const PLAN_VARIABLE = "CONFIRM_CONTENT_PLAN";

// Only the shell may set these. `loadProjectEnv` skips them, because a
// confirmation stored in a file would approve runs nobody reviewed.
export const CONFIRMATION_VARIABLES = new Set([OVERWRITE_VARIABLE, PLAN_VARIABLE]);

export function readConfirmation(env = process.env) {
  const value = (name) => String(env[name] || "").trim();
  return { overwrite: value(OVERWRITE_VARIABLE) === "1", planId: value(PLAN_VARIABLE) };
}

// Everything the plan contains is part of its id, so it has to hold whatever
// the operator is asked to review.
export function planId(plan) {
  return createHash("sha256").update(JSON.stringify(plan)).digest("hex").slice(0, 12);
}

// Equal or missing save times prove nothing, so they never count as "the
// source is newer".
export function newerSide(sourceTime, targetTime) {
  if (!(sourceTime > 0) || !(targetTime > 0)) return "unclear";
  if (sourceTime === targetTime) return "unclear";
  return sourceTime > targetTime ? "source" : "target";
}

// Same contract as the production release guard: a flag for the intent, plus
// the id of what was reviewed, so neither a leftover export nor an edit saved
// after the review can approve a different set of files.
export function evaluateConfirmation({ confirmation = {}, planId: currentId, risks }) {
  const reasons = [];
  if (risks.length > 0) {
    if (!confirmation.overwrite) reasons.push(`${OVERWRITE_VARIABLE}=1 is required`);
    if (!confirmation.planId) {
      reasons.push(`${PLAN_VARIABLE}=${currentId} is required`);
    } else if (confirmation.planId !== currentId) {
      reasons.push(`${PLAN_VARIABLE} does not match the current plan ${currentId}`);
    }
  }
  return { ok: reasons.length === 0, risks, reasons };
}

export function formatTime(updatedAt) {
  const date = new Date(updatedAt ?? Number.NaN);
  return updatedAt > 0 && !Number.isNaN(date.getTime()) ? date.toISOString() : null;
}
