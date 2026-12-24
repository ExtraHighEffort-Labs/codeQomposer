import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import type {
  DesktopPreviewBridge,
  PreviewVersionFrame,
  PreviewVersionVariantTarget,
} from "@t3tools/contracts";

import {
  acquireBrowserSurfaceActivity,
  useBrowserSurfaceStore,
} from "~/browser/browserSurfaceStore";
import { releaseCanvasMemory, releaseImageElement } from "~/browser/canvasMemory";
import { resolveBrowserViewportTransform } from "~/browser/browserViewportLayout";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import {
  readActivePreviewSessions,
  readThreadPreviewState,
  type ThreadPreviewState,
} from "~/previewStateStore";

import {
  captureDesktopGuest,
  captureRefusal,
  type DesktopGuest,
  type DesktopGuestNav,
  encodeWithinLimit,
  fitsViewport,
  type FrameSize,
  type GuestOverride,
  isSameDesktopPage,
  isUniformImage,
} from "./captureDesktopVersion.logic";
import { previewBridge } from "./previewBridge";

interface PreviewGuestElement extends HTMLElement {
  getURL(): string;
  isLoading(): boolean;
  getWebContentsId(): number;
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>;
  capturePage(): Promise<{ isEmpty(): boolean; toDataURL(): string }>;
}

const GUEST_METHODS = [
  "capturePage",
  "executeJavaScript",
  "getURL",
  "getWebContentsId",
  "isLoading",
] as const;

const OVERRIDE_ATTRIBUTE = "data-preview-capture";
const PNG_STILL = /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/u;

const captureTails = new Map<string, Promise<void>>();
let overrides = 0;

/**
 * Captures the desktop Preview guest of `runtimeTabId` once it has settled on `expectedUrl`, at
 * the page's CSS viewport size so frames from other displays and zooms line up with their scroll.
 * `variant` lays the page out at that preset and region, then puts it back. One capture per tab
 * runs at a time. Rejects with PreviewVersionError.
 */
export function captureDesktopVersion(
  runtimeTabId: string,
  expectedUrl: string,
  variant?: PreviewVersionVariantTarget,
): Promise<PreviewVersionFrame> {
  const capture = (captureTails.get(runtimeTabId) ?? Promise.resolve()).then(() =>
    captureGuest(runtimeTabId, expectedUrl, variant),
  );
  const tail = capture.then(
    () => undefined,
    () => undefined,
  );
  captureTails.set(runtimeTabId, tail);
  void tail.then(() => {
    if (captureTails.get(runtimeTabId) === tail) captureTails.delete(runtimeTabId);
  });
  return capture;
}

async function captureGuest(
  runtimeTabId: string,
  expectedUrl: string,
  variant: PreviewVersionVariantTarget | undefined,
): Promise<PreviewVersionFrame> {
  const size = variant !== undefined;
  const bridge = previewBridge;
  if (!bridge) throw captureRefusal("unavailable", size);
  const storeNav = hostedNavStatus(runtimeTabId);
  const element = storeNav ? previewGuestElement(runtimeTabId) : null;
  if (!storeNav || !element) throw captureRefusal("closed", size);
  // Keeps a hidden guest compositing behind the app, as desktop screenshots do.
  const release = acquireBrowserSurfaceActivity(runtimeTabId);
  const override = guestOverride(element, runtimeTabId);
  try {
    return await captureDesktopGuest(
      desktopGuest(element, runtimeTabId, storeNav, bridge, override),
      expectedUrl,
      (png, viewport) => renderFrame(png, viewport, size),
      variant,
    );
  } finally {
    override(null);
    release();
  }
}

function hostedNavStatus(runtimeTabId: string): (() => DesktopGuestNav) | null {
  for (const [threadKey, state] of Object.entries(readActivePreviewSessions())) {
    const threadRef = parseScopedThreadKey(threadKey);
    if (!threadRef) continue;
    const tabId = Object.keys(state.sessions).find(
      (id) =>
        !state.suppressedTabIds.has(id) &&
        previewRuntimeTabId(threadRef, state.serverEpoch, id) === runtimeTabId,
    );
    if (tabId) return () => guestNav(readThreadPreviewState(threadRef), tabId);
  }
  return null;
}

function guestNav(state: ThreadPreviewState, tabId: string): DesktopGuestNav {
  const status = state.desktopByTabId[tabId]?.navStatus ?? state.sessions[tabId]?.navStatus;
  if (!status || status._tag === "Idle") return { kind: "Idle", url: null };
  return { kind: status._tag, url: status.url };
}

function previewGuestElement(runtimeTabId: string): PreviewGuestElement | null {
  const guests = Array.from(document.querySelectorAll<HTMLElement>("webview")).filter(
    (element) => element.isConnected && element.dataset.previewTab === runtimeTabId,
  );
  const [guest] = guests;
  return guests.length === 1 && isPreviewGuest(guest) ? guest : null;
}

function isPreviewGuest(element: HTMLElement | undefined): element is PreviewGuestElement {
  return (
    element !== undefined &&
    GUEST_METHODS.every((method) => typeof Reflect.get(element, method) === "function")
  );
}

function desktopGuest(
  element: PreviewGuestElement,
  runtimeTabId: string,
  storeNav: () => DesktopGuestNav,
  bridge: Pick<DesktopPreviewBridge, "onStateChange">,
  override: DesktopGuest["override"],
): DesktopGuest {
  // Bridge events can arrive before the preview store applies them.
  let reportedNav: DesktopGuestNav | null = null;
  const navStatus = () => reportedNav ?? storeNav();
  return {
    connected: () => element.isConnected,
    webContentsId: () => {
      try {
        const id = element.getWebContentsId();
        return element.isConnected && Number.isInteger(id) && id > 0 ? id : null;
      } catch {
        return null;
      }
    },
    url: () => {
      try {
        return element.getURL();
      } catch {
        return null;
      }
    },
    loading: () => {
      try {
        return element.isLoading();
      } catch {
        return true;
      }
    },
    navStatus,
    evaluate: async (script) => element.executeJavaScript(script, false),
    capture: async () => {
      const image = await element.capturePage();
      return image.isEmpty() ? null : image.toDataURL();
    },
    watch: (listener) => {
      const mainFrame = (event: Event) => Reflect.get(event, "isMainFrame") !== false;
      const navigation = () => listener("navigation");
      const startNavigation = (event: Event) => {
        if (mainFrame(event))
          listener(Reflect.get(event, "isInPlace") === true ? "inPage" : "navigation");
      };
      const inPageNavigation = (event: Event) => {
        if (mainFrame(event)) listener("inPage");
      };
      const failedLoad = (event: Event) => {
        if (mainFrame(event)) navigation();
      };
      const load = () => listener("load");
      const gone = () => listener("gone");
      const handlers = [
        ["did-start-navigation", startNavigation],
        ["did-navigate", navigation],
        ["did-navigate-in-page", inPageNavigation],
        ["did-fail-load", failedLoad],
        ["did-attach", load],
        ["dom-ready", load],
        ["did-start-loading", load],
        ["did-stop-loading", load],
        ["render-process-gone", gone],
        ["destroyed", gone],
      ] as const;
      for (const [type, handler] of handlers) element.addEventListener(type, handler);
      const unsubscribe = bridge.onStateChange((tabId, state) => {
        if (tabId !== runtimeTabId) return;
        const previous = navStatus();
        const status = state.navStatus;
        reportedNav = { kind: status.kind, url: status.kind === "Idle" ? null : status.url };
        if (reportedNav.kind !== previous.kind) navigation();
        else if (reportedNav.url !== previous.url)
          listener(
            reportedNav.url !== null &&
              previous.url !== null &&
              isSameDesktopPage(reportedNav.url, previous.url)
              ? "inPage"
              : "navigation",
          );
      });
      return () => {
        unsubscribe();
        for (const [type, handler] of handlers) element.removeEventListener(type, handler);
      };
    },
    override,
  };
}

/**
 * Lays the guest out at another CSS viewport through a stylesheet of its own, which wins over
 * the inline sizes React keeps on the element, so removing it brings back whatever React set.
 */
function guestOverride(
  element: PreviewGuestElement,
  runtimeTabId: string,
): DesktopGuest["override"] {
  overrides += 1;
  const token = `capture-${overrides}`;
  const frame = element.parentElement;
  const viewport = element.closest<HTMLElement>("[data-preview-viewport]");
  const selector = (part: string) => `[${OVERRIDE_ATTRIBUTE}="${token}-${part}"]`;
  let sheet: CSSStyleSheet | null = null;
  let still: string | null = null;
  let cover = "";
  const remove = () => {
    const adopted = sheet;
    if (adopted)
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((each) => each !== adopted);
    sheet = null;
    still = null;
    cover = "";
    for (const node of [element, frame, viewport]) node?.removeAttribute(OVERRIDE_ATTRIBUTE);
  };
  return (override: GuestOverride | null) => {
    try {
      if (!override) {
        remove();
        return true;
      }
      if (!frame || !viewport || !element.isConnected) return false;
      if (override.still !== still) {
        still = override.still;
        cover =
          still !== null && PNG_STILL.test(still) && shownOnScreen(runtimeTabId)
            ? coverRule(selector("cover"), element, viewport, still)
            : "";
      }
      const size = override.size ? sizeRules(selector, frame, viewport, override.size) : "";
      if (size === null) return false;
      element.setAttribute(OVERRIDE_ATTRIBUTE, `${token}-guest`);
      frame.setAttribute(OVERRIDE_ATTRIBUTE, `${token}-frame`);
      viewport.setAttribute(OVERRIDE_ATTRIBUTE, `${token}-cover`);
      if (!sheet) {
        const created = new CSSStyleSheet();
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, created];
        sheet = created;
      }
      // Input meant for the page as shown must not land on it while it is laid out otherwise.
      sheet.replaceSync(
        `${selector("guest")} { pointer-events: none !important; }\n${cover}\n${size}`,
      );
      return true;
    } catch {
      return false;
    }
  };
}

function shownOnScreen(runtimeTabId: string): boolean {
  const presentation = useBrowserSurfaceStore.getState().byTabId[runtimeTabId];
  return presentation?.visible === true && presentation.rect !== null;
}

function coverRule(
  selector: string,
  element: HTMLElement,
  viewport: HTMLElement,
  still: string,
): string {
  const box = element.getBoundingClientRect();
  const host = viewport.getBoundingClientRect();
  const left = box.left - host.left + viewport.scrollLeft;
  const top = box.top - host.top + viewport.scrollTop;
  return `${selector}::after { content: ""; position: absolute; left: ${left}px; top: ${top}px; width: ${box.width}px; height: ${box.height}px; z-index: 1; background: url("${still}") 0 0 / 100% 100% no-repeat; }`;
}

function sizeRules(
  selector: (part: string) => string,
  frame: HTMLElement,
  viewport: HTMLElement,
  size: NonNullable<GuestOverride["size"]>,
): string | null {
  // The page's pixel ratio over the app's is its zoom over the app's, as React sizes the guest.
  const ratio = size.devicePixelRatio / window.devicePixelRatio;
  const width = size.width * ratio;
  const height = size.height * ratio;
  if (!(width > 0 && height > 0)) return null;
  const origin = frame.getBoundingClientRect();
  const clip = viewport.getBoundingClientRect();
  // Fit inside the viewport and the window, where every tile of the guest gets painted.
  const scale = Math.min(
    1,
    (Math.min(clip.right, window.innerWidth) - origin.left) / width,
    (Math.min(clip.bottom, window.innerHeight) - origin.top) / height,
  );
  if (!Number.isFinite(scale) || scale <= 0) return null;
  const transform = resolveBrowserViewportTransform(scale, true) ?? "none";
  const guest = `${selector("guest")} { width: ${width}px !important; height: ${height}px !important; transform: ${transform} !important; }`;
  return scale < 1
    ? `${guest}\n${selector("frame")} { transform-style: preserve-3d !important; }`
    : guest;
}

async function renderFrame(png: string, viewport: FrameSize, size: boolean): Promise<string> {
  const image = new Image();
  const canvas = document.createElement("canvas");
  let blob: Blob | null;
  try {
    image.src = png;
    await image.decode();
    if (!fitsViewport({ width: image.naturalWidth, height: image.naturalHeight }, viewport))
      throw captureRefusal("changed", size);
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    const context = canvas.getContext("2d");
    if (!context) throw captureRefusal("failed", size);
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, viewport.width, viewport.height);
    const { data } = context.getImageData(0, 0, viewport.width, viewport.height);
    if (isUniformImage(new Uint32Array(data.buffer))) throw captureRefusal("blank", size);
    blob = await encodeWithinLimit(
      (type, quality) =>
        new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality)),
    );
  } finally {
    releaseImageElement(image);
    releaseCanvasMemory(canvas);
  }
  if (!blob) throw captureRefusal("tooLarge", size);
  return readDataUrl(blob);
}

function readDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === "string"
        ? resolve(reader.result)
        : reject(new Error("The frame could not be read."));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
