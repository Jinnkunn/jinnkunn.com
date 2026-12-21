// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ReleasePanel } from "./ReleasePanel";

const siteAdmin = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));

vi.mock("./state", () => ({ useSiteAdmin: () => siteAdmin.current }));
vi.mock("../../shell/useTrayBindings", () => ({ dispatchReleaseState: vi.fn() }));
vi.mock("../../lib/notify", () => ({ notify: vi.fn() }));

const DRAFT_CODE = "a".repeat(40);
const OLDER_CODE = "b".repeat(40);

function snapshot(codeSha: string, contentSha: string) {
  return { codeSha, contentBranch: "", contentSha, deploymentId: "", versionId: codeSha, workerName: "" };
}

// What the Draft site answers when Live runs `liveCode` and has other content.
function draftSite(liveCode: string) {
  const data: Record<string, unknown> = {
    "/api/site-admin/promote-to-production": {
      preview: {
        contentDelta: {
          changedRows: 3,
          files: [{ relPath: "pages/example.mdx", sizeBytes: 10, updatedAtMs: 1 }],
          totalRows: 9,
          truncated: true,
        },
        mainSha: DRAFT_CODE,
        ok: true,
        production: snapshot(liveCode, "live"),
        productionDifferent: true,
        staging: snapshot(DRAFT_CODE, "draft"),
        stagingMatchesMain: true,
        stagingSha: DRAFT_CODE,
      },
    },
    "/api/site-admin/release-jobs?limit=8": { jobs: [], runners: { agents: [] } },
    "/api/site-admin/status": {
      build: {},
      env: {},
      source: { codeSha: DRAFT_CODE, deployableVersionReady: true, pendingDeploy: false },
    },
  };
  return async (path: string) =>
    path in data
      ? { data: data[path], ok: true, status: 200 }
      : { code: "NOT_FOUND", error: path, ok: false, status: 404 };
}

describe("ReleasePanel", () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  async function open(liveCode: string) {
    siteAdmin.current = {
      connection: { authToken: "test", baseUrl: "https://staging.example.test" },
      environment: { kind: "staging" },
      profiles: [],
      request: draftSite(liveCode),
      setMessage: vi.fn(),
      switchProfile: vi.fn(),
    };
    await act(async () => root.render(<ReleasePanel />));
    const text = container.textContent ?? "";
    const action = container.querySelector(".release-center__hero-actions .btn");
    return { action: action?.textContent, text };
  }

  it("does not treat different content as work to release", async () => {
    const { action, text } = await open(DRAFT_CODE);
    expect(action).toBe("Refresh Status");
    expect(text).toContain("Live runs the same code as Draft.");
    expect(text).not.toContain("Live behind Draft");
    expect(text).not.toContain("Behind Draft");
    expect(text).not.toMatch(/will land on/i);
  });

  it("offers a release when Live runs other code", async () => {
    const { action, text } = await open(OLDER_CODE);
    expect(action).toBe("Update Live Site");
    expect(text).toContain("Live behind Draft");
  });
});
