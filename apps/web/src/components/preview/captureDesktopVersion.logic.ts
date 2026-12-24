import {
  type DesktopPreviewNavStatus,
  PREVIEW_VERSION_FRAME_MAX_LENGTH,
  PREVIEW_VERSION_SIZES,
  PreviewVersionError,
  type PreviewVersionFrame,
  type PreviewVersionVariantTarget,
} from "@t3tools/contracts";
import { isLoopbackHost } from "@t3tools/shared/preview";
import { PREVIEW_SCROLL_HELPERS, showsPreviewRegion } from "@t3tools/shared/previewViewport";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { mSource, msg } from "gt-react";

const SETTLE_TIMEOUT_MS = 15_000;
const QUIET_MS = 500;
const PAGE_TIMEOUT_MS = 3_000;
const PAINT_TIMEOUT_MS = 1_000;
const CAPTURE_ATTEMPTS = 3;
const CAPTURE_ATTEMPT_TIMEOUT_MS = 1_000;
const CAPTURE_RETRY_DELAY_MS = 120;
const MAX_VIEWPORT_SIZE = 16_384;
const ASPECT_TOLERANCE = 0.02;
const PNG_DATA_URL_PREFIX = "data:image/png;base64,";
const RESIZE_TIMEOUT_MS = 2_000;
const VISIBLE_TIMEOUT_MS = 1_000;
// Outlasts the waits inside the size and region scripts.
const SIZE_PAGE_TIMEOUT_MS = 6_000;
// Rounding at some zoom levels lands a guest a pixel or two off its preset.
const RESIZE_SLACK = 2;

const SIZE_NOT_READY = msg("The page was not ready, so this size was not captured.");
const SIZE_CHANGED = msg("The page changed during capture, so this size was not captured.");
const SIZE_FAILED = msg("Preview could not capture the page at this size.");

/** Each refusal's reason and detail, with the detail for another size where it differs. */
const REFUSALS = {
  unavailable: ["invalid", msg("Only the desktop app can capture this Preview tab.")],
  closed: [
    "not-found",
    msg("This Preview tab closed before its page was captured."),
    msg("This Preview tab closed before this size was captured."),
  ],
  loading: [
    "not-ready",
    msg("The page did not finish loading, so no version was captured."),
    SIZE_NOT_READY,
  ],
  loadFailed: [
    "not-ready",
    msg("The page failed to load, so no version was captured."),
    SIZE_NOT_READY,
  ],
  overlay: [
    "not-ready",
    msg("The page is showing an error, so no version was captured."),
    msg("The page is showing an error, so this size was not captured."),
  ],
  hidden: [
    "not-ready",
    msg("Preview could not draw the page, so no version was captured."),
    SIZE_NOT_READY,
  ],
  changed: [
    "not-ready",
    msg("The page changed during capture, so no version was captured."),
    SIZE_CHANGED,
  ],
  blank: ["not-ready", msg("The page is blank, so no version was captured."), SIZE_NOT_READY],
  otherPage: [
    "invalid",
    msg("Preview is showing a different page, so no version was captured."),
    SIZE_CHANGED,
  ],
  tooLarge: ["failed", msg("The page is too large to save as a version."), SIZE_FAILED],
  failed: ["failed", msg("Preview could not capture the page."), SIZE_FAILED],
  size: ["failed", SIZE_FAILED],
  region: [
    "not-ready",
    msg("Preview could not scroll the page to that part, so this size was not captured."),
  ],
} as const satisfies Record<string, Refusal>;

type Refusal = readonly [
  reason: PreviewVersionError["reason"],
  detail: string,
  sizeDetail?: string,
];

export type CaptureRefusal = keyof typeof REFUSALS;

type Refuse = (refusal: CaptureRefusal) => PreviewVersionError;

const isPreviewVersionError = Schema.is(PreviewVersionError);

/** `size` words the detail for a capture at another size of a saved version. */
export function captureRefusal(refusal: CaptureRefusal, size = false): PreviewVersionError {
  const [reason, detail, sizeDetail = detail]: Refusal = REFUSALS[refusal];
  return new PreviewVersionError({ reason, detail: mSource(size ? sizeDetail : detail) });
}

/** "inPage" is a main-frame navigation that keeps the document, such as a new fragment. */
export type DesktopGuestSignal = "navigation" | "inPage" | "load" | "gone";

export interface DesktopGuestNav {
  readonly kind: DesktopPreviewNavStatus["kind"];
  readonly url: string | null;
}

export interface GuestOverride {
  /** The CSS viewport to lay the page out at, given its devicePixelRatio; null keeps its own. */
  readonly size: (FrameSize & { readonly devicePixelRatio: number }) | null;
  /** A PNG of the guest as it was, shown over it while it is on screen. */
  readonly still: string | null;
}

export interface DesktopGuest {
  readonly connected: () => boolean;
  /** Null until the guest's first dom-ready. */
  readonly webContentsId: () => number | null;
  readonly url: () => string | null;
  readonly loading: () => boolean;
  readonly navStatus: () => DesktopGuestNav;
  readonly evaluate: (script: string) => Promise<unknown>;
  /** The visible page as a PNG data URL in device pixels, or null for an empty image. */
  readonly capture: () => Promise<string | null>;
  readonly watch: (listener: (signal: DesktopGuestSignal) => void) => () => void;
  /** Applies `override` until the next call, or removes it for null. False when it cannot. */
  readonly override: (override: GuestOverride | null) => boolean;
}

export interface FrameSize {
  readonly width: number;
  readonly height: number;
}

const OVERLAY_SELECTOR =
  "vite-error-overlay, #webpack-dev-server-client-overlay, #__parcel__error__overlay__";
// Next.js keeps its dev indicator in this portal too; only its error dialog counts.
const NEXT_DIALOG_SELECTOR = "[data-nextjs-dialog], [data-nextjs-dialog-overlay]";
// Two guest frames prove it is painting, so the next capture holds current pixels.
const PAINT_PROBE = `await new Promise((resolve) => {
    let frame = 0;
    const timer = setTimeout(() => { cancelAnimationFrame(frame); resolve(false); }, ${PAINT_TIMEOUT_MS});
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => { clearTimeout(timer); resolve(true); });
    });
  })`;

const pageScript = (painted: string, prelude = "", fields = "") => `(async () => {${prelude}
  const painted = ${painted};
  const nextDialog = Array.from(document.querySelectorAll("nextjs-portal")).some(
    (portal) => portal.shadowRoot?.querySelector(${JSON.stringify(NEXT_DIALOG_SELECTOR)}) != null,
  );
  const [navigation] = performance.getEntriesByType("navigation");
  return {
    readyState: document.readyState,
    status: navigation?.responseStatus ?? 0,
    overlay: nextDialog || document.querySelector(${JSON.stringify(OVERLAY_SELECTOR)}) != null,
    painted,
    scrollX: window.scrollX,
    scrollY: window.scrollY,
    width: window.innerWidth,
    height: window.innerHeight,${fields}
  };
})()`;

/** Read-only scripts for the guest page; neither takes outside input. */
export const PAINTED_PAGE_SCRIPT = pageScript(PAINT_PROBE);
const PAGE_SCRIPT = pageScript("true");

const SIZE_FIELDS = `
    devicePixelRatio: window.devicePixelRatio,
    scrollMax: scrollMax(),
    panel: panel(),`;

const SIZE_PAGE_SCRIPT = pageScript(PAINT_PROBE, PREVIEW_SCROLL_HELPERS, SIZE_FIELDS);

// The size and scroll scripts take no outside input beyond numbers written through this.
const int = (value: number) => String(Math.round(value));

/** Waits until the page is `size` or leaves `from`, its size when the script starts for null. */
function resizeScript(size: FrameSize, from: FrameSize | null): string {
  const [fromWidth, fromHeight] = from
    ? [int(from.width), int(from.height)]
    : ["window.innerWidth", "window.innerHeight"];
  return pageScript(
    PAINT_PROBE,
    `${PREVIEW_SCROLL_HELPERS}
  const [fromWidth, fromHeight] = [${fromWidth}, ${fromHeight}];
  const ready = () =>
    (window.innerWidth === ${int(size.width)} && window.innerHeight === ${int(size.height)}) ||
    window.innerWidth !== fromWidth || window.innerHeight !== fromHeight;
  if (!ready())
    await new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        window.removeEventListener("resize", check);
        resolve();
      };
      const check = () => {
        if (ready()) finish();
      };
      const timer = setTimeout(finish, ${RESIZE_TIMEOUT_MS});
      window.addEventListener("resize", check);
    });`,
    SIZE_FIELDS,
  );
}

function regionScript(region: PreviewVersionVariantTarget["region"]): string {
  const footer = region === "footer";
  return pageScript(
    PAINT_PROBE,
    `${PREVIEW_SCROLL_HELPERS}
  const frame = () =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, ${PAINT_TIMEOUT_MS});
      requestAnimationFrame(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  const shown = (element) => {
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.bottom > 0 && box.right > 0 &&
      box.top < window.innerHeight && box.left < window.innerWidth;
  };
  // Images scrolled into view, late fonts and finite animations such as reveals on scroll.
  const visible = () => {
    const pending = [];
    for (const image of Array.from(document.images)) {
      if (!image.complete && shown(image)) pending.push(image.decode().catch(() => undefined));
    }
    if (document.fonts?.status === "loading") pending.push(document.fonts.ready);
    for (const animation of document.getAnimations?.() ?? []) {
      const end = animation.effect?.getComputedTiming().endTime;
      if (animation.playState === "running" && animation.timeline === document.timeline && Number.isFinite(end))
        pending.push(animation.finished.catch(() => undefined));
    }
    if (pending.length === 0) return undefined;
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ${VISIBLE_TIMEOUT_MS});
      void Promise.all(pending).then(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  };
  // A second pass follows content that loaded at the bottom and moved it.
  for (let pass = 0; pass < 2; pass += 1) {
    const away = window.scrollX !== 0 || ${footer ? "window.scrollY < scrollMax() - 1" : "window.scrollY !== 0"};
    if (away) await window.scrollTo({ left: 0, top: ${footer ? "scrollMax()" : "0"}, behavior: "instant" });
    else if (pass > 0) break;
    await frame();
    await visible();
  }`,
    SIZE_FIELDS,
  );
}

function scrollBackScript(page: { readonly scrollX: number; readonly scrollY: number }): string {
  const [left, top] = [int(page.scrollX), int(page.scrollY)];
  return `(async () => {
  if (window.scrollX !== ${left} || window.scrollY !== ${top})
    await window.scrollTo({ left: ${left}, top: ${top}, behavior: "instant" });
  return ${PAINT_PROBE};
})()`;
}

const GuestPageSchema = Schema.Struct({
  readyState: Schema.String,
  status: Schema.Finite,
  overlay: Schema.Boolean,
  painted: Schema.Boolean,
  scrollX: Schema.Finite,
  scrollY: Schema.Finite,
  width: Schema.Finite,
  height: Schema.Finite,
});
type GuestPage = typeof GuestPageSchema.Type;
const decodeGuestPage = Schema.decodeUnknownOption(GuestPageSchema);

const SizePageSchema = Schema.Struct({
  ...GuestPageSchema.fields,
  devicePixelRatio: Schema.Finite,
  scrollMax: Schema.Finite,
  panel: Schema.NullOr(Schema.Struct({ top: Schema.Finite, max: Schema.Finite })),
});
type SizePage = typeof SizePageSchema.Type;
const decodeSizePage = Schema.decodeUnknownOption(SizePageSchema);

function normalizePage<P extends GuestPage>(page: P): P | null {
  const width = Math.round(page.width);
  const height = Math.round(page.height);
  if (width < 1 || height < 1 || width > MAX_VIEWPORT_SIZE || height > MAX_VIEWPORT_SIZE)
    return null;
  return {
    ...page,
    width,
    height,
    scrollX: Math.round(page.scrollX) || 0,
    scrollY: Math.round(page.scrollY) || 0,
  };
}

/** The page reports its own state, so treat it as untrusted. */
export function parseGuestPage(value: unknown): GuestPage | null {
  const page = Option.getOrNull(decodeGuestPage(value));
  return page && normalizePage(page);
}

function parseSizePage(value: unknown): SizePage | null {
  const page = Option.getOrNull(decodeSizePage(value));
  const normal = page && page.devicePixelRatio > 0 ? normalizePage(page) : null;
  if (!normal) return null;
  const { panel } = normal;
  return {
    ...normal,
    scrollMax: Math.max(0, Math.round(normal.scrollMax)),
    panel: panel && { top: Math.round(panel.top), max: Math.round(panel.max) },
  };
}

export function guestPageRefusal(page: GuestPage): CaptureRefusal | null {
  if (page.status >= 400) return "loadFailed";
  if (page.readyState !== "complete") return "loading";
  if (page.overlay) return "overlay";
  return page.painted ? null : "hidden";
}

/** Same document as `expected`, ignoring the fragment and loopback host aliases. */
export function isSameDesktopPage(actual: string | null, expected: string): boolean {
  const page = actual === null ? null : URL.parse(actual);
  const target = URL.parse(expected);
  if (!page || !target || !/^https?:$/u.test(page.protocol)) return false;
  return (
    page.protocol === target.protocol &&
    page.port === target.port &&
    (page.hostname === target.hostname ||
      (isLoopbackHost(page.hostname) && isLoopbackHost(target.hostname))) &&
    page.pathname === target.pathname &&
    page.search === target.search
  );
}

/** Whether a device-pixel capture has the shape of the page's CSS viewport. */
export function fitsViewport(image: FrameSize, viewport: FrameSize): boolean {
  return (
    image.width > 0 &&
    image.height > 0 &&
    Math.abs(image.width * viewport.height - image.height * viewport.width) <=
      ASPECT_TOLERANCE * image.height * viewport.width
  );
}

export function isUniformImage(pixels: Uint32Array): boolean {
  const first = pixels[0];
  for (let index = 1; index < pixels.length; index += 1) {
    if (pixels[index] !== first) return false;
  }
  return true;
}

const FRAME_ENCODINGS = [
  { type: "image/png", quality: undefined },
  { type: "image/jpeg", quality: 0.85 },
  { type: "image/jpeg", quality: 0.6 },
] as const;

export async function encodeWithinLimit<B extends { readonly size: number; readonly type: string }>(
  encode: (type: string, quality: number | undefined) => Promise<B | null>,
): Promise<B | null> {
  for (const { type, quality } of FRAME_ENCODINGS) {
    const blob = await encode(type, quality);
    if (
      blob?.type === type &&
      `data:${type};base64,`.length + Math.ceil(blob.size / 3) * 4 <=
        PREVIEW_VERSION_FRAME_MAX_LENGTH
    )
      return blob;
  }
  return null;
}

/** Resolves undefined when the promise rejects or takes longer than `ms`. */
function within<A>(promise: Promise<A>, ms: number): Promise<A | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(undefined);
      },
    );
  });
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface GuestSignals {
  /** Every navigation, including those that keep the document. */
  changes: number;
  /** Navigations that leave the document. */
  documents: number;
  gone: boolean;
  wake: (() => void) | null;
}

function loaded(guest: DesktopGuest): boolean {
  const { kind } = guest.navStatus();
  return (
    guest.webContentsId() !== null &&
    !guest.loading() &&
    (kind === "Success" || kind === "LoadFailed")
  );
}

function showsPage(guest: DesktopGuest, expectedUrl: string): boolean {
  const nav = guest.navStatus();
  return (
    nav.kind === "Success" &&
    isSameDesktopPage(nav.url, expectedUrl) &&
    isSameDesktopPage(guest.url(), expectedUrl)
  );
}

// Resolves once the guest has stopped loading and sent no signal for QUIET_MS.
function settle(guest: DesktopGuest, signals: GuestSignals, refuse: Refuse): Promise<void> {
  return new Promise((resolve, reject) => {
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const stop = (refusal: CaptureRefusal | null) => {
      clearTimeout(deadline);
      clearTimeout(quiet);
      signals.wake = null;
      if (refusal) reject(refuse(refusal));
      else resolve();
    };
    const check = () => {
      clearTimeout(quiet);
      if (signals.gone || !guest.connected()) stop("closed");
      else if (loaded(guest))
        quiet = setTimeout(() => (loaded(guest) ? stop(null) : check()), QUIET_MS);
    };
    deadline = setTimeout(() => stop("loading"), SETTLE_TIMEOUT_MS);
    signals.wake = check;
    check();
  });
}

async function readPage<P>(
  guest: DesktopGuest,
  script: string,
  parse: (value: unknown) => P | null,
  steady: () => void,
  refuse: Refuse,
  ms = PAGE_TIMEOUT_MS,
): Promise<P> {
  const page = parse(await within(guest.evaluate(script), ms));
  steady();
  if (!page) throw refuse("failed");
  return page;
}

async function captureImage(
  guest: DesktopGuest,
  steady: () => void,
  refuse: Refuse,
): Promise<string> {
  for (let attempt = 0; attempt < CAPTURE_ATTEMPTS; attempt += 1) {
    if (attempt > 0) await delay(CAPTURE_RETRY_DELAY_MS);
    const png = await within(guest.capture(), CAPTURE_ATTEMPT_TIMEOUT_MS);
    steady();
    if (png?.startsWith(PNG_DATA_URL_PREFIX)) return png;
  }
  throw refuse("failed");
}

const sameSize = (page: FrameSize, size: FrameSize) =>
  page.width === size.width && page.height === size.height;

const moved = (after: GuestPage, before: GuestPage) =>
  after.scrollX !== before.scrollX || after.scrollY !== before.scrollY || !sameSize(after, before);

interface Shot {
  readonly png: string;
  readonly viewport: FrameSize;
  readonly scrollX: number;
  readonly scrollY: number;
}

async function captureShown(
  guest: DesktopGuest,
  steady: () => void,
  refuse: Refuse,
): Promise<Shot> {
  // A native capture wakes a hidden guest's frames so the probe can finish; its pixels may be stale.
  const [before] = await Promise.all([
    readPage(guest, PAINTED_PAGE_SCRIPT, parseGuestPage, steady, refuse),
    within(guest.capture(), CAPTURE_ATTEMPT_TIMEOUT_MS),
  ]);
  const refusal = guestPageRefusal(before);
  if (refusal) throw refuse(refusal);
  const png = await captureImage(guest, steady, refuse);
  const after = await readPage(guest, PAGE_SCRIPT, parseGuestPage, steady, refuse);
  if (after.overlay) throw refuse("overlay");
  if (moved(after, before)) throw refuse("changed");
  const viewport = { width: before.width, height: before.height };
  return { png, viewport, scrollX: before.scrollX, scrollY: before.scrollY };
}

async function resizeTo(
  guest: DesktopGuest,
  size: FrameSize,
  found: SizePage,
  still: string | null,
  steady: () => void,
  refuse: Refuse,
): Promise<void> {
  const { devicePixelRatio } = found;
  let request = size;
  let from: FrameSize = found;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (!guest.override({ size: { ...request, devicePixelRatio }, still })) break;
    const page = await readPage(
      guest,
      resizeScript(size, from),
      parseSizePage,
      steady,
      refuse,
      SIZE_PAGE_TIMEOUT_MS,
    );
    if (sameSize(page, size)) return;
    const width = size.width - page.width;
    const height = size.height - page.height;
    if (Math.abs(width) > RESIZE_SLACK || Math.abs(height) > RESIZE_SLACK) break;
    request = {
      width: size.width + Math.sign(width) / 2,
      height: size.height + Math.sign(height) / 2,
    };
    from = page;
  }
  throw refuse("size");
}

/** Puts the page back as found: its own size, then its scroll, then takes the still away. */
async function restorePage(
  guest: DesktopGuest,
  found: SizePage,
  resized: boolean,
  still: string | null,
  samePage: () => boolean,
): Promise<void> {
  try {
    if (resized) {
      guest.override({ size: null, still });
      if (samePage()) await within(guest.evaluate(resizeScript(found, null)), SIZE_PAGE_TIMEOUT_MS);
    }
    if (samePage()) await within(guest.evaluate(scrollBackScript(found)), PAGE_TIMEOUT_MS);
  } finally {
    guest.override(null);
  }
}

async function captureSize(
  guest: DesktopGuest,
  target: PreviewVersionVariantTarget,
  steady: () => void,
  samePage: () => boolean,
  refuse: Refuse,
): Promise<Shot> {
  const size = PREVIEW_VERSION_SIZES[target.device];
  const [found, wake] = await Promise.all([
    readPage(guest, SIZE_PAGE_SCRIPT, parseSizePage, steady, refuse),
    within(guest.capture(), CAPTURE_ATTEMPT_TIMEOUT_MS),
  ]);
  const refusal = guestPageRefusal(found);
  if (refusal) throw refuse(refusal);
  const resize = !sameSize(found, size);
  const scroll =
    found.scrollX !== 0 ||
    (target.region === "top" ? found.scrollY !== 0 : found.scrollY < found.scrollMax - 1);
  const still = (resize || scroll) && wake?.startsWith(PNG_DATA_URL_PREFIX) ? wake : null;
  try {
    if (resize) await resizeTo(guest, size, found, still, steady, refuse);
    else if (scroll) guest.override({ size: null, still });
    const shown = await readPage(
      guest,
      regionScript(target.region),
      parseSizePage,
      steady,
      refuse,
      SIZE_PAGE_TIMEOUT_MS,
    );
    const shownRefusal = guestPageRefusal(shown);
    if (shownRefusal) throw refuse(shownRefusal);
    if (!sameSize(shown, size)) throw refuse("size");
    if (!showsPreviewRegion(shown, target.region)) throw refuse("region");
    const png = await captureImage(guest, steady, refuse);
    const after = await readPage(guest, PAGE_SCRIPT, parseGuestPage, steady, refuse);
    if (after.overlay) throw refuse("overlay");
    if (moved(after, shown)) throw refuse("changed");
    return { png, viewport: size, scrollX: shown.scrollX, scrollY: shown.scrollY };
  } finally {
    await restorePage(guest, found, resize, still, samePage);
  }
}

/**
 * Captures the guest once it has settled on `expectedUrl`, rejecting with PreviewVersionError
 * when the load failed, an error overlay shows, or the page changes before the pixels are read.
 * `render` turns the device-pixel PNG into the stored image at the page's CSS viewport size.
 * `variant` captures that preset size and region, putting the page back as found before `render`.
 */
export async function captureDesktopGuest(
  guest: DesktopGuest,
  expectedUrl: string,
  render: (png: string, viewport: FrameSize) => Promise<string>,
  variant?: PreviewVersionVariantTarget,
): Promise<PreviewVersionFrame> {
  const refuse: Refuse = (refusal) => captureRefusal(refusal, variant !== undefined);
  const signals: GuestSignals = { changes: 0, documents: 0, gone: false, wake: null };
  const unwatch = guest.watch((signal) => {
    if (signal !== "load") signals.changes += 1;
    if (signal === "navigation" || signal === "gone") signals.documents += 1;
    if (signal === "gone") signals.gone = true;
    signals.wake?.();
  });
  try {
    await settle(guest, signals, refuse);
    if (guest.navStatus().kind === "LoadFailed") throw refuse("loadFailed");
    if (!showsPage(guest, expectedUrl)) throw refuse("otherPage");
    const webContentsId = guest.webContentsId();
    const { changes, documents } = signals;
    // Scrolling for another size can move the fragment, as scroll spies do, in the same document.
    const samePage = () =>
      !signals.gone &&
      guest.connected() &&
      (variant ? signals.documents === documents : signals.changes === changes) &&
      guest.webContentsId() === webContentsId &&
      showsPage(guest, expectedUrl);
    const steady = () => {
      if (signals.gone || !guest.connected()) throw refuse("closed");
      if (!samePage()) throw refuse("changed");
    };
    const shot = variant
      ? await captureSize(guest, variant, steady, samePage, refuse)
      : await captureShown(guest, steady, refuse);
    const src = await render(shot.png, shot.viewport).catch((error: unknown) => {
      throw isPreviewVersionError(error) ? error : refuse("failed");
    });
    return { src, ...shot.viewport, scrollX: shot.scrollX, scrollY: shot.scrollY };
  } finally {
    unwatch();
  }
}
