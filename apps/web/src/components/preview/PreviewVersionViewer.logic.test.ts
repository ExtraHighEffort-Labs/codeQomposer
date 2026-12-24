import { RunId, ThreadId, type PreviewVersion } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { initialComparison, versionPage } from "./PreviewVersionViewer.logic";

const version = (id: string, number: number, createdAt: string): PreviewVersion => ({
  id,
  threadId: ThreadId.make("thread"),
  runId: RunId.make(`run-${id}`),
  tabId: "tab",
  runtime: "server",
  profileId: null,
  root: "",
  route: "/",
  port: 5173,
  siteKey: "site",
  version: number,
  branch: "main",
  checkpoint: null,
  width: 754,
  height: 734,
  scrollX: 0,
  scrollY: 0,
  createdAt,
});

describe("saved preview versions", () => {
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

  it("starts with the previous capture, a saved reference, or the snapshot chosen in history", () => {
    const first = version("a", 1, "2026-12-17T14:14:00.000Z");
    const second = version("b", 2, "2026-12-17T14:31:00.000Z");
    const latest = version("c", 3, second.createdAt);
    const versions = [latest, second, first];
    expect(initialComparison(versions, latest, null)).toEqual({ before: "b", after: "c" });
    expect(initialComparison(versions, latest, first)).toEqual({ before: "a", after: "c" });
    expect(initialComparison(versions, second, first)).toEqual({ before: "b", after: "c" });
    expect(initialComparison(versions, latest, latest)).toEqual({ before: "b", after: "c" });
    expect(initialComparison([latest, second], latest, first)).toEqual({ before: "b", after: "c" });
    expect(initialComparison([latest], latest, null)).toBeNull();
  });
});
