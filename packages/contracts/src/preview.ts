import * as Schema from "effect/Schema";
import {
  IsoDateTime,
  NonNegativeInt,
  PortSchema,
  PositiveInt,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { BROWSER_PROFILE_MAX_COUNT, BrowserProfile, BrowserProfileId } from "./browserProfile.ts";

export const PREVIEW_URL_MAX_LENGTH = 2_048;
export const CONFIGURED_LOCAL_SERVER_URLS_MAX_ITEMS = 32;

const Url = TrimmedNonEmptyString.check(Schema.isMaxLength(PREVIEW_URL_MAX_LENGTH));

export const ConfiguredLocalServerUrls = Schema.Array(Url).check(
  Schema.isMaxLength(CONFIGURED_LOCAL_SERVER_URLS_MAX_ITEMS),
);
export const PREVIEW_TITLE_MAX_LENGTH = 512;
export const truncatePreviewTitle = (title: string) => {
  const cut = title.slice(0, PREVIEW_TITLE_MAX_LENGTH).replace(/[\uD800-\uDBFF]$/u, "");
  // Regional indicators pair from the start of a run, so an odd run before the cut splits a flag.
  const indicators = /\p{RI}+$/u.exec(cut)?.[0].length ?? 0;
  return indicators % 4 === 2 && /^\p{RI}/u.test(title.slice(cut.length)) ? cut.slice(0, -2) : cut;
};

const Title = Schema.String.check(Schema.isMaxLength(PREVIEW_TITLE_MAX_LENGTH));

export const HtmlPreviewColor = Schema.String.check(
  Schema.isMaxLength(96),
  Schema.isPattern(
    /^(?:#[\da-f]{3,8}|[a-z]+|(?:rgba?|hsla?|oklch|oklab|lch|lab|hwb|color)\([a-z\d.,%+ /-]+\))$/i,
  ),
);
export const HtmlPreviewTheme = Schema.Struct({
  appearance: Schema.Literals(["dark", "light"]),
  colors: Schema.Record(
    Schema.String.check(Schema.isPattern(/^--[a-z0-9-]{1,40}$/)),
    HtmlPreviewColor,
  ).check(Schema.makeFilter((colors) => Object.keys(colors).length <= 48)),
});
export type HtmlPreviewTheme = typeof HtmlPreviewTheme.Type;

export const PreviewTabId = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
export type PreviewTabId = typeof PreviewTabId.Type;

export const PREVIEW_VIEWPORT_MIN_DIMENSION = 240;
export const PREVIEW_VIEWPORT_MAX_DIMENSION = 3840;
export const PREVIEW_VIEWPORT_MAX_AREA = 3840 * 2160;

const PreviewViewportDimension = Schema.Int.check(
  Schema.isBetween({
    minimum: PREVIEW_VIEWPORT_MIN_DIMENSION,
    maximum: PREVIEW_VIEWPORT_MAX_DIMENSION,
  }),
);

const viewportAreaFilter = Schema.makeFilter(
  ({ width, height }: { readonly width: number; readonly height: number }) =>
    width * height <= PREVIEW_VIEWPORT_MAX_AREA ||
    `Viewport area must not exceed ${PREVIEW_VIEWPORT_MAX_AREA} pixels.`,
);

export const PreviewViewportSize = Schema.Struct({
  width: PreviewViewportDimension,
  height: PreviewViewportDimension,
}).check(viewportAreaFilter);
export type PreviewViewportSize = typeof PreviewViewportSize.Type;

/** Fill mode can measure below selectable minimum sizes; validate measurements separately. */
export const PreviewRenderedViewportSize = Schema.Struct({
  width: Schema.Int.check(Schema.isGreaterThan(0)),
  height: Schema.Int.check(Schema.isGreaterThan(0)),
});
export type PreviewRenderedViewportSize = typeof PreviewRenderedViewportSize.Type;

export const PREVIEW_VIEWPORT_PRESET_IDS = [
  "iphone-se",
  "iphone-xr",
  "iphone-12-pro",
  "iphone-14-pro-max",
  "pixel-7",
  "samsung-galaxy-s8-plus",
  "samsung-galaxy-s20-ultra",
  "ipad-mini",
  "ipad-air",
  "ipad-pro",
  "surface-pro-7",
  "surface-duo",
  "galaxy-z-fold-5",
  "asus-zenbook-fold",
  "samsung-galaxy-a51-71",
  "nest-hub",
  "nest-hub-max",
] as const;

export const PreviewViewportPresetId = Schema.Literals(PREVIEW_VIEWPORT_PRESET_IDS);
export type PreviewViewportPresetId = typeof PreviewViewportPresetId.Type;

const LEGACY_PREVIEW_VIEWPORT_PRESET_IDS = [
  "desktop-1920x1080",
  "desktop-1440x900",
  "laptop-1366x768",
  "laptop-1280x800",
  "ipad-pro-11",
  "iphone-15-pro",
  "pixel-8",
  "galaxy-s24",
] as const;

const StoredPreviewViewportPresetId = Schema.Literals([
  ...PREVIEW_VIEWPORT_PRESET_IDS,
  ...LEGACY_PREVIEW_VIEWPORT_PRESET_IDS,
]);

export const PreviewViewportSetting = Schema.Union([
  Schema.TaggedStruct("fill", {}),
  Schema.TaggedStruct("freeform", {
    ...PreviewViewportSize.fields,
  }).check(viewportAreaFilter),
  Schema.TaggedStruct("preset", {
    ...PreviewViewportSize.fields,
    presetId: StoredPreviewViewportPresetId,
  }).check(viewportAreaFilter),
]);
export type PreviewViewportSetting = typeof PreviewViewportSetting.Type;

export const FILL_PREVIEW_VIEWPORT = {
  _tag: "fill",
} as const satisfies PreviewViewportSetting;

/** Shared steps keep settings aligned with desktop Chromium zoom controls. */
export const PREVIEW_ZOOM_LEVELS = [
  0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0, 4.0, 5.0,
] as const;

export const PreviewZoomFactor = Schema.Literals(PREVIEW_ZOOM_LEVELS);
export type PreviewZoomFactor = typeof PreviewZoomFactor.Type;

export const DEFAULT_PREVIEW_ZOOM_FACTOR: PreviewZoomFactor = 1.0;

export const PreviewAppearancePreference = Schema.Literals(["system", "light", "dark"]);
export type PreviewAppearancePreference = typeof PreviewAppearancePreference.Type;

export const DEFAULT_PREVIEW_APPEARANCE: PreviewAppearancePreference = "system";

const PreviewFileDownload = Schema.Struct({ id: Schema.String, fileName: Schema.String });

export const PreviewNavStatus = Schema.Union([
  Schema.TaggedStruct("Idle", {}),
  Schema.TaggedStruct("Loading", {
    url: Url,
    title: Title,
  }),
  Schema.TaggedStruct("Success", {
    url: Url,
    title: Title,
  }),
  Schema.TaggedStruct("LoadFailed", {
    url: Url,
    title: Title,
    code: Schema.Int,
    description: Schema.String,
    download: Schema.optional(PreviewFileDownload),
  }),
]);
export type PreviewNavStatus = typeof PreviewNavStatus.Type;

export const PreviewRuntime = Schema.Literals(["desktop", "server"]);
export type PreviewRuntime = typeof PreviewRuntime.Type;

/** Sent as a `hostSetup` message, then as the JSON reason for close code 4503 (shortened to fit 123 bytes). */
export const PreviewStreamHostSetup = Schema.Struct({
  need: Schema.Literals(["sandbox", "libraries"]),
  command: Schema.String,
});
export type PreviewStreamHostSetup = typeof PreviewStreamHostSetup.Type;
export const PREVIEW_STREAM_HOST_SETUP_CLOSE_CODE = 4503;
/** The server's browser cannot start (not installed, still installing, unsupported). Preceded by an `unavailable` message with its reason. */
export const PREVIEW_STREAM_UNAVAILABLE_CLOSE_CODE = 4500;

export const PreviewSessionSnapshot = Schema.Struct({
  threadId: TrimmedNonEmptyString,
  tabId: PreviewTabId,
  navStatus: PreviewNavStatus,
  canGoBack: Schema.Boolean,
  canGoForward: Schema.Boolean,
  viewport: Schema.optional(PreviewViewportSetting),
  colorScheme: Schema.optional(PreviewAppearancePreference),
  zoomFactor: Schema.optional(PreviewZoomFactor),
  /** Fixed at open; Electron cannot change a webview partition after attach without losing page state. */
  profileId: Schema.optional(BrowserProfileId),
  runtime: Schema.optional(PreviewRuntime),
  /** The server runs this tab in headless Chromium, so the desktop streams it like other clients. */
  headless: Schema.optional(Schema.Boolean),
  automationOwner: Schema.optional(Schema.String),
  reveal: Schema.optional(Schema.Boolean),
  revealRequest: Schema.optional(Schema.Struct({ id: Schema.String, force: Schema.Boolean })),
  /** The tab whose page opened this one as a popup; clients return to it when the popup closes. */
  openerTabId: Schema.optional(PreviewTabId),
  updatedAt: Schema.String,
});
export type PreviewSessionSnapshot = typeof PreviewSessionSnapshot.Type;

export const PreviewOpenInput = Schema.Struct({
  threadId: ThreadId,
  url: Schema.optional(Url),
  viewport: Schema.optional(PreviewViewportSetting),
  profileId: Schema.optional(BrowserProfileId),
  runtime: Schema.optional(PreviewRuntime),
  colorScheme: Schema.optional(PreviewAppearancePreference),
  zoomFactor: Schema.optional(PreviewZoomFactor),
  reveal: Schema.optional(Schema.Boolean),
});
export type PreviewOpenInput = typeof PreviewOpenInput.Type;

export const PreviewReportStatusInput = Schema.Struct({
  threadId: ThreadId,
  tabId: PreviewTabId,
  navStatus: PreviewNavStatus,
  canGoBack: Schema.Boolean,
  canGoForward: Schema.Boolean,
});
export type PreviewReportStatusInput = typeof PreviewReportStatusInput.Type;

export const PreviewResizeInput = Schema.Struct({
  threadId: ThreadId,
  tabId: PreviewTabId,
  viewport: PreviewViewportSetting,
});
export type PreviewResizeInput = typeof PreviewResizeInput.Type;

/** Requires no tab control, unlike page input. */
export const PreviewAdjustInput = Schema.Struct({
  threadId: ThreadId,
  tabId: PreviewTabId,
  colorScheme: Schema.optional(PreviewAppearancePreference),
  zoomFactor: Schema.optional(PreviewZoomFactor),
  hardReload: Schema.optional(Schema.Boolean),
  hardReloadIfUncontrolled: Schema.optional(Schema.Boolean),
  clear: Schema.optional(Schema.Literals(["cookies", "cache"])),
});
export type PreviewAdjustInput = typeof PreviewAdjustInput.Type;

export const PreviewCloseInput = Schema.Struct({
  threadId: ThreadId,
  tabId: Schema.optional(PreviewTabId),
});
export type PreviewCloseInput = typeof PreviewCloseInput.Type;

export const BROWSER_RECORDING_FRAME_RATES = [30, 60] as const;
export const BrowserRecordingFrameRate = Schema.Literals(BROWSER_RECORDING_FRAME_RATES);
export type BrowserRecordingFrameRate = typeof BrowserRecordingFrameRate.Type;
export const DEFAULT_BROWSER_RECORDING_FRAME_RATE: BrowserRecordingFrameRate = 30;

export const PreviewReportProfilesInput = Schema.Struct({
  profiles: Schema.Array(BrowserProfile).check(Schema.isMaxLength(BROWSER_PROFILE_MAX_COUNT)),
  defaultProfileId: BrowserProfileId,
  /** Optional so older clients keep reporting; omitting it keeps the last reported rate. */
  recordingFrameRate: Schema.optional(BrowserRecordingFrameRate),
});
export type PreviewReportProfilesInput = typeof PreviewReportProfilesInput.Type;

export const PreviewClearProfileInput = Schema.Struct({
  profileId: BrowserProfileId,
});
export type PreviewClearProfileInput = typeof PreviewClearProfileInput.Type;

export const PreviewListInput = Schema.Struct({
  threadId: ThreadId,
});
export type PreviewListInput = typeof PreviewListInput.Type;

export const PreviewListResult = Schema.Struct({
  sessions: Schema.Array(PreviewSessionSnapshot),
  /** Identifies the current server process so revision resets are safe. */
  serverEpoch: TrimmedNonEmptyString,
  revision: NonNegativeInt,
});
export type PreviewListResult = typeof PreviewListResult.Type;

const PreviewEventBaseSchema = Schema.Struct({
  threadId: TrimmedNonEmptyString,
  tabId: PreviewTabId,
  createdAt: Schema.String,
  serverEpoch: TrimmedNonEmptyString,
  /** Monotonic server state revision shared with PreviewListResult. */
  revision: PositiveInt,
});

const PreviewOpenedEvent = Schema.Struct({
  ...PreviewEventBaseSchema.fields,
  type: Schema.Literal("opened"),
  snapshot: PreviewSessionSnapshot,
});

const PreviewNavigatedEvent = Schema.Struct({
  ...PreviewEventBaseSchema.fields,
  type: Schema.Literal("navigated"),
  snapshot: PreviewSessionSnapshot,
});

const PreviewResizedEvent = Schema.Struct({
  ...PreviewEventBaseSchema.fields,
  type: Schema.Literal("resized"),
  snapshot: PreviewSessionSnapshot,
  request: Schema.optional(
    Schema.Struct({
      hardReload: Schema.optional(Schema.Boolean),
      hardReloadIfUncontrolled: Schema.optional(Schema.Boolean),
      clear: Schema.optional(Schema.Literals(["cookies", "cache"])),
    }),
  ),
});

const PreviewFailedEvent = Schema.Struct({
  ...PreviewEventBaseSchema.fields,
  type: Schema.Literal("failed"),
  url: Url,
  title: Title,
  code: Schema.Int,
  description: Schema.String,
  download: Schema.optional(PreviewFileDownload),
  // Optional so clients still accept failures from servers that predate them.
  canGoBack: Schema.optional(Schema.Boolean),
  canGoForward: Schema.optional(Schema.Boolean),
});

const PreviewClosedEvent = Schema.Struct({
  ...PreviewEventBaseSchema.fields,
  type: Schema.Literal("closed"),
});

export const PreviewEvent = Schema.Union([
  PreviewOpenedEvent,
  PreviewNavigatedEvent,
  PreviewResizedEvent,
  PreviewFailedEvent,
  PreviewClosedEvent,
]);
export type PreviewEvent = typeof PreviewEvent.Type;

const LocalServerPort = Schema.Int.check(Schema.isGreaterThan(0)).check(Schema.isLessThan(65536));

export const DiscoveredLocalServer = Schema.Struct({
  host: TrimmedNonEmptyString,
  port: LocalServerPort,
  url: Url,
  processName: Schema.NullOr(TrimmedNonEmptyString),
  pid: Schema.NullOr(Schema.Int.check(Schema.isGreaterThan(0))),
  terminal: Schema.NullOr(
    Schema.Struct({
      threadId: ThreadId,
      terminalId: TrimmedNonEmptyString,
    }),
  ),
  /** Started by the thread's agent. Older servers omit it. */
  agent: Schema.optionalKey(Schema.NullOr(Schema.Struct({ threadId: ThreadId }))),
});
export type DiscoveredLocalServer = typeof DiscoveredLocalServer.Type;

export const PreviewStopLocalServerInput = Schema.Struct({
  pid: PositiveInt,
  port: LocalServerPort,
});
export type PreviewStopLocalServerInput = typeof PreviewStopLocalServerInput.Type;

export class PreviewStopLocalServerError extends Schema.TaggedError<PreviewStopLocalServerError>()(
  "PreviewStopLocalServerError",
  {
    reason: Schema.Literals(["not-found", "shared-group", "unsupported", "signal-failed"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message() {
    switch (this.reason) {
      case "not-found":
        return "This server is no longer running.";
      case "shared-group":
        return "This server shares a process group with codeQomposer, an agent, or a terminal shell, so it can't be stopped on its own.";
      case "unsupported":
        return "Stopping servers is not supported on this environment's platform.";
      case "signal-failed":
        return "The server's processes could not be signaled.";
    }
  }
}

export const DiscoveredLocalServerList = Schema.Struct({
  servers: Schema.Array(DiscoveredLocalServer),
  scannedAt: Schema.String,
  configuredUrlProbing: Schema.optional(Schema.Literal(true)),
});
export type DiscoveredLocalServerList = typeof DiscoveredLocalServerList.Type;

export class PreviewSessionLookupError extends Schema.TaggedError<PreviewSessionLookupError>()(
  "PreviewSessionLookupError",
  {
    threadId: Schema.String,
    tabId: Schema.String,
  },
) {
  override get message() {
    return `Unknown preview session: thread=${this.threadId}, tab=${this.tabId}`;
  }
}

export class PreviewInvalidUrlError extends Schema.TaggedError<PreviewInvalidUrlError>()(
  "PreviewInvalidUrlError",
  {
    inputLength: Schema.Number,
    reason: Schema.Literals(["empty", "parse", "unsupported-protocol", "unexpected"]),
    protocol: Schema.optional(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message() {
    const protocol = this.protocol === undefined ? "" : `: ${this.protocol}`;
    return `Invalid preview URL (${this.reason}${protocol}; input length ${this.inputLength}). Use an http(s) URL or a schemeless host such as localhost:5173. With preview_open, omit url when creating a new tab to open a blank tab.`;
  }
}

export class PreviewControlRequiredError extends Schema.TaggedError<PreviewControlRequiredError>()(
  "PreviewControlRequiredError",
  { tabId: Schema.String },
) {
  override get message() {
    return "Take control of the server browser and use its viewer controls.";
  }
}

export class PreviewClearProfileError extends Schema.TaggedError<PreviewClearProfileError>()(
  "PreviewClearProfileError",
  { profileId: Schema.String, cause: Schema.Defect() },
) {
  override get message() {
    return "The environment could not delete this browser profile's data.";
  }
}

export const PreviewError = Schema.Union([
  PreviewSessionLookupError,
  PreviewInvalidUrlError,
  PreviewControlRequiredError,
]);
export type PreviewError = typeof PreviewError.Type;

/** Counts data URL characters, so a frame stays small enough to send and store. */
export const PREVIEW_VERSION_FRAME_MAX_LENGTH = 6 * 1024 * 1024;

const PreviewVersionImageSrc = Schema.String.check(
  Schema.isMaxLength(PREVIEW_VERSION_FRAME_MAX_LENGTH),
  Schema.isPattern(/^data:image\/(?:png|jpeg);base64,/),
);

const PreviewVersionId = Schema.String.check(Schema.isUUID());

const isDotSegment = (segment: string) => segment === "." || segment === "..";

/** A project-relative site directory with forward slashes; "" is the project itself. */
const PreviewVersionRoot = Schema.String.check(
  Schema.isMaxLength(1_024),
  Schema.makeFilter(
    (root: string) =>
      root === "" ||
      (!/[\p{Cc}\\]|^[A-Za-z]:/u.test(root) &&
        root.split("/").every((segment) => segment !== "" && !isDotSegment(segment))) ||
      "Use a project-relative directory with forward slashes, or an empty string.",
  ),
);

/** A URL pathname as `new URL(...).pathname` gives it: no origin, query or fragment. */
const PreviewVersionRoute = Schema.String.check(
  Schema.isMaxLength(PREVIEW_URL_MAX_LENGTH),
  Schema.makeFilter(
    (route: string) =>
      (route.startsWith("/") &&
        !route.startsWith("//") &&
        !/[\p{Cc}\s?#\\]/u.test(route) &&
        !route.split("/").some(isDotSegment)) ||
      "Use a URL path such as /index.html, without origin, query or fragment.",
  ),
);

export const PreviewVersionFrame = Schema.Struct({
  src: PreviewVersionImageSrc,
  ...PreviewRenderedViewportSize.fields,
  scrollX: Schema.NullOr(Schema.Finite),
  scrollY: Schema.NullOr(Schema.Finite),
});
export type PreviewVersionFrame = typeof PreviewVersionFrame.Type;

const PreviewVersionDevice = Schema.Literals(["desktop", "tablet", "phone"]);
const PreviewVersionRegion = Schema.Literals(["top", "footer"]);

/** The CSS viewport each device's extra captures are taken at. */
export const PREVIEW_VERSION_SIZES = {
  desktop: { width: 1280, height: 800 },
  tablet: { width: 820, height: 1180 },
  phone: { width: 390, height: 844 },
} as const satisfies Record<typeof PreviewVersionDevice.Type, PreviewViewportSize>;

/** A device's preset viewport scrolled to the page's top (scrollY 0) or its bottom. */
export const PreviewVersionVariantTarget = Schema.Struct({
  device: PreviewVersionDevice,
  region: PreviewVersionRegion,
});
export type PreviewVersionVariantTarget = typeof PreviewVersionVariantTarget.Type;

/** An extra frame of a version's page from the same reply; its id reads the image. */
export const PreviewVersionVariant = Schema.Struct({
  ...PreviewVersionVariantTarget.fields,
  id: PreviewVersionId,
  ...PreviewRenderedViewportSize.fields,
  scrollX: Schema.NullOr(Schema.Finite),
  scrollY: Schema.NullOr(Schema.Finite),
});
export type PreviewVersionVariant = typeof PreviewVersionVariant.Type;

const PreviewVersionTargetFields = {
  threadId: ThreadId,
  runId: RunId,
  tabId: PreviewTabId,
  runtime: PreviewRuntime,
  profileId: Schema.NullOr(BrowserProfileId),
  root: PreviewVersionRoot,
  route: PreviewVersionRoute,
  /** Null for a workspace file; the dev server's port otherwise. */
  port: Schema.NullOr(PortSchema),
};

export const PreviewVersionSaveInput = Schema.Struct({
  ...PreviewVersionTargetFields,
  /** Desktop tabs render in the client, so it sends the frame; server tabs must send null. */
  desktopFrame: Schema.NullOr(PreviewVersionFrame),
  /** Adds the frame to this run's saved version as an extra capture instead of saving a version. */
  variant: Schema.optionalKey(
    Schema.Struct({ ...PreviewVersionVariantTarget.fields, versionId: PreviewVersionId }),
  ),
});
export type PreviewVersionSaveInput = typeof PreviewVersionSaveInput.Type;

export const PreviewVersion = Schema.Struct({
  ...PreviewVersionTargetFields,
  id: PreviewVersionId,
  /** Opaque and server-generated; a changed dev port keeps the same site. */
  siteKey: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  version: PositiveInt,
  branch: Schema.NullOr(TrimmedNonEmptyString),
  checkpoint: Schema.NullOr(TrimmedNonEmptyString),
  ...PreviewRenderedViewportSize.fields,
  scrollX: Schema.NullOr(Schema.Finite),
  scrollY: Schema.NullOr(Schema.Finite),
  createdAt: IsoDateTime,
  /** Someone's comparison reference; the server never removes it to make room. */
  kept: Schema.optionalKey(Schema.Boolean),
  /** Absent for a page of the running site. */
  source: Schema.optionalKey(
    Schema.Struct({
      kind: Schema.Literal("design"),
      snapshotId: PreviewVersionId,
      number: PositiveInt,
    }),
  ),
  /** At most one per device and region; versions saved before extra captures have none. */
  captures: Schema.optionalKey(
    Schema.Array(PreviewVersionVariant).check(
      Schema.isMaxLength(
        PreviewVersionDevice.literals.length * PreviewVersionRegion.literals.length,
      ),
    ),
  ),
});
export type PreviewVersion = typeof PreviewVersion.Type;

export const PreviewVersionListInput = Schema.Struct({
  threadId: ThreadId,
  /** Lists saved designs too. Without it they are left out: older clients read every version as a site. */
  includeDesign: Schema.optionalKey(Schema.Boolean),
});
export type PreviewVersionListInput = typeof PreviewVersionListInput.Type;

export const PreviewVersionListResult = Schema.Struct({
  /** Newest first, without image data. */
  versions: Schema.Array(PreviewVersion),
});
export type PreviewVersionListResult = typeof PreviewVersionListResult.Type;

export const PreviewVersionReadInput = Schema.Struct({
  threadId: ThreadId,
  id: PreviewVersionId,
});
export type PreviewVersionReadInput = typeof PreviewVersionReadInput.Type;

export const PreviewVersionReadResult = Schema.Struct({
  src: PreviewVersionImageSrc,
});
export type PreviewVersionReadResult = typeof PreviewVersionReadResult.Type;

export const PreviewVersionKeepInput = Schema.Struct({
  threadId: ThreadId,
  id: PreviewVersionId,
  kept: Schema.Boolean,
});
export type PreviewVersionKeepInput = typeof PreviewVersionKeepInput.Type;

/** The versions an open comparison shows, across every conversation in it. */
export const PreviewVersionHoldInput = Schema.Struct({
  ids: Schema.Array(PreviewVersionId).check(Schema.isMaxLength(32)),
});
export type PreviewVersionHoldInput = typeof PreviewVersionHoldInput.Type;

export const PreviewVersionUsage = Schema.Struct({
  bytes: NonNegativeInt,
  maxBytes: NonNegativeInt,
  maxPerThread: PositiveInt,
});
export type PreviewVersionUsage = typeof PreviewVersionUsage.Type;

export class PreviewVersionError extends Schema.TaggedError<PreviewVersionError>()(
  "PreviewVersionError",
  {
    reason: Schema.Literals([
      "not-found",
      "not-allowed",
      "invalid",
      "not-ready",
      "conflict",
      "failed",
    ]),
    /** One user-facing sentence, shown verbatim. */
    detail: Schema.String,
  },
) {
  override get message() {
    return this.detail;
  }
}

/** Generic kinds a feedback hint names; never the element's own text. */
export const PREVIEW_FEEDBACK_HINT_KINDS = [
  "heading",
  "button",
  "link",
  "label",
  "field",
  "image",
] as const;
export const PREVIEW_FEEDBACK_HINT_TAGS = [
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "a",
  "button",
  "summary",
  "label",
  "input",
  "textarea",
  "select",
  "img",
  "svg",
  "picture",
  "canvas",
  "video",
  "div",
  "span",
  "p",
  "li",
] as const;
export const PREVIEW_FEEDBACK_HINT_STYLE_KEYS = [
  "color",
  "background-color",
  "font-family",
  "font-size",
  "font-weight",
  "line-height",
  "text-align",
  "border-radius",
] as const;
export const PREVIEW_FEEDBACK_HINT_MAX_ELEMENTS = 200;
export const PREVIEW_FEEDBACK_HINT_MAX_FIELDS = 100;

const PreviewFeedbackFraction = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }));
const PreviewFeedbackStyleValue = Schema.String.check(Schema.isMaxLength(128));

/** Fractions of the visible viewport, so they line up with a frozen frame of it at any size. */
export const PreviewFeedbackRect = Schema.Struct({
  x: PreviewFeedbackFraction,
  y: PreviewFeedbackFraction,
  width: PreviewFeedbackFraction,
  height: PreviewFeedbackFraction,
});
export type PreviewFeedbackRect = typeof PreviewFeedbackRect.Type;

export const PreviewFeedbackElement = Schema.Struct({
  kind: Schema.Literals(PREVIEW_FEEDBACK_HINT_KINDS),
  tag: Schema.Literals(PREVIEW_FEEDBACK_HINT_TAGS),
  rect: PreviewFeedbackRect,
  styles: Schema.Struct({
    color: Schema.optionalKey(PreviewFeedbackStyleValue),
    "background-color": Schema.optionalKey(PreviewFeedbackStyleValue),
    "font-family": Schema.optionalKey(PreviewFeedbackStyleValue),
    "font-size": Schema.optionalKey(PreviewFeedbackStyleValue),
    "font-weight": Schema.optionalKey(PreviewFeedbackStyleValue),
    "line-height": Schema.optionalKey(PreviewFeedbackStyleValue),
    "text-align": Schema.optionalKey(PreviewFeedbackStyleValue),
    "border-radius": Schema.optionalKey(PreviewFeedbackStyleValue),
  }),
});
export type PreviewFeedbackElement = typeof PreviewFeedbackElement.Type;

export const PreviewFeedbackHintsInput = Schema.Struct({
  threadId: ThreadId,
  tabId: PreviewTabId,
  /** The page the client froze, as its status reported it; another page answers no hints. */
  url: Url,
});
export type PreviewFeedbackHintsInput = typeof PreviewFeedbackHintsInput.Type;

/** Read-only layout hints of a live page: geometry and benign styling, no text or values. */
export const PreviewFeedbackHints = Schema.Struct({
  elements: Schema.Array(PreviewFeedbackElement).check(
    Schema.isMaxLength(PREVIEW_FEEDBACK_HINT_MAX_ELEMENTS),
  ),
  /** Form fields and editable regions in view, to mask in shared frames. */
  fields: Schema.Array(PreviewFeedbackRect).check(
    Schema.isMaxLength(PREVIEW_FEEDBACK_HINT_MAX_FIELDS),
  ),
});
export type PreviewFeedbackHints = typeof PreviewFeedbackHints.Type;
