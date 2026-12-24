import { describe, expect, it, vi } from "vite-plus/test";

import {
  buildRestoreScrollScript,
  evaluatePreviewGuestProbe,
  isRestorablePreviewUrl,
  parsePreviewGuestProbeResult,
  probePreviewGuest,
  type PreviewGuestProbeResult,
} from "./previewGuestProbe";

const cleanProbe = (overrides: Partial<PreviewGuestProbeResult> = {}): PreviewGuestProbeResult => ({
  url: "http://127.0.0.1:4173/docs?tab=api#install",
  title: "Docs",
  readyState: "complete",
  contentType: "text/html",
  scrollX: 0,
  scrollY: 480,
  dirtyForm: false,
  focusedEditable: false,
  beforeUnload: false,
  openDialog: false,
  activeMedia: false,
  hasSessionStorage: false,
  hasWebLocks: false,
  nodeBudgetExceeded: false,
  ...overrides,
});

describe("previewGuestProbe", () => {
  it("allows only http and https URLs for safe reconstruction", () => {
    expect(isRestorablePreviewUrl("http://localhost:3000/app?x=1#top")).toBe(true);
    expect(isRestorablePreviewUrl("https://example.com/path")).toBe(true);
    expect(isRestorablePreviewUrl("about:blank")).toBe(false);
    expect(isRestorablePreviewUrl("blob:https://example.com/123")).toBe(false);
    expect(isRestorablePreviewUrl("data:text/html,hi")).toBe(false);
    expect(isRestorablePreviewUrl("file:///tmp/index.html")).toBe(false);
    expect(isRestorablePreviewUrl("javascript:void(0)")).toBe(false);
    expect(isRestorablePreviewUrl("")).toBe(false);
    expect(isRestorablePreviewUrl(null)).toBe(false);
  });

  it("rejects malformed untrusted probe payloads and normalizes scroll coordinates", () => {
    expect(parsePreviewGuestProbeResult(null)).toBeNull();
    expect(parsePreviewGuestProbeResult({ url: "http://localhost:3000" })).toBeNull();
    expect(
      parsePreviewGuestProbeResult(cleanProbe({ scrollX: -12, scrollY: 319.6 })),
    ).toMatchObject({ scrollX: 0, scrollY: 320 });
  });

  it("classifies clean pages as restorable and fails closed on every unsafe guest hazard", () => {
    expect(evaluatePreviewGuestProbe(cleanProbe())).toEqual({
      restorable: true,
      url: "http://127.0.0.1:4173/docs?tab=api#install",
      title: "Docs",
      scrollX: 0,
      scrollY: 480,
    });

    const cases: ReadonlyArray<readonly [PreviewGuestProbeResult | null, string]> = [
      [null, "probe-failed"],
      [cleanProbe({ readyState: "interactive" }), "loading"],
      [cleanProbe({ url: "blob:http://127.0.0.1:4173/1" }), "non-restorable-url"],
      [cleanProbe({ contentType: "application/pdf" }), "pdf-document"],
      [cleanProbe({ openDialog: true }), "open-dialog"],
      [cleanProbe({ beforeUnload: true }), "beforeunload"],
      [cleanProbe({ dirtyForm: true }), "dirty-form"],
      [cleanProbe({ focusedEditable: true }), "dirty-form"],
      [cleanProbe({ activeMedia: true }), "active-media"],
      [cleanProbe({ hasSessionStorage: true }), "session-storage"],
      [cleanProbe({ hasWebLocks: true }), "web-locks"],
      [cleanProbe({ nodeBudgetExceeded: true }), "unverified-dom"],
    ];
    for (const [probe, expectedReason] of cases) {
      expect(evaluatePreviewGuestProbe(probe)).toEqual({
        restorable: false,
        reason: expectedReason,
      });
    }
  });

  it("fails closed when a guest script hangs behind a blocking dialog or rejects", async () => {
    vi.useFakeTimers();
    try {
      const pending = probePreviewGuest(
        { executeJavaScript: () => new Promise(() => undefined) },
        500,
      );
      await vi.advanceTimersByTimeAsync(500);
      expect(await pending).toBeNull();

      const rejected = await probePreviewGuest({
        executeJavaScript: () => Promise.reject(new Error("guest crashed")),
      });
      expect(rejected).toBeNull();

      const ok = await probePreviewGuest({
        executeJavaScript: () => Promise.resolve(cleanProbe()),
      });
      expect(ok?.scrollY).toBe(480);
    } finally {
      vi.useRealTimers();
    }
  });

  it("builds a scroll-restore script guarded by exact URL and untouched origin scroll", () => {
    const script = buildRestoreScrollScript({
      expectedUrl: "http://127.0.0.1:4173/docs#part",
      scrollX: 14.4,
      scrollY: 640.2,
    });
    expect(script).toContain(JSON.stringify("http://127.0.0.1:4173/docs#part"));
    expect(script).toContain("window.scrollX !== 0 || window.scrollY !== 0");
    expect(script).toContain("left: 14, top: 640");
  });
});
