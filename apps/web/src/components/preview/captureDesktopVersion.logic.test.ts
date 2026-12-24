import * as NodeVM from "node:vm";

import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { PreviewVersionVariantTarget } from "@t3tools/contracts";

import {
  captureDesktopGuest,
  captureRefusal,
  type CaptureRefusal,
  type DesktopGuest,
  type DesktopGuestNav,
  type DesktopGuestSignal,
  encodeWithinLimit,
  fitsViewport,
  type FrameSize,
  guestPageRefusal,
  type GuestOverride,
  isSameDesktopPage,
  PAINTED_PAGE_SCRIPT,
  parseGuestPage,
} from "./captureDesktopVersion.logic";

const PAGE_URL = "http://localhost:5173/";
const PNG = "data:image/png;base64,iVBORw0KGgo=";
const STORED = "data:image/jpeg;base64,/9j/";
const SETTLED_PAGE = {
  readyState: "complete",
  status: 200,
  overlay: false,
  painted: true,
  scrollX: 0,
  scrollY: 640,
  width: 1280,
  height: 800,
};

interface FakeGuestState {
  connected: boolean;
  loading: boolean;
  url: string | null;
  nav: DesktopGuestNav;
  /** Successive page reads; the last one repeats. */
  pages: unknown[];
}

function fakeGuest() {
  const listeners = new Set<(signal: DesktopGuestSignal) => void>();
  const state: FakeGuestState = {
    connected: true,
    loading: false,
    url: PAGE_URL,
    nav: { kind: "Success", url: PAGE_URL },
    pages: [SETTLED_PAGE],
  };
  const evaluate = vi.fn(async (_script: string) =>
    state.pages.length > 1 ? state.pages.shift() : state.pages[0],
  );
  const capture = vi.fn(async (): Promise<string | null> => PNG);
  const guest: DesktopGuest = {
    connected: () => state.connected,
    webContentsId: () => 7,
    url: () => state.url,
    loading: () => state.loading,
    navStatus: () => state.nav,
    evaluate,
    capture,
    watch: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    override: () => true,
  };
  const emit = (signal: DesktopGuestSignal) => {
    for (const listener of listeners) listener(signal);
  };
  return { guest, state, evaluate, capture, emit };
}

interface FakePage {
  width: number;
  height: number;
  scrollY: number;
  /** The document's height at a viewport width; at most the viewport when it does not scroll. */
  documentHeight: (width: number) => number;
  /** Ignores scrolling, as a page behind a modal dialog does. */
  locked: boolean;
  /** A panel filling the middle that scrolls instead of the window. */
  panel: { readonly scrollTop: number; readonly range: number } | null;
  /** The CSS size a requested size lands at, as zoom rounding may move it. */
  land: (size: FrameSize) => FrameSize;
  onScroll: () => void;
}

type FakeGuest = ReturnType<typeof fakeGuest>;

/** A guest whose page runs the real scripts and resizes a frame after each override. */
function fakeSizedGuest(
  arrange: (page: FakePage, guest: Pick<FakeGuest, "capture" | "emit">) => void,
) {
  const base = fakeGuest();
  const page: FakePage = {
    width: 1280,
    height: 800,
    scrollY: 640,
    // A phone stacks the sections, so the page grows taller.
    documentHeight: (width) => (width < 600 ? 4_000 : 2_400),
    locked: false,
    panel: null,
    land: (size) => size,
    onScroll: () => undefined,
  };
  arrange(page, base);
  const found = { width: page.width, height: page.height, scrollY: page.scrollY };
  const resized = new Set<() => void>();
  const root = {
    get scrollHeight() {
      return Math.max(page.height, page.documentHeight(page.width));
    },
    get clientHeight() {
      return page.height;
    },
  };
  const scrollMax = () => root.scrollHeight - root.clientHeight;
  const context = NodeVM.createContext({
    window: {
      get innerWidth() {
        return page.width;
      },
      get innerHeight() {
        return page.height;
      },
      scrollX: 0,
      get scrollY() {
        return page.scrollY;
      },
      devicePixelRatio: 2,
      scrollTo: ({ top }: { readonly top: number }) => {
        if (page.locked) return;
        page.scrollY = Math.min(Math.max(top, 0), scrollMax());
        page.onScroll();
      },
      addEventListener: (_type: string, listener: () => void) => resized.add(listener),
      removeEventListener: (_type: string, listener: () => void) => resized.delete(listener),
    },
    document: {
      readyState: "complete",
      scrollingElement: root,
      documentElement: root,
      images: [],
      fonts: { status: "loaded" },
      getAnimations: () => [],
      elementFromPoint: () =>
        page.panel && {
          scrollTop: page.panel.scrollTop,
          scrollHeight: page.height + page.panel.range,
          clientHeight: page.height,
          parentElement: root,
        },
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    getComputedStyle: () => ({ overflowY: "auto" }),
    performance: {
      getEntriesByType: (type: string) => (type === "navigation" ? [{ responseStatus: 200 }] : []),
    },
    requestAnimationFrame: (callback: () => void) => setTimeout(callback, 16),
    cancelAnimationFrame: (frame: ReturnType<typeof setTimeout>) => clearTimeout(frame),
    setTimeout,
    clearTimeout,
  });
  const overrides: Array<GuestOverride | null> = [];
  const guest: DesktopGuest = {
    ...base.guest,
    evaluate: async (script) => NodeVM.runInContext(script, context),
    override: (override) => {
      overrides.push(override);
      const next = override?.size ? page.land(override.size) : found;
      // The guest takes its new size a frame later, as Electron resizes it.
      setTimeout(() => {
        page.width = next.width;
        page.height = next.height;
        page.scrollY = Math.min(page.scrollY, scrollMax());
        for (const listener of resized) listener();
      }, 16);
      return true;
    },
  };
  return { guest, page, found, overrides };
}

const refused = (refusal: CaptureRefusal, size = false) => {
  const { reason, detail } = captureRefusal(refusal, size);
  return { reason, detail };
};

describe("captureDesktopGuest", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("captures a settled page with its CSS viewport and scroll position", async () => {
    vi.useFakeTimers();
    const { guest } = fakeGuest();
    const render = vi.fn(async () => STORED);

    const frame = captureDesktopGuest(guest, PAGE_URL, render);
    await vi.advanceTimersByTimeAsync(500);

    await expect(frame).resolves.toEqual({
      src: STORED,
      width: 1280,
      height: 800,
      scrollX: 0,
      scrollY: 640,
    });
    expect(render).toHaveBeenCalledWith(PNG, { width: 1280, height: 800 });
  });

  it("waits for the load to finish and the page to stay quiet before reading it", async () => {
    vi.useFakeTimers();
    const { guest, state, evaluate, emit } = fakeGuest();
    state.loading = true;
    state.nav = { kind: "Loading", url: PAGE_URL };

    const frame = captureDesktopGuest(guest, PAGE_URL, async () => STORED);
    await vi.advanceTimersByTimeAsync(2_000);
    state.loading = false;
    state.nav = { kind: "Success", url: PAGE_URL };
    emit("load");
    await vi.advanceTimersByTimeAsync(400);
    emit("navigation");
    await vi.advanceTimersByTimeAsync(400);
    expect(evaluate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);

    await expect(frame).resolves.toMatchObject({ src: STORED });
  });

  const refusalCases: ReadonlyArray<
    readonly [string, (state: FakeGuestState) => void, CaptureRefusal, number]
  > = [
    [
      "never stops loading",
      (state) => {
        state.loading = true;
      },
      "loading",
      15_000,
    ],
    [
      "failed to load",
      (state) => {
        state.nav = { kind: "LoadFailed", url: PAGE_URL };
      },
      "loadFailed",
      500,
    ],
    [
      "shows another route",
      (state) => {
        state.url = "http://localhost:5173/about";
        state.nav = { kind: "Success", url: state.url };
      },
      "otherPage",
      500,
    ],
    [
      "scrolls between reads",
      (state) => {
        state.pages = [SETTLED_PAGE, { ...SETTLED_PAGE, scrollY: 0 }];
      },
      "changed",
      500,
    ],
    [
      "tab closed",
      (state) => {
        state.connected = false;
      },
      "closed",
      0,
    ],
  ];

  it.each(refusalCases)("refuses when the %s", async (_case, arrange, refusal, wait) => {
    vi.useFakeTimers();
    const { guest, state } = fakeGuest();
    arrange(state);

    const settled = expect(
      captureDesktopGuest(guest, PAGE_URL, async () => STORED),
    ).rejects.toMatchObject(refused(refusal));
    await vi.advanceTimersByTimeAsync(wait);

    await settled;
  });

  it("refuses pixels read while the page navigates", async () => {
    vi.useFakeTimers();
    const { guest, capture, emit } = fakeGuest();
    capture
      .mockImplementationOnce(async () => PNG)
      .mockImplementationOnce(async () => {
        emit("navigation");
        return PNG;
      });
    const render = vi.fn(async () => STORED);

    const settled = expect(captureDesktopGuest(guest, PAGE_URL, render)).rejects.toMatchObject(
      refused("changed"),
    );
    await vi.advanceTimersByTimeAsync(500);

    await settled;
    expect(render).not.toHaveBeenCalled();
  });

  const PHONE_FOOTER: PreviewVersionVariantTarget = { device: "phone", region: "footer" };
  const phone = { width: 390, height: 844, devicePixelRatio: 2 };
  const exact = (size: FrameSize) => size;
  const pixelShort = (size: FrameSize) => ({
    width: Math.floor(size.width - 0.5),
    height: Math.floor(size.height - 0.5),
  });
  const sizeCases: ReadonlyArray<
    readonly [
      string,
      PreviewVersionVariantTarget,
      (size: FrameSize) => FrameSize,
      { readonly width: number; readonly height: number; readonly scrollY: number },
      ReadonlyArray<GuestOverride | null>,
    ]
  > = [
    [
      "a phone footer",
      PHONE_FOOTER,
      exact,
      { width: 390, height: 844, scrollY: 3_156 },
      [{ size: phone, still: PNG }, { size: null, still: PNG }, null],
    ],
    [
      "a phone footer on a guest that lands a pixel short",
      PHONE_FOOTER,
      pixelShort,
      { width: 390, height: 844, scrollY: 3_156 },
      [
        { size: phone, still: PNG },
        { size: { width: 390.5, height: 844.5, devicePixelRatio: 2 }, still: PNG },
        { size: null, still: PNG },
        null,
      ],
    ],
    [
      "a tablet top",
      { device: "tablet", region: "top" },
      exact,
      { width: 820, height: 1_180, scrollY: 0 },
      [
        { size: { width: 820, height: 1_180, devicePixelRatio: 2 }, still: PNG },
        { size: null, still: PNG },
        null,
      ],
    ],
    [
      "the footer at the size the page has",
      { device: "desktop", region: "footer" },
      exact,
      { width: 1280, height: 800, scrollY: 1_600 },
      [{ size: null, still: PNG }, null],
    ],
  ];

  it.each(sizeCases)(
    "captures %s, then puts the page back as found",
    async (_case, variant, land, expected, overrides) => {
      vi.useFakeTimers();
      const sized = fakeSizedGuest((page, { emit }) => {
        page.land = land;
        // A scroll spy rewrites the fragment, which keeps the document.
        page.onScroll = () => emit("inPage");
      });
      const render = vi.fn(async () => STORED);

      const frame = captureDesktopGuest(sized.guest, PAGE_URL, render, variant);
      await vi.advanceTimersByTimeAsync(5_000);

      await expect(frame).resolves.toEqual({ src: STORED, scrollX: 0, ...expected });
      expect(render).toHaveBeenCalledWith(PNG, { width: expected.width, height: expected.height });
      expect(sized.overrides).toEqual(overrides);
      const { width, height, scrollY } = sized.page;
      expect({ width, height, scrollY }).toEqual(sized.found);
    },
  );

  const sizeRefusalCases: ReadonlyArray<
    readonly [
      string,
      (page: FakePage, guest: Pick<FakeGuest, "capture" | "emit">) => void,
      CaptureRefusal,
      boolean,
    ]
  > = [
    [
      "lands off its preset size",
      (page) => {
        page.land = (size) => ({ width: size.width - 3, height: size.height });
      },
      "size",
      true,
    ],
    [
      "cannot scroll, as behind a dialog",
      (page) => {
        page.locked = true;
      },
      "region",
      true,
    ],
    [
      "scrolls inside a panel instead of the window",
      (page) => {
        page.scrollY = 0;
        page.documentHeight = () => 0;
        page.panel = { scrollTop: 0, range: 2_200 };
      },
      "region",
      true,
    ],
    [
      "navigates away mid-capture",
      (_page, { capture, emit }) => {
        capture
          .mockImplementationOnce(async () => PNG)
          .mockImplementationOnce(async () => {
            emit("navigation");
            return PNG;
          });
      },
      "changed",
      // A new document has its own scroll, so only the size override comes off.
      false,
    ],
  ];

  it.each(sizeRefusalCases)(
    "refuses another size when the page %s, and takes the override off",
    async (_case, arrange, refusal, restoresScroll) => {
      vi.useFakeTimers();
      const sized = fakeSizedGuest(arrange);
      const render = vi.fn(async () => STORED);

      const settled = expect(
        captureDesktopGuest(sized.guest, PAGE_URL, render, PHONE_FOOTER),
      ).rejects.toMatchObject(refused(refusal, true));
      await vi.advanceTimersByTimeAsync(5_000);

      await settled;
      expect(render).not.toHaveBeenCalled();
      expect(sized.overrides.at(-1)).toBeNull();
      const { width, height, scrollY } = sized.page;
      expect({ width, height }).toEqual({ width: sized.found.width, height: sized.found.height });
      expect(scrollY === sized.found.scrollY).toBe(restoresScroll);
    },
  );
});

describe("desktop capture checks", () => {
  it.each([
    ["http://127.0.0.1:5173/#pricing", PAGE_URL, true],
    ["http://localhost:5173/", "http://localhost:5174/", false],
    ["http://localhost:5173/about", PAGE_URL, false],
    ["http://localhost:5173/?tab=2", PAGE_URL, false],
    ["http://example.test:5173/", PAGE_URL, false],
    ["chrome-error://chromewebdata/", "chrome-error://chromewebdata/", false],
    [null, PAGE_URL, false],
  ] as const)("matches %s against %s", (actual, expected, same) => {
    expect(isSameDesktopPage(actual, expected)).toBe(same);
  });

  it("reads only well-formed page state", () => {
    expect(parseGuestPage({ ...SETTLED_PAGE, scrollX: 10.6, width: 1279.6 })).toEqual({
      ...SETTLED_PAGE,
      scrollX: 11,
      width: 1280,
    });
    expect(parseGuestPage({ ...SETTLED_PAGE, height: 0 })).toBeNull();
    expect(parseGuestPage({ ...SETTLED_PAGE, scrollY: "640" })).toBeNull();
    expect(parseGuestPage(undefined)).toBeNull();
  });

  it.each([
    [{ status: 500 }, "loadFailed"],
    [{ readyState: "interactive" }, "loading"],
    [{ overlay: true }, "overlay"],
    [{ painted: false }, "hidden"],
    [{}, null],
  ] as const)("refuses page state %o as %s", (patch, refusal) => {
    expect(guestPageRefusal({ ...SETTLED_PAGE, ...patch })).toBe(refusal);
  });

  it("accepts device-pixel captures with the viewport's shape", () => {
    const viewport = { width: 1280, height: 800 };
    expect(fitsViewport({ width: 2560, height: 1600 }, viewport)).toBe(true);
    expect(fitsViewport({ width: 1407, height: 880 }, viewport)).toBe(true);
    expect(fitsViewport({ width: 2560, height: 1300 }, viewport)).toBe(false);
    expect(fitsViewport({ width: 0, height: 0 }, viewport)).toBe(false);
  });

  it("falls back to JPEG when a PNG frame would exceed the frame limit", async () => {
    const sizes: Record<string, number> = { "image/png": 5_000_000, "image/jpeg": 900_000 };
    await expect(
      encodeWithinLimit(async (type) => ({ type, size: sizes[type] ?? 0 })),
    ).resolves.toEqual({ type: "image/jpeg", size: 900_000 });
    await expect(
      encodeWithinLimit(async (type) => ({ type, size: 5_000_000 })),
    ).resolves.toBeNull();
  });
});

describe("guest page script", () => {
  // A Next.js dev page always has the portal for its indicator; only the dialog is an error.
  function runPageScript(page: { readonly overlay?: string; readonly nextDialog?: boolean }) {
    const portal = {
      shadowRoot: {
        querySelector: (selector: string) =>
          page.nextDialog && selector.includes("[data-nextjs-dialog]") ? {} : null,
      },
    };
    const context = NodeVM.createContext({
      document: {
        readyState: "complete",
        querySelector: (selector: string) =>
          page.overlay !== undefined && selector.split(", ").includes(page.overlay) ? {} : null,
        querySelectorAll: (selector: string) => (selector === "nextjs-portal" ? [portal] : []),
      },
      performance: {
        getEntriesByType: (type: string) =>
          type === "navigation" ? [{ responseStatus: 200 }] : [],
      },
      window: { scrollX: 0, scrollY: 640, innerWidth: 1280, innerHeight: 800 },
      requestAnimationFrame: (callback: () => void) => {
        queueMicrotask(callback);
        return 1;
      },
      cancelAnimationFrame: () => undefined,
      setTimeout: () => 1,
      clearTimeout: () => undefined,
    });
    const result: unknown = NodeVM.runInContext(PAINTED_PAGE_SCRIPT, context);
    return result;
  }

  it.each([
    [{}, false],
    [{ overlay: "vite-error-overlay" }, true],
    [{ nextDialog: true }, true],
  ] as const)("reads the page %o with overlay %s", async (page, overlay) => {
    expect(parseGuestPage(await runPageScript(page))).toEqual({ ...SETTLED_PAGE, overlay });
  });
});
