import { describe, expect, it } from "vitest";

import { deriveReleasePlan, type ReleasePlanInput } from "./release-flow-model";

// Draft is up to date and Live runs the same code.
const settled: ReleasePlanInput = {
  contentChanged: false,
  isStaging: true,
  jobRunning: false,
  localDirty: false,
  localStagingMismatch: false,
  productionCodeMatchesStaging: true,
  ready: true,
  readyToPromote: false,
  status: null,
  target: "production",
};
const liveBehind = { productionCodeMatchesStaging: false, readyToPromote: true };

function plan(overrides: Partial<ReleasePlanInput> = {}) {
  return deriveReleasePlan({ ...settled, ...overrides });
}

describe("deriveReleasePlan", () => {
  it("has nothing to release while Live runs the same code as Draft", () => {
    expect(plan()).toMatchObject({
      kind: "noop",
      label: "Live Current",
      reason: "Live runs the same code as Draft.",
      script: "",
      tone: "ok",
    });
    expect(plan().detail).toContain("Draft and Live keep separate content.");
  });

  it("updates Live when its code is behind", () => {
    expect(plan(liveBehind)).toMatchObject({
      kind: "promote-production-code",
      label: "Update Live Site",
      script: "release:prod:from-staging",
    });
  });

  it("points a Draft run at Live only when Live code is behind", () => {
    expect(plan({ target: "staging" })).toMatchObject({
      detail: "Draft is current.",
      kind: "noop",
    });
    expect(plan({ ...liveBehind, target: "staging" })).toMatchObject({
      detail: "Draft is current. Switch the target to Live site to update its code.",
      kind: "noop",
    });
  });

  it("asks for a refresh when Live code is unknown", () => {
    expect(plan({ productionCodeMatchesStaging: false })).toMatchObject({
      kind: "noop",
      label: "Refresh Status",
      tone: "muted",
    });
  });

  it("publishes saved content where it was saved", () => {
    expect(plan({ contentChanged: true, target: "staging" }).script).toBe(
      "publish:content:staging",
    );
    expect(plan({ contentChanged: true }).script).toBe("publish:content:prod");
  });

  it("never suggests replacing Live content with Draft's", () => {
    const flags = [
      "contentChanged",
      "isStaging",
      "jobRunning",
      "localDirty",
      "localStagingMismatch",
      "productionCodeMatchesStaging",
      "ready",
      "readyToPromote",
    ] as const;
    const scripts = new Set<string>();
    for (const target of ["staging", "production"] as const) {
      for (let bits = 0; bits < 2 ** flags.length; bits += 1) {
        const input = Object.fromEntries(
          flags.map((flag, index) => [flag, Boolean(bits & (1 << index))]),
        );
        scripts.add(plan({ ...input, target }).script);
      }
    }
    expect([...scripts].sort()).toEqual([
      "",
      "publish:content:prod",
      "publish:content:staging",
      "release:prod:from-staging",
      "release:staging",
    ]);
  });
});
