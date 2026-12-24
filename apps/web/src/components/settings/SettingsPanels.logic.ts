import type {
  BackgroundActivityProfile,
  BackgroundActivitySettings,
  ClientSettings,
  ProviderInstanceConfig,
  PreviewViewportSetting,
  ProviderInstanceId,
  SidebarProjectGroupingMode,
  UnifiedSettings,
} from "@t3tools/contracts";
import {
  DEFAULT_UNIFIED_SETTINGS,
  MAX_SIDEBAR_AUTO_SETTLE_AFTER_DAYS,
  MIN_SIDEBAR_AUTO_SETTLE_AFTER_DAYS,
  ServerSettings,
} from "@t3tools/contracts/settings";
import {
  getBackgroundActivityBaseProfile,
  normalizeBackgroundActivitySettings,
  normalizeServerBackgroundActivitySettings,
  resolveServerBackgroundActivitySettings,
} from "@t3tools/shared/backgroundActivitySettings";
import * as Duration from "effect/Duration";
import * as Equal from "effect/Equal";

import {
  isDefaultThreadDetailsOrder,
  isDefaultThreadDetailsVisibility,
  resolveThreadDetailsOrder,
  resolveThreadDetailsVisibility,
} from "../chat/threadDetailsItems";
import { isDefaultSidebarRowLayout, resolveSidebarRowLayout } from "../sidebar/sidebarRowLayout";
import { SETTINGS_SEARCH_ITEMS, type SettingsSearchItemId } from "./settingsSearch";

export function isProjectGroupingEnabled(mode: SidebarProjectGroupingMode): boolean {
  return mode !== "separate";
}

export function projectGroupingModeFromToggle(
  enabled: boolean,
  lastEnabledMode: SidebarProjectGroupingMode = "repository",
): SidebarProjectGroupingMode {
  if (!enabled) return "separate";
  return lastEnabledMode === "repository_path" ? "repository_path" : "repository";
}

const LAST_ENABLED_PROJECT_GROUPING_MODE_KEY = "t3code:last-enabled-project-grouping-mode";

export function readLastEnabledProjectGroupingMode(): SidebarProjectGroupingMode {
  try {
    return localStorage.getItem(LAST_ENABLED_PROJECT_GROUPING_MODE_KEY) === "repository_path"
      ? "repository_path"
      : "repository";
  } catch {
    return "repository";
  }
}

export function rememberEnabledProjectGroupingMode(mode: SidebarProjectGroupingMode): void {
  if (mode === "separate") return;
  try {
    localStorage.setItem(LAST_ENABLED_PROJECT_GROUPING_MODE_KEY, mode);
  } catch {}
}

function isSamePreviewViewport(
  left: PreviewViewportSetting,
  right: PreviewViewportSetting,
): boolean {
  if (left._tag !== right._tag) return false;
  if (left._tag === "fill" || right._tag === "fill") return true;
  if (left.width !== right.width || left.height !== right.height) return false;
  return left._tag === "preset" && right._tag === "preset"
    ? left.presetId === right.presetId
    : true;
}

type SettingRow = readonly [SettingsSearchItemId, ...(keyof UnifiedSettings)[]];

/** Each row a restore covers, with the settings it shows. It has changed when any of them has. */
const SETTING_ROWS: ReadonlyArray<SettingRow> = [
  ["setting-appearance-contrast", "appearanceContrast"],
  ["setting-glass-opacity", "glassOpacity"],
  ["diff-color-scheme", "diffColorScheme"],
  ["project-illustrations", "autoProjectIllustrations"],
  ["project-illustration-model", "projectIllustrationModel"],
  ["usage-limits-show-used", "usageLimitsShowUsed"],
  ["chat-width", "chatWidth"],
  ["html-preview-width", "htmlPreviewWidth"],
  ["interface-density", "interfaceDensity"],
  ["effort-display", "effortDisplay"],
  ["math-rendering", "mathRenderingEnabled"],
  ["thread-details-items", "threadDetailsItems", "threadDetailsOrder"],
  ["sidebar-row-layout", "sidebarRowLayout"],
  ["panel-animations", "panelAnimationDurationMs"],
  ["environment-identification", "environmentIdentificationMode"],
  ["time-format", "timestampFormat"],
  ["thread-notifications", "notificationMode"],
  ["notifications-only-when-needed", "notificationsOnlyWhenNeeded"],
  ["in-app-notifications", "inAppNotificationsEnabled"],
  ["host-request-notifications", "hostRequestNotificationsEnabled"],
  ["project-grouping", "sidebarProjectGroupingMode"],
  ["project-order", "sidebarProjectSortOrder"],
  ["working-shelf", "sidebarWorkingShelfEnabled"],
  ["auto-settle-inactive-threads", "sidebarAutoSettleAfterDays"],
  ["keep-threads-with-pull-requests", "sidebarAutoSettleKeepPullRequests"],
  ["auto-settle-merged-threads", "sidebarAutoSettleOnMerge"],
  ["auto-resume-limited-threads", "autoResumeLimitedThreads"],
  ["auto-resume-quota-guard", "autoResumeQuotaPercent"],
  ["snooze-limited-threads", "snoozeLimitedThreads"],
  ["snooze-options", "snoozePresets"],
  ["word-wrap", "wordWrap"],
  ["composer-context", "persistComposerContextStrip"],
  ["shared-panel-width", "sharedPanelWidth"],
  ["default-diff-file-state", "diffFilesCollapsed"],
  ["hide-whitespace-changes", "diffIgnoreWhitespace"],
  ["diff-layout", "diffLayout"],
  ["proactive-panels", "proactivePanelsEnabled"],
  ["skills-in-slash-menu", "showSkillsInSlashMenu"],
  ["composer-rich-text", "composerRichTextEnabled"],
  ["send-shortcut", "sendShortcut"],
  ["follow-up-behavior", "followUpBehavior"],
  ["side-thread-open-target", "sideThreadOpenTarget"],
  ["open-threads-at-last-user-message", "openThreadsAtLastUserMessage"],
  ["tool-call-visibility", "toolCallVisibility"],
  ["screen-reader-announcements", "screenReaderAnnouncements"],
  ["screen-reader-window-title", "screenReaderWindowTitle"],
  ["response-streaming", "responseStreamingMode"],
  ["provider-update-checks", "enableProviderUpdateChecks"],
  ["provider-auto-update", "autoUpdateProviders"],
  ["continue-threads-after-server-update", "continueThreadsAfterServerUpdate"],
  ["keep-awake-while-agents-work", "keepAwakeWhileAgentsWork"],
  ["new-threads", "defaultThreadEnvMode"],
  ["start-from-origin", "newWorktreesStartFromOrigin"],
  ["add-project-starts-in", "addProjectBaseDirectory"],
  ["ghq-clone-layout", "ghqCloneLayout"],
  ["unpin-confirmation", "confirmThreadUnpin"],
  ["archive-confirmation", "confirmThreadArchive"],
  ["terminal-close-confirmation", "confirmTerminalClose"],
  ["delete-confirmation", "confirmThreadDelete"],
  ["quit-confirmation", "confirmQuit"],
  ["text-generation-model", "textGenerationModelSelection"],
  ["prompt-suggestions", "promptSuggestionsEnabled"],
  ["thread-title-instructions", "threadTitleInstructions"],
  ["agent-browser-access", "enableAgentBrowserAccess"],
  // Legacy intervals still count when the structured setting is at its default.
  [
    "background-activity",
    "backgroundActivity",
    "backgroundActivityProfile",
    "automaticGitFetchInterval",
    "providerHealthRefreshInterval",
  ],
  ["interface-font", "fontFamilySans", "fontSizeInterface", "fontSizeInterfaceChosen"],
  ["prompt-font", "fontFamilyComposer", "fontSizePrompt"],
  ["code-font", "fontFamilyCode", "fontSizeCode"],
  ["terminal-font", "fontFamilyTerminal", "fontSizeTerminal"],
  ["font-smoothing", "fontSmoothing"],
  ["browser-default-viewport", "browserDefaultViewport"],
  ["browser-default-zoom", "browserDefaultZoomFactor"],
  ["browser-default-appearance", "browserDefaultAppearance"],
  ["browser-recording-frame-rate", "browserRecordingFrameRate"],
  ["browser-recording-key-presses", "browserRecordingShowKeyPresses"],
  ["browser-recording-mouse-presses", "browserRecordingShowMousePresses"],
  ["browser-link-target", "browserLinkTarget"],
  // A custom search URL is kept while another engine is chosen, so a restore clears it too.
  ["browser-search-engine", "browserSearchEngine", "browserCustomSearchUrl"],
  ["browser-auto-show-floating-preview", "browserAutoShowFloatingPreview"],
  ["browser-open-ready-site", "openPreviewWhenSiteReady"],
  ["browser-preview-position", "browserPreviewPosition"],
  ["pull-request-links-open-in-app", "pullRequestLinksOpenInApp"],
];

function isAtDefault(settings: UnifiedSettings, key: keyof UnifiedSettings): boolean {
  switch (key) {
    case "browserDefaultViewport":
      return isSamePreviewViewport(settings[key], DEFAULT_UNIFIED_SETTINGS[key]);
    // A saved layout can spell out the default, so compare what each one shows.
    case "threadDetailsItems":
      return isDefaultThreadDetailsVisibility(resolveThreadDetailsVisibility(settings));
    case "threadDetailsOrder":
      return isDefaultThreadDetailsOrder(resolveThreadDetailsOrder(settings));
    case "sidebarRowLayout":
      return isDefaultSidebarRowLayout(resolveSidebarRowLayout(settings[key]));
    default:
      return Equal.equals(settings[key] ?? null, DEFAULT_UNIFIED_SETTINGS[key] ?? null);
  }
}

/** Every setting a restore would change, by the row that shows it. */
export function getChangedSettingIds(settings: UnifiedSettings): SettingsSearchItemId[] {
  return SETTING_ROWS.filter(([, ...keys]) => keys.some((key) => !isAtDefault(settings, key))).map(
    ([id]) => id,
  );
}

function isDeviceSetting(key: keyof UnifiedSettings): key is keyof ClientSettings {
  return !Object.hasOwn(ServerSettings.fields, key);
}

/**
 * Rows kept on this device alone, with the page that shows each. Restoring them writes nothing
 * to an environment, a project or a connection.
 */
const DEVICE_ROWS = SETTING_ROWS.flatMap(([id, ...keys]) => {
  const page = SETTINGS_SEARCH_ITEMS.find((item) => item.id === id)?.to;
  return page !== undefined && keys.every(isDeviceSetting) ? [{ id, page, keys }] : [];
});

/** The device preferences that differ from their defaults, each with the page that shows it. */
export function getChangedDevicePreferences(settings: UnifiedSettings) {
  return DEVICE_ROWS.filter(({ keys }) => keys.some((key) => !isAtDefault(settings, key)));
}

/** Every device preference `page` shows, at its default: what its Restore defaults saves. */
export function devicePreferenceDefaults(page: string): Partial<ClientSettings> {
  return Object.fromEntries(
    DEVICE_ROWS.filter((row) => row.page === page).flatMap(({ keys }) =>
      keys.map((key) => [key, DEFAULT_UNIFIED_SETTINGS[key]] as const),
    ),
  ) as Partial<ClientSettings>;
}

export function resolveBackgroundActivityProfileOption(
  settings: ServerSettings,
): BackgroundActivityProfile | "advanced" {
  const resolved = resolveServerBackgroundActivitySettings(settings);
  const normalized = normalizeBackgroundActivitySettings({
    schemaVersion: 1,
    profile: "custom",
    baseProfile: resolved.profile,
    overrides: {
      automaticGitFetchInterval: resolved.automaticGitFetchInterval,
      providerHealthRefreshInterval: resolved.providerHealthRefreshInterval,
      hostPowerMonitorActiveInterval: resolved.hostPowerMonitorActiveInterval,
      hostPowerMonitorIdleInterval: resolved.hostPowerMonitorIdleInterval,
      pauseWhenHostLocked: resolved.pauseWhenHostLocked,
      pauseWhenHostLowPower: resolved.pauseWhenHostLowPower,
      pauseWhenClientLowPower: resolved.pauseWhenClientLowPower,
      pauseWhenOnBattery: resolved.pauseWhenOnBattery,
    },
  });
  return normalized.profile === "custom" ? "advanced" : normalized.profile;
}

export function backgroundActivitySharedPolicySettings(
  settings: ServerSettings,
  profile: BackgroundActivityProfile,
): BackgroundActivitySettings {
  const normalized = normalizeServerBackgroundActivitySettings(settings);
  return {
    schemaVersion: 1,
    profile: "custom",
    baseProfile: profile,
    overrides: normalized.profile === "custom" ? normalized.overrides : {},
  };
}

export function buildProviderInstanceUpdatePatch(input: {
  readonly settings: Pick<ServerSettings, "providerInstances">;
  readonly instanceId: ProviderInstanceId;
  readonly instance: ProviderInstanceConfig;
  readonly textGenerationModelSelection?:
    | ServerSettings["textGenerationModelSelection"]
    | undefined;
}): Partial<UnifiedSettings> {
  return {
    providerInstances: {
      ...input.settings.providerInstances,
      [input.instanceId]: input.instance,
    },
    ...(input.textGenerationModelSelection !== undefined
      ? { textGenerationModelSelection: input.textGenerationModelSelection }
      : {}),
  };
}

export const PROVIDER_HEALTH_INTERVAL_STEP_SECONDS = 30;

type BackgroundActivityOverridePatch = Partial<{
  [K in keyof BackgroundActivitySettings["overrides"]]:
    | BackgroundActivitySettings["overrides"][K]
    | undefined;
}>;

export function durationToSeconds(duration: Duration.Duration): number {
  return Math.round(Duration.toMillis(duration) / 1_000);
}

export function normalizeIntervalSeconds(value: number | null, minimum = 0): number {
  if (value === null || !Number.isFinite(value)) {
    return minimum;
  }
  return Math.max(minimum, Math.round(value));
}

export function backgroundActivityOverrideSettings(
  current: BackgroundActivitySettings,
  resolved: ReturnType<typeof resolveServerBackgroundActivitySettings>,
  overrides: BackgroundActivityOverridePatch,
) {
  const nextOverrides: BackgroundActivityOverridePatch = {
    automaticGitFetchInterval: resolved.automaticGitFetchInterval,
    providerHealthRefreshInterval: resolved.providerHealthRefreshInterval,
    hostPowerMonitorActiveInterval: resolved.hostPowerMonitorActiveInterval,
    hostPowerMonitorIdleInterval: resolved.hostPowerMonitorIdleInterval,
    pauseWhenHostLocked: resolved.pauseWhenHostLocked,
    pauseWhenHostLowPower: resolved.pauseWhenHostLowPower,
    pauseWhenClientLowPower: resolved.pauseWhenClientLowPower,
    pauseWhenOnBattery: resolved.pauseWhenOnBattery,
    ...overrides,
  };
  for (const [key, value] of Object.entries(nextOverrides)) {
    if (value === undefined) {
      delete nextOverrides[key as keyof typeof nextOverrides];
    }
  }
  return {
    backgroundActivity: {
      schemaVersion: 1 as const,
      profile: "custom" as const,
      baseProfile: getBackgroundActivityBaseProfile(current),
      overrides: nextOverrides as BackgroundActivitySettings["overrides"],
    },
  };
}

/**
 * Saving a shorter age settles threads at once, so typing stays in `draft` until the edit is
 * finished. `pending` is the submission in flight; `saved` is the only value a draft falls back to.
 */
export interface AutoSettleDaysField {
  readonly saved: number;
  readonly draft: string;
  readonly dirty: boolean;
  /** The finished edit is not a usable number. It stays on screen and nothing is saved. */
  readonly invalid: boolean;
  readonly pending: number | null;
  readonly revision: number;
}

export function autoSettleDaysField(saved: number): AutoSettleDaysField {
  return { saved, draft: String(saved), dirty: false, invalid: false, pending: null, revision: 0 };
}

export function syncAutoSettleDaysField(
  field: AutoSettleDaysField,
  saved: number,
): AutoSettleDaysField {
  // An earlier save can be confirmed while a later one is still in flight.
  const pending = field.pending === saved ? null : field.pending;
  if (field.saved === saved && pending === field.pending) return field;
  return {
    ...field,
    saved,
    pending,
    draft: field.dirty ? field.draft : String(pending ?? saved),
  };
}

export function editAutoSettleDaysField(
  field: AutoSettleDaysField,
  draft: string,
): AutoSettleDaysField {
  return { ...field, draft, dirty: true, invalid: false };
}

export function cancelAutoSettleDaysField(field: AutoSettleDaysField): AutoSettleDaysField {
  return { ...field, draft: String(field.pending ?? field.saved), dirty: false, invalid: false };
}

export function commitAutoSettleDaysField(field: AutoSettleDaysField): {
  readonly field: AutoSettleDaysField;
  readonly submit: number | null;
} {
  const days = field.draft.trim() === "" ? Number.NaN : Number(field.draft);
  if (
    !Number.isInteger(days) ||
    days < MIN_SIDEBAR_AUTO_SETTLE_AFTER_DAYS ||
    days > MAX_SIDEBAR_AUTO_SETTLE_AFTER_DAYS
  ) {
    return { field: { ...field, invalid: true }, submit: null };
  }
  const settled = { ...field, draft: String(days), dirty: false, invalid: false };
  // An edit ending on the saved value is sent again: a save can land on the shown environment
  // and fail on another, and retyping the number is how it is retried.
  if (!field.dirty || days === field.pending) return { field: settled, submit: null };
  return { field: { ...settled, pending: days, revision: field.revision + 1 }, submit: days };
}

export function failAutoSettleDaysField(
  field: AutoSettleDaysField,
  revision: number,
): AutoSettleDaysField {
  if (field.revision !== revision) return field;
  return { ...field, pending: null, draft: field.dirty ? field.draft : String(field.saved) };
}
