import { RunId, ThreadId, type PreviewVersion } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { filmFrames, versionMatches, versionPage } from "./previewVersionSelectors.ts";

const saved = (number: number): PreviewVersion => ({
  id: `v${number}`,
  threadId: ThreadId.make("inn"),
  runId: RunId.make(`run-${number}`),
  tabId: "page",
  runtime: "server",
  profileId: null,
  root: "",
  route: "/",
  port: 5173,
  siteKey: "inn-main",
  version: number,
  branch: "main",
  checkpoint: null,
  width: 754,
  height: 734,
  scrollX: 0,
  scrollY: 0,
  createdAt: "2026-12-17T15:00:00.000Z",
});

describe("preview version selectors", () => {
  it("names the page by its dev server port or its project file", () => {
    expect(versionPage({ root: "", route: "/rooms", port: 5173 })).toEqual({
      origin: "localhost:5173",
      path: "/rooms",
    });
    expect(versionPage({ root: "", route: "/index.html", port: null })).toEqual({
      origin: null,
      path: "index.html",
    });
    expect(versionPage({ root: "apps/site", route: "/about.html", port: null })).toEqual({
      origin: null,
      path: "apps/site/about.html",
    });
    expect(versionPage({ root: "", route: "/", port: null })).toEqual({ origin: null, path: "/" });
  });

  it.each([
    ["coral BUTTON", true],
    ["rooms button", true],
    ["http://localhost:5173/rooms", true],
    ["localhost:5173", true],
    ["v12", true],
    ["  ", true],
    ["coral checkout", false],
    ["localhost:3000", false],
  ])("searches the request, route, URL and number for %j", (query, matches) => {
    const page = { ...saved(12), route: "/rooms" };
    expect(versionMatches(page, "Make the button coral", query)).toBe(matches);
  });

  it("still finds a version by its page when its request isn't loaded", () => {
    const file = { ...saved(1), port: null, root: "site", route: "/index.html" };
    expect(versionMatches(file, null, "site/index.html")).toBe(true);
    expect(versionMatches(file, null, "coral")).toBe(false);
  });

  it("keeps pinned versions on the film while they are folded or filtered away", () => {
    const versions = [5, 4, 3, 2, 1].map(saved);
    const film = filmFrames(versions, ({ version }) => version === 3, ["v1", "v5", null]);
    expect(film.map(({ id }) => id)).toEqual(["v1", "v3", "v5"]);
  });
});
