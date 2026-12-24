import { type PreviewVersion, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { captureFacts, versionCardState } from "./PreviewVersionCard.logic";
import type { PreviewVersionProgress } from "./previewVersionState";

const capture = (overrides: Partial<PreviewVersion>): PreviewVersion => ({
  threadId: ThreadId.make("thread"),
  runId: RunId.make("run-2"),
  tabId: "tab-1",
  runtime: "server",
  profileId: null,
  root: "",
  route: "/",
  port: 5173,
  id: "4f1d7b0e-5a38-4c1e-9d3f-2b6a8c0e7f12",
  siteKey: "site",
  version: 2,
  branch: "main",
  checkpoint: null,
  width: 754,
  height: 734,
  scrollX: 0,
  scrollY: 0,
  createdAt: "2026-12-17T14:31:00.000Z",
  ...overrides,
});
const first = capture({
  id: "9a2c4e6f-1b3d-4a5c-8e7f-0d2b4c6e8a10",
  runId: RunId.make("run-1"),
  version: 1,
});
const second = capture({});
const progress = (
  status: PreviewVersionProgress["status"],
  previous: PreviewVersion | null,
): PreviewVersionProgress => ({ runId: RunId.make("run-3"), number: 3, previous, status });

describe("preview version card", () => {
  it.each([
    { name: "live in its tab", card: second, live: true, current: null, state: "live" },
    {
      name: "replaced or navigated away",
      card: second,
      live: false,
      current: null,
      state: "saved",
    },
    {
      name: "on screen while the next version builds",
      card: second,
      live: true,
      current: progress("building", second),
      state: "holding",
    },
    {
      name: "the last working version after a failed edit",
      card: second,
      live: true,
      current: progress("failed", second),
      state: "kept",
    },
    {
      name: "kept while Preview shows its restored image instead of the tab",
      card: second,
      live: false,
      current: progress("failed", second),
      state: "kept",
    },
    {
      name: "live while another site builds its first version",
      card: second,
      live: true,
      current: progress("building", null),
      state: "live",
    },
    {
      name: "saved while a newer version of its site builds",
      card: first,
      live: false,
      current: progress("building", second),
      state: "saved",
    },
  ] as const)("reads as $state when $name", ({ card, live, current, state }) => {
    expect(versionCardState(card, live, current)).toBe(state);
  });

  it("names the reused tab and any page other than home", () => {
    expect(captureFacts(second, first)).toEqual({ sameTab: true, page: null });
    expect(captureFacts(second, capture({ tabId: "tab-2" }))).toEqual({
      sameTab: false,
      page: null,
    });
    expect(captureFacts(capture({ route: "/index.html" }), null)).toEqual({
      sameTab: false,
      page: null,
    });
    expect(captureFacts(capture({ route: "/pricing" }), null).page).toBe("/pricing");
  });
});
