// When may a page staging publishes replace the one production publishes? Only
// when the save records show that staging's version is the newer one.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { publicationSnapshot } from "../../lib/shared/publication-snapshot.mjs";
import {
  evaluatePublishedCopy,
  planPublishedCopy,
} from "../../scripts/_lib/published-content-guard.mjs";

const PAGE = "pages/about.mdx";
const snapshot = (body) => publicationSnapshot(body ? { [PAGE]: body } : {});

// Saves are `[version, time]`, oldest first. The last one is also the current
// draft, unless the page was deleted afterwards.
function saveRecords(saves, deleted = false) {
  const rows = saves.map(([body, time]) => ({
    rel_path: PAGE,
    sha: createHash("sha1").update(body).digest("hex"),
    updated_at: time,
    is_current: 0,
  }));
  return deleted || rows.length === 0 ? rows : [...rows, { ...rows.at(-1), is_current: 1 }];
}

// One page: staging publishes version "S", production publishes version "P".
function review({ deleted, production = "P", productionSaves = [], staging = "S", stagingSaves = [] }) {
  return planPublishedCopy({
    production: snapshot(production),
    saves: {
      production: saveRecords(productionSaves, deleted),
      staging: saveRecords(stagingSaves),
    },
    staging: snapshot(staging),
  });
}

const CASES = {
  "staging saved its version later": {
    stagingSaves: [["S", 2]],
    productionSaves: [["P", 1]],
    verdict: "stagingNewer",
  },
  "production got its version from staging and never saved the page itself": {
    stagingSaves: [["P", 1], ["S", 2]],
    verdict: "stagingNewer",
  },
  "production already holds staging's version as a draft": {
    stagingSaves: [["P", 1], ["S", 2]],
    productionSaves: [["P", 1], ["S", 2]],
    verdict: "stagingNewer",
  },
  "production saved its version later": {
    stagingSaves: [["S", 1]],
    productionSaves: [["P", 2]],
    verdict: "productionNewer",
  },
  "production has a later draft it has not published": {
    stagingSaves: [["S", 2]],
    productionSaves: [["P", 1], ["draft", 3]],
    verdict: "productionNewer",
  },
  "staging went back to an old version": {
    stagingSaves: [["S", 1], ["other", 2], ["S", 4]],
    productionSaves: [["P", 3]],
    verdict: "productionNewer",
  },
  "production had staging's version before its own": {
    stagingSaves: [["S", 4]],
    productionSaves: [["S", 1], ["P", 2]],
    verdict: "productionNewer",
  },
  "both versions were saved at the same time": {
    stagingSaves: [["S", 1]],
    productionSaves: [["P", 1]],
    verdict: "unclear",
  },
  "staging's version was never saved": {
    stagingSaves: [["other", 2]],
    productionSaves: [["P", 1]],
    verdict: "unclear",
  },
  "production's version was never saved": {
    stagingSaves: [["S", 2]],
    productionSaves: [["other", 1]],
    verdict: "unclear",
  },
  "production deleted the page but still publishes it": {
    stagingSaves: [["S", 2]],
    productionSaves: [["P", 1]],
    deleted: true,
    verdict: "unclear",
  },
  "a save time cannot be read": {
    stagingSaves: [["S", 2]],
    productionSaves: [["P", "not a time"]],
    verdict: "unclear",
  },
  "production never had the page": {
    production: "",
    stagingSaves: [["S", 1]],
    verdict: "newPage",
  },
  "production saved the same version and has not published it": {
    production: "",
    stagingSaves: [["S", 1]],
    productionSaves: [["S", 1]],
    verdict: "newPage",
  },
  "production saved another version and has not published it": {
    production: "",
    stagingSaves: [["S", 2]],
    productionSaves: [["S", 1], ["draft", 1]],
    verdict: "unpublishedOnProduction",
  },
  "production removed the page": {
    production: "",
    stagingSaves: [["S", 2]],
    productionSaves: [["S", 1]],
    deleted: true,
    verdict: "removedOnProduction",
  },
  "staging does not publish the page": {
    staging: "",
    stagingSaves: [["P", 1]],
    productionSaves: [["P", 1]],
    verdict: "onlyOnProduction",
  },
};

for (const [name, { verdict, ...input }] of Object.entries(CASES)) {
  test(`published content guard: ${name}`, () => {
    const plan = review(input);

    assert.deepEqual(plan.changes.map((item) => item.verdict), [verdict]);
    const safe = verdict === "stagingNewer" || verdict === "newPage";
    assert.equal(evaluatePublishedCopy({ plan }).ok, safe);
  });
}

test("published content guard: pages both sides publish alike are not listed", () => {
  // Saved again on production without a change, so there is nothing to lose.
  const plan = review({ production: "S", stagingSaves: [["S", 1]], productionSaves: [["S", 2]] });

  assert.deepEqual(plan.changes, []);
  assert.equal(plan.unchanged, 1);
  assert.equal(evaluatePublishedCopy({ plan }).ok, true);
});

test("published content guard: an unknown publication is confirmed by its fingerprint", () => {
  const planFor = (productionOverlaySha) =>
    planPublishedCopy({
      production: null,
      productionOverlaySha,
      saves: { production: [], staging: [] },
      staging: snapshot("S"),
    });
  const plan = planFor("first");

  assert.equal(evaluatePublishedCopy({ plan }).ok, false);
  const confirmation = { overwrite: true, planId: plan.id };
  assert.equal(evaluatePublishedCopy({ confirmation, plan }).ok, true);
  assert.equal(evaluatePublishedCopy({ confirmation, plan: planFor("second") }).ok, false);
});
