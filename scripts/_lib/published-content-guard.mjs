// Decides whether `publish:content:prod:from-staging` may replace everything
// production publishes with what staging publishes.
//
// Publish times prove nothing: a code release publishes the same old content
// again with a new time. What counts is when each differing page was saved, and
// both databases keep that on record (`content_files`, `content_files_history`).

import { createHash } from "node:crypto";

import { evaluateConfirmation, formatTime, newerSide, planId } from "./content-overwrite-guard.mjs";

// Verdicts that need a confirmation, with the line that sums them up.
const RISKS = {
  productionNewer: "newer on production than on staging",
  unclear: "different, and save times do not show which is newer",
  onlyOnProduction: "only on production, would disappear",
  removedOnProduction: "removed on production, would come back",
  unpublishedOnProduction: "saved on production in another version, not published there",
};

const sha1 = (body) => createHash("sha1").update(body).digest("hex");
const saveTimes = (rows) => rows.map((row) => Number(row.updated_at));
const lastSaved = (rows) => (rows.length ? formatTime(Math.max(...saveTimes(rows))) : null);

/** The pages whose save records `planPublishedCopy` needs. */
export function differingPaths(staging, production) {
  if (!production) return [];
  const paths = new Set([...Object.keys(staging.sources), ...Object.keys(production.sources)]);
  return [...paths].filter((path) => staging.sources[path] !== production.sources[path]).sort();
}

function judgeOverwrite({ productionBody, productionRows, stagingBody, stagingRows }) {
  const everySave = [...stagingRows, ...productionRows];
  const incoming = sha1(stagingBody);
  // Saving an old version again does not make it newer, so its first save counts.
  const incomingSaves = everySave.filter((row) => row.sha === incoming);
  // A version production got from an earlier copy may only be on record on staging.
  const publishedSaves = everySave.filter((row) => row.sha === sha1(productionBody));
  // Any other version saved on production counts too, published or not.
  const otherSaves = productionRows.filter((row) => row.sha !== incoming);
  // A deletion is on record only as one more save of the deleted text, and older
  // ones not at all, so a deleted page makes the answer unknown.
  const deleted = productionRows.length > 0 && !productionRows.some((row) => row.is_current);
  const stagingTime = incomingSaves.length ? Math.min(...saveTimes(incomingSaves)) : null;
  const productionTime =
    publishedSaves.length && !deleted
      ? Math.max(...saveTimes([...publishedSaves, ...otherSaves]))
      : null;
  return {
    verdict: { source: "stagingNewer", target: "productionNewer", unclear: "unclear" }[
      newerSide(stagingTime, productionTime)
    ],
    stagingSavedAt: formatTime(stagingTime),
    productionSavedAt: formatTime(productionTime),
  };
}

function judgeCreate({ productionRows, stagingBody }) {
  const current = productionRows.find((row) => row.is_current);
  if (productionRows.length === 0 || current?.sha === sha1(stagingBody)) {
    return { verdict: "newPage" };
  }
  return {
    verdict: current ? "unpublishedOnProduction" : "removedOnProduction",
    productionSavedAt: lastSaved(productionRows),
  };
}

/**
 * Every page the copy would change on production, and what speaks against it.
 *
 * `staging` and `production` are published snapshots (`{ sha, sources }`);
 * `production` is null when what it publishes is not on record.
 * `saves` holds the save records of `differingPaths` for each environment.
 */
export function planPublishedCopy({ production, productionOverlaySha = "", saves, staging }) {
  const rowsByPath = {
    production: Map.groupBy(saves.production, (row) => row.rel_path),
    staging: Map.groupBy(saves.staging, (row) => row.rel_path),
  };
  const changes = differingPaths(staging, production).map((path) => {
    const stagingBody = staging.sources[path];
    const productionBody = production.sources[path];
    const stagingRows = rowsByPath.staging.get(path) ?? [];
    const productionRows = rowsByPath.production.get(path) ?? [];
    if (stagingBody === undefined) {
      const productionSavedAt = lastSaved(productionRows);
      return { change: "delete", path, verdict: "onlyOnProduction", productionSavedAt };
    }
    if (productionBody === undefined) {
      return { change: "create", path, ...judgeCreate({ productionRows, stagingBody }) };
    }
    const sides = { productionBody, productionRows, stagingBody, stagingRows };
    return { change: "overwrite", path, ...judgeOverwrite(sides) };
  });
  const reviewed = {
    staging: staging.sha,
    // Without a snapshot, the overlay's own fingerprint is all there is.
    production: production ? production.sha : `unknown ${productionOverlaySha}`,
    changes,
  };
  return {
    // Changes when either side publishes something else, and when production
    // saves a new version of a listed page.
    id: planId(reviewed),
    comparable: Boolean(production),
    changes,
    unchanged: production
      ? Object.keys(staging.sources).length -
        changes.filter((item) => item.change !== "delete").length
      : 0,
  };
}

export function evaluatePublishedCopy({ confirmation, plan }) {
  const risks = plan.comparable
    ? Object.entries(RISKS)
        .map(([verdict, text]) => [text, plan.changes.filter((item) => item.verdict === verdict)])
        .filter(([, items]) => items.length > 0)
        .map(([text, items]) => `${text}: ${items.length}`)
    : ["what production publishes is not on record, so nothing can be compared"];
  return evaluateConfirmation({ confirmation, planId: plan.id, risks });
}

function changeLine({ change, path, productionSavedAt, stagingSavedAt, verdict }) {
  const time = (value) => value ?? "unknown time";
  const both = `(staging ${time(stagingSavedAt)}, production ${time(productionSavedAt)})`;
  const saved = `(last saved ${time(productionSavedAt)})`;
  const note = {
    stagingNewer: `staging is newer ${both}`,
    productionNewer: `production is newer ${both}`,
    unclear: `cannot tell which is newer ${both}`,
    onlyOnProduction: `only on production ${saved}`,
    removedOnProduction: `production removed this page ${saved}`,
    unpublishedOnProduction: `production has another, unpublished version ${saved}`,
  }[verdict];
  return `  ${verdict in RISKS ? "!" : " "} ${change.padEnd(9)}  ${path}${note ? `  ${note}` : ""}`;
}

// The refusal comes last: job logs and the desktop app only keep the tail.
// `lib/shared/release-refusal.mjs` reads it from there.
export function publishedCopyLines({ dryRun, guard, plan }) {
  const count = (change) => plan.changes.filter((item) => item.change === change).length;
  const lines = [
    `[publish-content] plan ${plan.id} staging → production: ${
      plan.comparable
        ? `${count("create")} new, ${count("overwrite")} overwritten, ${count("delete")} deleted, ${plan.unchanged} unchanged`
        : "everything production publishes would be replaced"
    }`,
    ...plan.changes.map(changeLine),
  ];
  if (guard.ok) {
    return dryRun
      ? [...lines, "[publish-content] a real run would not be refused over newer content"]
      : lines;
  }
  return [
    ...lines,
    `[publish-content] ${dryRun ? "a real run would be refused" : "refused, nothing was changed"}: staging cannot be shown to be newer than production`,
    ...[...guard.risks, ...guard.reasons].map((line) => `  - ${line}`),
    "  Production's own drafts are published from the web Site Admin, not with this command.",
    "  To copy anyway, check the list, then run the same command again with both variables set.",
  ];
}
