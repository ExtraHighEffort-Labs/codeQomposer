import { managedCapabilityDenial } from "@t3tools/client-runtime/contract-labels";
import { DeviceToolVersions } from "../device/DeviceToolVersions";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";
import { ScopedSwitch } from "./ScopedSwitch";
import { DeviceSourcesSettings } from "./DeviceSourcesSettings";
import {
  AuthSettingsWriteScope,
  BrowserImportFailureReason,
  BROWSER_PROFILE_MAX_COUNT,
  type BrowserLinkTarget,
  type BrowserProfile,
  BrowserSearchEngine,
  BROWSER_CUSTOM_SEARCH_URL_MAX_LENGTH,
  type EnvironmentId,
  BROWSER_PROFILE_NAME_MAX_LENGTH,
  BROWSER_RECORDING_FRAME_RATES,
  DEFAULT_BROWSER_AUTO_SHOW_FLOATING_PREVIEW,
  DEFAULT_BROWSER_PROFILE_ID,
  DEFAULT_BROWSER_LINK_TARGET,
  DEFAULT_BROWSER_RECORDING_FRAME_RATE,
  DEFAULT_BROWSER_SEARCH_ENGINE,
  DEFAULT_BROWSER_VIEWPORT,
  DEFAULT_PREVIEW_APPEARANCE,
  DEFAULT_PREVIEW_ZOOM_FACTOR,
  DEFAULT_SERVER_SETTINGS,
  FILL_PREVIEW_VIEWPORT,
  PREVIEW_VIEWPORT_MAX_AREA,
  PREVIEW_VIEWPORT_MAX_DIMENSION,
  PREVIEW_VIEWPORT_MIN_DIMENSION,
  PREVIEW_ZOOM_LEVELS,
  findBrowserProfile,
  isBuiltInBrowserProfileId,
  resolveBrowserProfiles,
  type BrowserImportSource,
  type PreviewAppearancePreference,
  type PreviewViewportSetting,
} from "@t3tools/contracts";
import { usePrimaryManagedPolicy } from "~/state/managedPolicy";
import { isValidSearchUrlTemplate } from "@t3tools/shared/preview";
import { PREVIEW_VIEWPORT_PRESETS } from "@t3tools/shared/previewViewport";
import { Link } from "@tanstack/react-router";
import { InfoIcon, MoreVertical, Plus as PlusIcon } from "lucide-react";
import * as Schema from "effect/Schema";
import { useId, useRef, useState, type RefObject } from "react";
import { msg, T, useGT, useMessages, Var, type Msg, getMessages } from "gt-react";
import { type MessageResolver } from "../../i18n/messages";

import { ScreenRotationIcon } from "~/browser/ScreenRotationIcon";
import { resolveEnvironmentOptionLabel } from "~/components/BranchToolbar.logic";
import { previewBridge } from "~/components/preview/previewBridge";
import { randomUUID } from "~/lib/utils";
import { useEnvironments, usePrimaryEnvironment } from "~/state/environments";
import { deviceEnvironment, useDeviceState } from "~/state/device";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatEnvironmentQueryError } from "~/state/query";
import { previewEnvironment } from "~/state/preview";
import { useServerConfigs } from "~/state/entities";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AgentDeviceSetupStatus,
  DeviceHubSetupStatus,
  deviceHubReadiness,
} from "~/components/device/DeviceSetup";
import { isElectron } from "../../env";

import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { readLocalApi } from "~/localApi";

import { toastManager } from "../ui/toast";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { NumberField, NumberFieldGroup, NumberFieldInput } from "../ui/number-field";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { Switch } from "../ui/switch";
import {
  getClientSettings,
  persistClientSettingsUpdate,
  useClientSettings,
  useClientSettingsHydrated,
  useUpdatePrimarySettings,
} from "~/hooks/useSettings";

import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSearchTarget,
  SettingsSection,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { AdvancedSettings } from "./AdvancedSettings";
import { OpenReadySiteSetting, PreviewPositionSetting } from "./FinishedSitePreferences";
import { useSettingsScope } from "./SettingsScopeContext";
import { BrowserImportWizard, type WizardTarget } from "./BrowserImportWizard";
import type { ImportOutcome } from "./browserImportWizard.logic";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { commitNumberFieldOnEnter } from "./commitNumberFieldOnEnter";

const FILL_VALUE = "fill";
const RESPONSIVE_VALUE = "responsive";

type BrowserProfileDataBridge = Pick<
  NonNullable<typeof previewBridge>,
  "clearCookies" | "clearCache"
>;

export interface ServerProfileData {
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly clear: (environmentId: EnvironmentId, profileId: string) => Promise<void>;
}

export async function clearBrowserProfileData(
  bridge: BrowserProfileDataBridge | null,
  environmentIds: ReadonlyArray<EnvironmentId>,
  profileId: string,
  server?: ServerProfileData,
): Promise<void> {
  const desktopEnvironmentIds = bridge === null ? [] : environmentIds;
  const serverEnvironmentIds = server?.environmentIds ?? [];
  if (desktopEnvironmentIds.length === 0 && serverEnvironmentIds.length === 0) {
    throw new Error((await getMessages())(msg("Browser profile data is not available to clear.")));
  }
  await Promise.all([
    ...desktopEnvironmentIds.flatMap((environmentId) => [
      bridge!.clearCookies(environmentId, profileId),
      bridge!.clearCache(environmentId, profileId),
    ]),
    ...serverEnvironmentIds.map((environmentId) => server!.clear(environmentId, profileId)),
  ]);
}

function browserProfileRemovalAvailable(
  bridgeAvailable: boolean,
  environmentsReady: boolean,
  environmentCount: number,
  serverBrowserCount = 0,
): boolean {
  return (bridgeAvailable || serverBrowserCount > 0) && environmentsReady && environmentCount > 0;
}

const DESKTOP_ONLY_NOTE_ID = "browser-desktop-only";
/** Ties a control that is off outside the desktop app to the page's one line about it. */
const desktopOnlyNote = (disabled: boolean) => (disabled ? DESKTOP_ONLY_NOTE_ID : undefined);

const RESPONSIVE_SEED_SIZE = { width: 1280, height: 800 } as const;

const NO_GROUPING: Intl.NumberFormatOptions = { useGrouping: false };

const APPEARANCE_LABELS: Readonly<Record<PreviewAppearancePreference, string | Msg>> = {
  system: msg({ context: "appearance follows the system" })`System`,
  light: msg({ context: "appearance" })`Light`,
  dark: msg({ context: "appearance" })`Dark`,
};

const zoomLabel = (zoomFactor: number) => `${Math.round(zoomFactor * 100)}%`;

/** IPC carries reason tokens inside messages; treat unknown tokens as read failures without exposing raw
 * text. */
class ProfileLimitReachedError extends Schema.TaggedError<ProfileLimitReachedError>()(
  "ProfileLimitReachedError",
  {},
) {
  override get message(): string {
    return "Browser profile limit reached.";
  }
}

const isProfileLimitReachedError = Schema.is(ProfileLimitReachedError);

const importFailureReason = (cause: unknown): BrowserImportFailureReason => {
  const message = String((cause as { message?: unknown } | undefined)?.message ?? "");
  return (
    BrowserImportFailureReason.literals.find((reason) => message.includes(`failed: ${reason}.`)) ??
    "readFailed"
  );
};

/**
 * The desktop's refusal when the machine's managed policy forbids cookie import. IPC wraps the
 * message in its own prefixes, so the sentence is matched on the contract's wording.
 */
const importPolicyRefusal = (cause: unknown): string | undefined => {
  const message = String((cause as { message?: unknown } | undefined)?.message ?? "");
  return (
    /The managed policy at .* importing browser cookies is not allowed\./u.exec(message)?.[0] ??
    /(?:^|: )([^:]*'s policy does not allow importing browser cookies\.)/u.exec(message)?.[1]
  );
};

async function importBrowserCookiesIntoTarget(
  bridge: NonNullable<typeof previewBridge>,
  source: BrowserImportSource,
  environmentId: EnvironmentId,
  input: { readonly sourceProfileDirectory: string; readonly target: WizardTarget },
): Promise<ImportOutcome> {
  try {
    const result = await bridge.importBrowserCookies({
      environmentId,
      sourceId: source.id,
      sourceProfileDirectory: input.sourceProfileDirectory,
      targetProfileId: input.target.profileId,
    });
    if (
      input.target.kind === "existing" &&
      !resolveBrowserProfiles(getClientSettings().browserProfiles).some(
        (profile) => profile.id === input.target.profileId,
      )
    ) {
      return { kind: "blocked", reason: "readFailed" };
    }
    let targetName: string;
    if (input.target.kind === "new") {
      if (result.imported > 0) {
        try {
          const persisted = await persistClientSettingsUpdate((current) => {
            const existing = current.browserProfiles.find(
              (profile) => profile.id === input.target.profileId,
            );
            if (existing) return current;
            // The profile cap may be reached during import; enforce it against the updater's latest settings.
            if (current.browserProfiles.length >= BROWSER_PROFILE_MAX_COUNT) {
              throw new ProfileLimitReachedError();
            }
            const taken = new Set(
              resolveBrowserProfiles(current.browserProfiles).map((profile) => profile.name),
            );
            let name = source.name;
            for (let index = 2; taken.has(name); index += 1) name = `${source.name} ${index}`;
            return {
              ...current,
              browserProfiles: [
                ...current.browserProfiles,
                { id: input.target.profileId, name, kind: "persistent" as const },
              ],
            };
          });
          targetName =
            persisted.browserProfiles.find((profile) => profile.id === input.target.profileId)
              ?.name ?? source.name;
        } catch (cause) {
          // Clear the new target's partition on registration failure so imported cookies cannot outlive its
          // profile.
          await clearBrowserProfileData(bridge, [environmentId], input.target.profileId).catch(
            () => undefined,
          );
          const reason = isProfileLimitReachedError(cause)
            ? "profileLimitReached"
            : "profileNotSaved";
          throw new Error(`Importing cookies from ${source.id} failed: ${reason}.`, { cause });
        }
      } else {
        targetName = source.name;
      }
    } else {
      targetName = input.target.name;
    }
    return {
      kind: "imported",
      imported: result.imported,
      skipped: result.skipped,
      skippedDomains: result.skippedDomains,
      targetName,
    };
  } catch (cause) {
    const policyRefusal = importPolicyRefusal(cause);
    return policyRefusal !== undefined
      ? { kind: "blocked", reason: "readFailed", message: policyRefusal }
      : { kind: "blocked", reason: importFailureReason(cause) };
  }
}

const viewportSelectValue = (viewport: PreviewViewportSetting): string => {
  if (viewport._tag === "fill") return FILL_VALUE;
  if (
    viewport._tag === "preset" &&
    PREVIEW_VIEWPORT_PRESETS.some((preset) => preset.id === viewport.presetId)
  ) {
    return viewport.presetId;
  }
  return RESPONSIVE_VALUE;
};

/** Inline options lack an items map; bare SelectValue would display the stored fill token. */
const viewportSelectLabel = (
  viewport: PreviewViewportSetting,
  resolve: MessageResolver,
): string => {
  const value = viewportSelectValue(viewport);
  if (value === FILL_VALUE) return resolve(msg("Fill panel"));
  if (value === RESPONSIVE_VALUE) return resolve(msg("Responsive"));
  return (
    PREVIEW_VIEWPORT_PRESETS.find((preset) => preset.id === value)?.label ??
    resolve(msg("Responsive"))
  );
};

const isValidDimension = (value: number) =>
  Number.isInteger(value) &&
  value >= PREVIEW_VIEWPORT_MIN_DIMENSION &&
  value <= PREVIEW_VIEWPORT_MAX_DIMENSION;

const rotateViewport = (
  viewport: Exclude<PreviewViewportSetting, { readonly _tag: "fill" }>,
): PreviewViewportSetting => ({
  ...viewport,
  width: viewport.height,
  height: viewport.width,
});

function BrowserViewportSetting({ disabled }: { readonly disabled: boolean }) {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const viewport = useClientSettings((settings) => settings.browserDefaultViewport);
  const updateSettings = useUpdateScopedSettings();
  const [sizeProblem, setSizeProblem] = useState<{
    readonly axes: ReadonlyArray<"width" | "height">;
    readonly text: string;
  } | null>(null);
  const sizeProblemId = useId();
  const sizeFieldState = (axis: "width" | "height") =>
    sizeProblem?.axes.includes(axis)
      ? { "aria-invalid": true, "aria-describedby": sizeProblemId }
      : {};

  const sized = viewport._tag === "fill" ? null : viewport;
  const presentedSize = {
    width: sized?.width ?? RESPONSIVE_SEED_SIZE.width,
    height: sized?.height ?? RESPONSIVE_SEED_SIZE.height,
  };

  const selectViewport = (value: string | null) => {
    setSizeProblem(null);
    if (value === FILL_VALUE) {
      updateSettings({ browserDefaultViewport: FILL_PREVIEW_VIEWPORT });
      return;
    }
    if (value === RESPONSIVE_VALUE) {
      updateSettings({
        browserDefaultViewport: {
          _tag: "freeform",
          width: sized?.width ?? RESPONSIVE_SEED_SIZE.width,
          height: sized?.height ?? RESPONSIVE_SEED_SIZE.height,
        },
      });
      return;
    }
    const preset = PREVIEW_VIEWPORT_PRESETS.find((candidate) => candidate.id === value);
    if (!preset) return;
    updateSettings({
      browserDefaultViewport: {
        _tag: "preset",
        width: preset.width,
        height: preset.height,
        presetId: preset.id,
      },
    });
  };

  // Commit on blur to avoid persisting valid intermediate dimensions and rewriting settings per keystroke.
  const commitDimension = (axis: "width" | "height", value: number | null) => {
    if (value === null || !isValidDimension(value)) {
      setSizeProblem({
        axes: [axis],
        text: gt`Use a whole number from ${{ min: PREVIEW_VIEWPORT_MIN_DIMENSION }} to ${{ max: PREVIEW_VIEWPORT_MAX_DIMENSION }}.`,
      });
      return;
    }
    const next = { ...presentedSize, [axis]: value };
    if (next.width * next.height > PREVIEW_VIEWPORT_MAX_AREA) {
      setSizeProblem({
        axes: ["width", "height"],
        text: gt`${{ width: next.width }} × ${{ height: next.height }} is too large for a tab. Use a smaller width or height.`,
      });
      return;
    }
    setSizeProblem(null);
    if (sized && next.width === sized.width && next.height === sized.height) return;
    updateSettings({ browserDefaultViewport: { _tag: "freeform", ...next } });
  };

  return (
    <>
      <SettingsRow
        {...searchableSetting("browser-default-viewport")}
        devicePreference
        description={gt`Tab size for you and agents. Fill fits the panel; other sizes show the device toolbar.`}
        resetAction={
          !disabled && viewport._tag !== DEFAULT_BROWSER_VIEWPORT._tag ? (
            <SettingResetButton
              ariaLabel={gt`Reset default browser viewport to default`}
              onClick={() => {
                setSizeProblem(null);
                updateSettings({ browserDefaultViewport: DEFAULT_BROWSER_VIEWPORT });
              }}
            />
          ) : null
        }
        control={
          <Select
            value={viewportSelectValue(viewport)}
            onValueChange={selectViewport}
            disabled={disabled}
          >
            <SelectTrigger
              size="sm"
              className="w-auto min-w-0"
              aria-label={gt`Default browser viewport`}
              aria-describedby={desktopOnlyNote(disabled)}
            >
              <SelectValue>{viewportSelectLabel(viewport, m)}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem value={FILL_VALUE}>
                <T>Fill panel</T>
              </SelectItem>
              <SelectItem value={RESPONSIVE_VALUE}>
                <T>Responsive</T>
              </SelectItem>
              <SelectGroup>
                <SelectGroupLabel>
                  {gt({ context: "standard viewport sizes" })`Standard`}
                </SelectGroupLabel>
                {PREVIEW_VIEWPORT_PRESETS.map((preset) => (
                  <SelectItem key={preset.id} value={preset.id}>
                    <span className="flex w-full items-center justify-between gap-5">
                      <span>{preset.label}</span>
                      <span className="text-xs tabular-nums text-muted-foreground">
                        {preset.detail}
                      </span>
                    </span>
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectPopup>
          </Select>
        }
      />
      {sized ? (
        <div className="mh-set-indent">
          <SettingsRow
            title={gt`Tab size`}
            devicePreference
            description={gt`Width and height in pixels.`}
            status={
              sizeProblem ? (
                <span id={sizeProblemId} role="alert" className="text-bad">
                  {sizeProblem.text}
                </span>
              ) : undefined
            }
            control={
              <>
                <NumberField
                  value={presentedSize.width}
                  min={PREVIEW_VIEWPORT_MIN_DIMENSION}
                  max={PREVIEW_VIEWPORT_MAX_DIMENSION}
                  disabled={disabled}
                  format={NO_GROUPING}
                  size="sm"
                  className="w-20"
                  onValueCommitted={(value) => commitDimension("width", value)}
                >
                  <NumberFieldGroup>
                    <NumberFieldInput
                      aria-label={gt`Default viewport width`}
                      onKeyDown={commitNumberFieldOnEnter}
                      {...sizeFieldState("width")}
                    />
                  </NumberFieldGroup>
                </NumberField>
                <span aria-hidden className="text-xs text-muted-foreground">
                  ×
                </span>
                <NumberField
                  value={presentedSize.height}
                  min={PREVIEW_VIEWPORT_MIN_DIMENSION}
                  max={PREVIEW_VIEWPORT_MAX_DIMENSION}
                  disabled={disabled}
                  format={NO_GROUPING}
                  size="sm"
                  className="w-20"
                  onValueCommitted={(value) => commitDimension("height", value)}
                >
                  <NumberFieldGroup>
                    <NumberFieldInput
                      aria-label={gt`Default viewport height`}
                      onKeyDown={commitNumberFieldOnEnter}
                      {...sizeFieldState("height")}
                    />
                  </NumberFieldGroup>
                </NumberField>
                <SharedTooltipTrigger
                  render={
                    <Button
                      size="icon-sm"
                      variant="ghost-muted"
                      disabled={disabled}
                      aria-label={
                        presentedSize.height >= presentedSize.width
                          ? gt`Rotate to landscape`
                          : gt`Rotate to portrait`
                      }
                      onClick={() => {
                        setSizeProblem(null);
                        updateSettings({ browserDefaultViewport: rotateViewport(sized) });
                      }}
                    >
                      <ScreenRotationIcon />
                    </Button>
                  }
                  label={<T>Rotate</T>}
                />
              </>
            }
          />
        </div>
      ) : null}
    </>
  );
}

function BrowserZoomSetting({ disabled }: { readonly disabled: boolean }) {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const zoomFactor = useClientSettings((settings) => settings.browserDefaultZoomFactor);
  const updateSettings = useUpdateScopedSettings();

  return (
    <SettingsRow
      {...searchableSetting("browser-default-zoom")}
      devicePreference
      description={gt`Page zoom for new tabs.`}
      resetAction={
        !disabled && zoomFactor !== DEFAULT_PREVIEW_ZOOM_FACTOR ? (
          <SettingResetButton
            ariaLabel={gt`Reset default browser zoom to default`}
            onClick={() =>
              updateSettings({ browserDefaultZoomFactor: DEFAULT_PREVIEW_ZOOM_FACTOR })
            }
          />
        ) : null
      }
      control={
        <Select
          disabled={disabled}
          value={String(zoomFactor)}
          onValueChange={(value) => {
            const next = PREVIEW_ZOOM_LEVELS.find((level) => String(level) === value);
            if (next !== undefined) updateSettings({ browserDefaultZoomFactor: next });
          }}
        >
          <SelectTrigger
            size="sm"
            className="w-auto min-w-0"
            aria-label={gt`Default browser zoom`}
            aria-describedby={desktopOnlyNote(disabled)}
          >
            <SelectValue>{zoomLabel(zoomFactor)}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {PREVIEW_ZOOM_LEVELS.map((level) => (
              <SelectItem hideIndicator key={level} value={String(level)}>
                {zoomLabel(level)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

function BrowserAppearanceSetting({ disabled }: { readonly disabled: boolean }) {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const appearance = useClientSettings((settings) => settings.browserDefaultAppearance);
  const updateSettings = useUpdateScopedSettings();

  return (
    <SettingsRow
      {...searchableSetting("browser-default-appearance")}
      devicePreference
      description={gt`The color scheme pages are asked to use. System follows your operating system.`}
      resetAction={
        !disabled && appearance !== DEFAULT_PREVIEW_APPEARANCE ? (
          <SettingResetButton
            ariaLabel={gt`Reset default browser appearance to default`}
            onClick={() => updateSettings({ browserDefaultAppearance: DEFAULT_PREVIEW_APPEARANCE })}
          />
        ) : null
      }
      control={
        <Select
          disabled={disabled}
          value={appearance}
          onValueChange={(value) => {
            if (value === "system" || value === "light" || value === "dark") {
              updateSettings({ browserDefaultAppearance: value });
            }
          }}
        >
          <SelectTrigger
            size="sm"
            className="w-auto min-w-0"
            aria-label={gt`Default browser appearance`}
            aria-describedby={desktopOnlyNote(disabled)}
          >
            <SelectValue>{m(APPEARANCE_LABELS[appearance])}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {Object.entries(APPEARANCE_LABELS).map(([value, label]) => (
              <SelectItem hideIndicator key={value} value={value}>
                {m(label)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

function BrowserRecordingInputSettings({ disabled }: { readonly disabled: boolean }) {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const showKeys = useClientSettings((settings) => settings.browserRecordingShowKeyPresses);
  const showMouse = useClientSettings((settings) => settings.browserRecordingShowMousePresses);
  const updateSettings = useUpdateScopedSettings();
  return (
    <>
      <SettingsRow
        {...searchableSetting("browser-recording-key-presses")}
        devicePreference
        description={gt`Show pressed keys and shortcuts in new recordings. Password fields are left out.`}
        control={
          <Switch
            disabled={disabled}
            checked={showKeys}
            aria-label={gt`Show key presses in recordings`}
            aria-describedby={desktopOnlyNote(disabled)}
            onCheckedChange={(checked) =>
              updateSettings({ browserRecordingShowKeyPresses: Boolean(checked) })
            }
          />
        }
      />
      <SettingsRow
        {...searchableSetting("browser-recording-mouse-presses")}
        devicePreference
        description={gt`Highlight mouse presses and held buttons in new recordings.`}
        control={
          <Switch
            disabled={disabled}
            checked={showMouse}
            aria-label={gt`Show mouse presses in recordings`}
            aria-describedby={desktopOnlyNote(disabled)}
            onCheckedChange={(checked) =>
              updateSettings({ browserRecordingShowMousePresses: Boolean(checked) })
            }
          />
        }
      />
    </>
  );
}

function BrowserRecordingFrameRateSetting({ disabled }: { readonly disabled: boolean }) {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const frameRate = useClientSettings((settings) => settings.browserRecordingFrameRate);
  const updateSettings = useUpdateScopedSettings();

  return (
    <SettingsRow
      {...searchableSetting("browser-recording-frame-rate")}
      devicePreference
      description={gt`30 takes less processing and storage. 60 is smoother.`}
      resetAction={
        !disabled && frameRate !== DEFAULT_BROWSER_RECORDING_FRAME_RATE ? (
          <SettingResetButton
            ariaLabel={gt`Reset browser recording frame rate to default`}
            onClick={() =>
              updateSettings({ browserRecordingFrameRate: DEFAULT_BROWSER_RECORDING_FRAME_RATE })
            }
          />
        ) : null
      }
      control={
        <Select
          disabled={disabled}
          value={String(frameRate)}
          onValueChange={(value) => {
            const next = BROWSER_RECORDING_FRAME_RATES.find((rate) => String(rate) === value);
            if (next !== undefined) {
              updateSettings({ browserRecordingFrameRate: next });
            }
          }}
        >
          <SelectTrigger
            size="sm"
            className="w-auto min-w-0"
            aria-label={gt`Browser recording frame rate`}
            aria-describedby={desktopOnlyNote(disabled)}
          >
            <SelectValue>{frameRate} fps</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {BROWSER_RECORDING_FRAME_RATES.map((rate) => (
              <SelectItem hideIndicator key={rate} value={String(rate)}>
                {rate} fps
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

const LINK_TARGET_LABELS: Readonly<Record<BrowserLinkTarget, string>> = {
  system: msg("Your default browser"),
  app: "codeQomposer",
};

function BrowserLinkTargetSetting({ disabled }: { readonly disabled: boolean }) {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const linkTarget = useClientSettings((settings) => settings.browserLinkTarget);
  const updateSettings = useUpdateScopedSettings();

  return (
    <SettingsRow
      {...searchableSetting("browser-link-target")}
      devicePreference
      description={gt`Where links in conversations and the terminal open. Hold ⌘ or Ctrl while clicking to use your default browser either way.`}
      resetAction={
        !disabled && linkTarget !== DEFAULT_BROWSER_LINK_TARGET ? (
          <SettingResetButton
            ariaLabel={gt`Reset link target to default`}
            onClick={() => updateSettings({ browserLinkTarget: DEFAULT_BROWSER_LINK_TARGET })}
          />
        ) : null
      }
      control={
        <Select
          disabled={disabled}
          value={linkTarget}
          onValueChange={(value) => {
            if (value === "system" || value === "app") {
              updateSettings({ browserLinkTarget: value });
            }
          }}
        >
          <SelectTrigger
            size="sm"
            className="w-auto min-w-0"
            aria-label={gt`Open links in`}
            aria-describedby={desktopOnlyNote(disabled)}
          >
            <SelectValue>{m(LINK_TARGET_LABELS[linkTarget])}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {(Object.keys(LINK_TARGET_LABELS) as ReadonlyArray<BrowserLinkTarget>).map((target) => (
              <SelectItem hideIndicator key={target} value={target}>
                {m(LINK_TARGET_LABELS[target])}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

const SEARCH_ENGINE_LABELS: Readonly<Record<BrowserSearchEngine, string | Msg>> = {
  duckduckgo: "DuckDuckGo",
  google: "Google",
  bing: "Bing",
  brave: "Brave Search",
  kagi: "Kagi",
  ecosia: "Ecosia",
  custom: msg({ context: "custom search engine" })`Custom`,
};

function BrowserSearchEngineSetting() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const engine = useClientSettings((settings) => settings.browserSearchEngine);
  const customUrl = useClientSettings((settings) => settings.browserCustomSearchUrl);
  const updateSettings = useUpdateScopedSettings();

  return (
    <>
      <SettingsRow
        {...searchableSetting("browser-search-engine")}
        devicePreference
        description={gt`Where the address bar searches when you type something that isn't an address.`}
        resetAction={
          engine !== DEFAULT_BROWSER_SEARCH_ENGINE || customUrl !== "" ? (
            <SettingResetButton
              ariaLabel={gt`Reset search engine to default`}
              onClick={() =>
                updateSettings({
                  browserSearchEngine: DEFAULT_BROWSER_SEARCH_ENGINE,
                  browserCustomSearchUrl: "",
                })
              }
            />
          ) : null
        }
        control={
          <Select
            value={engine}
            onValueChange={(value) => {
              const next = BrowserSearchEngine.literals.find((literal) => literal === value);
              if (next !== undefined) {
                updateSettings({ browserSearchEngine: next });
              }
            }}
          >
            <SelectTrigger size="sm" className="w-auto min-w-0" aria-label={gt`Search engine`}>
              <SelectValue>{m(SEARCH_ENGINE_LABELS[engine])}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {BrowserSearchEngine.literals.map((literal) => (
                <SelectItem hideIndicator key={literal} value={literal}>
                  {m(SEARCH_ENGINE_LABELS[literal])}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      {engine === "custom" ? (
        <div className="mh-set-indent">
          <CustomSearchUrlSetting savedUrl={customUrl} />
        </div>
      ) : null}
    </>
  );
}

function CustomSearchUrlSetting({ savedUrl }: { readonly savedUrl: string }) {
  const gt = useGT();
  const updateSettings = useUpdateScopedSettings();
  const noteId = useId();
  // What was typed and not saved: still being edited, or refused.
  const [draft, setDraft] = useState<string | null>(null);
  const [refused, setRefused] = useState(false);
  const savedWorks = isValidSearchUrlTemplate(savedUrl);
  const invalid = refused || (draft === null && savedUrl !== "" && !savedWorks);

  const commit = () => {
    if (draft === null) return;
    const next = draft.trim();
    if (next !== "" && !isValidSearchUrlTemplate(next)) {
      setRefused(true);
      return;
    }
    setDraft(null);
    if (next !== savedUrl) updateSettings({ browserCustomSearchUrl: next });
  };

  return (
    <SettingsRow
      title={gt`Custom search URL`}
      devicePreference
      description={gt`Use %s where the search terms go.`}
      status={
        invalid ? (
          <span id={noteId} role="alert" className="text-bad">
            {savedWorks
              ? gt`Enter an http or https address with %s in its path or query. The last saved address stays in use.`
              : gt`Enter an http or https address with %s in its path or query. Searches use DuckDuckGo until then.`}
          </span>
        ) : savedWorks ? undefined : (
          <span id={noteId}>
            <T>Searches use DuckDuckGo until you enter an address.</T>
          </span>
        )
      }
      control={
        <Input
          nativeInput
          size="sm"
          className="w-full @min-[32rem]/settings-row:w-72"
          aria-label={gt`Custom search URL`}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid || !savedWorks ? noteId : undefined}
          placeholder="https://example.com/search?q=%s"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={BROWSER_CUSTOM_SEARCH_URL_MAX_LENGTH}
          value={draft ?? savedUrl}
          onChange={(event) => {
            setDraft(event.target.value);
            setRefused(false);
          }}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") commit();
            if (event.key === "Escape" && draft !== null) {
              // An unhandled Escape closes the settings page.
              event.preventDefault();
              event.stopPropagation();
              setDraft(null);
              setRefused(false);
            }
          }}
        />
      }
    />
  );
}

export function PullRequestLinksOpenInAppSetting() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const openInApp = useClientSettings((settings) => settings.pullRequestLinksOpenInApp);
  const updateSettings = useUpdatePrimarySettings();

  return (
    <SettingsRow
      {...searchableSetting("pull-request-links-open-in-app")}
      description={gt`Clicking a pull request link opens it in codeQomposer. Turn off to open pull request links like any other link, on your git host.`}
      resetAction={
        openInApp ? null : (
          <SettingResetButton
            ariaLabel={gt`Reset open pull requests in codeQomposer to default`}
            onClick={() => updateSettings({ pullRequestLinksOpenInApp: true })}
          />
        )
      }
      control={
        <Switch
          checked={openInApp}
          onCheckedChange={(checked) =>
            updateSettings({ pullRequestLinksOpenInApp: Boolean(checked) })
          }
          aria-label={gt`Open pull requests in codeQomposer`}
        />
      }
    />
  );
}

function DeviceIntegrationSettings() {
  const gt = useGT();
  const { search, environment: selected } = useSettingsScope();
  const settings = useScopedSettings();
  const connected = selected?.connection.phase === "connected" && selected.serverConfig !== null;
  const environmentId = connected ? selected.environmentId : null;

  const { state } = useDeviceState(environmentId);

  return (
    <>
      <SettingsSection id="devices" title={gt`Device support`} hideTitle>
        {environmentId === null ? (
          <p className="mh-set-hint">
            {selected
              ? gt`Reconnect ${{ environment: selected.label }} to change device settings.`
              : gt`Connect an environment to set up devices.`}
          </p>
        ) : null}
        <DeviceIntegrationControls
          key={`${environmentId}:${JSON.stringify(search)}`}
          environmentId={environmentId}
          enabled={settings.enableDeviceSupport}
          agentAccessEnabled={settings.enableAgentDeviceAccess}
        />
      </SettingsSection>
      <DeviceSourcesSettings
        supportsEas={state.supportsEasHosts === true}
        supportsSimlock={state.supportsSimlockHosts === true}
      />
    </>
  );
}

function DeviceIntegrationControls({
  environmentId,
  enabled,
  agentAccessEnabled,
}: {
  environmentId: EnvironmentId | null;
  enabled: boolean;
  agentAccessEnabled: boolean;
}) {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const canConfigure = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const { state, loaded } = useDeviceState(environmentId);
  const { scope, environments, connectedEnvironments } = useSettingsScope();
  const updateSettings = useUpdateScopedSettings();
  const projectScope = scope.kind === "project" || scope.kind === "checkout";
  const anyHubEnabled = connectedEnvironments.some(
    (environment) => environment.serverConfig?.settings.enableDeviceSupport,
  );
  const configure = useAtomCommand(deviceEnvironment.configure, { reportFailure: false });
  const list = useAtomCommand(deviceEnvironment.list, { reportFailure: false });
  const [pending, setPending] = useState<
    "hub" | "check" | "agent" | "update-hub" | "update-agent" | null
  >(null);
  const { busy } = deviceHubReadiness(state);

  const update = async (
    kind: NonNullable<typeof pending>,
    input: { enabled?: boolean; agentAccessEnabled?: boolean },
  ) => {
    if (!environmentId || !readEnvironmentScope(environmentId, AuthSettingsWriteScope)) return;
    setPending(kind);
    const results = await Promise.allSettled(
      environments.map(async (environment) => {
        if (environment.connection.phase !== "connected" || !environment.serverConfig) {
          throw new Error("Environment disconnected");
        }
        if (!readEnvironmentScope(environment.environmentId, AuthSettingsWriteScope)) {
          throw new Error("This connection cannot change device settings.");
        }
        return configure({
          environmentId: environment.environmentId,
          input: { ...input, ...(input.enabled ? { onboardingCompleted: true } : {}) },
        });
      }),
    );
    setPending(null);
    const failed = environments.filter((_, index) => {
      const result = results[index];
      return result?.status !== "fulfilled" || result.value._tag === "Failure";
    });
    if (failed.length > 0) {
      toastManager.add({
        type: "error",
        title: gt`Device settings not saved on all environments`,
        description: gt`Could not update ${{ environments: failed.map((environment) => environment.label).join(", ") }}.`,
      });
    }
  };

  const messages = useMessages();
  const [updateError, setUpdateError] = useState<{ tool: "hub" | "agent"; message: string } | null>(
    null,
  );
  const localTools = state.hosts.find((host) => host.kind === "local")?.tools;
  const versionActions = (tool: "hub" | "agent") => {
    const version = localTools?.[tool];
    const needsUpdate = version && !version.installedVersions.includes(version.requiredVersion);
    return (
      <div className="space-y-2">
        <div className="mh-set-browser-actions">
          {state.supportsToolUpdate && needsUpdate ? (
            <Button
              size="sm"
              disabled={!environmentId || pending !== null || busy}
              onClick={() => {
                if (!environmentId) return;
                setUpdateError(null);
                setPending(`update-${tool}`);
                void list({ environmentId, input: { updateTool: tool } })
                  .then((result) => {
                    if (result._tag === "Failure")
                      setUpdateError({
                        tool,
                        message: formatEnvironmentQueryError(result.cause, messages),
                      });
                  })
                  .finally(() => setPending(null));
              }}
            >
              {pending === `update-${tool}` ? gt`Updating…` : gt({ context: "verb" })`Update`}
            </Button>
          ) : null}
          {state.supportsToolInspection ? (
            <Button
              size="sm"
              variant="outline"
              disabled={!environmentId || pending !== null || busy}
              onClick={() => {
                if (!environmentId) return;
                setPending("check");
                void list({ environmentId, input: { inspectOnly: true } }).finally(() =>
                  setPending(null),
                );
              }}
            >
              {pending === "check" ? gt`Checking…` : gt`Check versions`}
            </Button>
          ) : null}
        </div>
        {updateError?.tool === tool ? (
          <p role="alert" className="mh-set-browser-error">
            {updateError.message}
          </p>
        ) : null}
      </div>
    );
  };

  return (
    <>
      <SettingsRow
        {...searchableSetting("device-hub")}
        serverScoped
        settingKeys={["enableDeviceSupport"]}
        description={gt`Open simulators and emulators in the Device panel.`}
        status={
          environmentId ? (
            <T>
              Device hub:{" "}
              <DeviceToolVersions action={versionActions("hub")} kind="hub" tools={localTools} />
            </T>
          ) : null
        }
        control={
          <>
            {pending === "hub" ? <DeviceHubSetupStatus state={state} pending compact /> : null}
            <ScopedSwitch
              settingKeys={["enableDeviceSupport"]}
              checked={enabled}
              disabled={
                !canConfigure ||
                projectScope ||
                !loaded ||
                !environmentId ||
                busy ||
                pending !== null
              }
              aria-label={gt`Device hub`}
              onCheckedChange={(checked) =>
                void update("hub", {
                  enabled: Boolean(checked),
                  ...(checked ? {} : { agentAccessEnabled: false }),
                })
              }
            />
          </>
        }
      />
      <SettingsRow
        {...searchableSetting("agent-device-access")}
        serverScoped
        settingKeys={["enableAgentDeviceAccess"]}
        description={
          !projectScope && environmentId && loaded && !anyHubEnabled
            ? gt`Turn on devices first. New agent sessions can then open and drive them.`
            : gt`New agent sessions can open and drive these devices.`
        }
        status={
          environmentId ? (
            <T>
              Agent device:{" "}
              <DeviceToolVersions
                action={versionActions("agent")}
                kind="agent"
                tools={localTools}
              />
            </T>
          ) : null
        }
        control={
          <>
            {pending === "agent" ? <AgentDeviceSetupStatus state={state} pending compact /> : null}
            <ScopedSwitch
              settingKeys={["enableAgentDeviceAccess"]}
              checked={agentAccessEnabled}
              disabled={
                !canConfigure ||
                connectedEnvironments.length === 0 ||
                (!projectScope && (!loaded || !anyHubEnabled || busy)) ||
                pending !== null
              }
              aria-label={gt`Agent device access`}
              onCheckedChange={(checked) =>
                projectScope
                  ? updateSettings({ enableAgentDeviceAccess: Boolean(checked) })
                  : void update("agent", { agentAccessEnabled: Boolean(checked) })
              }
            />
          </>
        }
      />
    </>
  );
}

function AgentBrowserAccessSetting() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const { scope } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const isProjectScope = scope.kind === "project" || scope.kind === "checkout";

  return (
    <SettingsRow
      serverScoped
      settingKeys={["enableAgentBrowserAccess"]}
      {...searchableSetting("agent-browser-access")}
      description={
        isProjectScope
          ? gt`Allow agents in this project to use the shared browser. Applies when the agent session next starts.`
          : gt`Allow agents to use the shared browser. Projects can override it.`
      }
      resetAction={
        settings.enableAgentBrowserAccess !== DEFAULT_SERVER_SETTINGS.enableAgentBrowserAccess ? (
          <SettingResetButton
            ariaLabel={gt`Reset default browser access to default`}
            onClick={() =>
              updateSettings({
                enableAgentBrowserAccess: DEFAULT_SERVER_SETTINGS.enableAgentBrowserAccess,
              })
            }
          />
        ) : null
      }
      control={
        <ScopedSwitch
          settingKeys={["enableAgentBrowserAccess"]}
          aria-label={gt`Agent browser access`}
          checked={settings.enableAgentBrowserAccess}
          onCheckedChange={(enabled) => updateSettings({ enableAgentBrowserAccess: enabled })}
        />
      }
    />
  );
}

function BrowserAutoShowFloatingPreviewSetting({ disabled }: { readonly disabled: boolean }) {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const autoShow = useClientSettings((settings) => settings.browserAutoShowFloatingPreview);
  const updateSettings = useUpdateScopedSettings();

  return (
    <SettingsRow
      {...searchableSetting("browser-auto-show-floating-preview")}
      devicePreference
      description={gt`Show the floating preview when an agent opens a browser or device, unless the agent asks not to, and when you close the right panel.`}
      resetAction={
        !disabled && autoShow !== DEFAULT_BROWSER_AUTO_SHOW_FLOATING_PREVIEW ? (
          <SettingResetButton
            ariaLabel={gt`Reset auto-show floating preview to default`}
            onClick={() =>
              updateSettings({
                browserAutoShowFloatingPreview: DEFAULT_BROWSER_AUTO_SHOW_FLOATING_PREVIEW,
              })
            }
          />
        ) : null
      }
      control={
        <Switch
          disabled={disabled}
          checked={autoShow}
          onCheckedChange={(checked) =>
            updateSettings({ browserAutoShowFloatingPreview: Boolean(checked) })
          }
          aria-label={gt`Auto-show floating preview`}
          aria-describedby={desktopOnlyNote(disabled)}
        />
      }
    />
  );
}

/** Edits one profile's name where it stands in the list. Enter or leaving saves, Escape keeps the old name. */
function ProfileNameField({
  name,
  inputRef,
  returnFocusId,
  onRename,
  onClose,
}: {
  readonly name: string;
  readonly inputRef: RefObject<HTMLInputElement | null>;
  /** Where the keyboard goes once Enter or Escape is done with the name. */
  readonly returnFocusId: string;
  readonly onRename: (next: string) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const errorId = useId();
  const [draft, setDraft] = useState(name);
  const [empty, setEmpty] = useState(false);
  const cancelled = useRef(false);
  const commit = () => {
    if (!cancelled.current) {
      if (draft.trim() === "") {
        setEmpty(true);
        return;
      }
      if (draft !== name) onRename(draft);
    }
    onClose();
  };
  // Moving the focus away blurs the field, which saves or drops the name.
  const leave = () => document.getElementById(returnFocusId)?.focus();
  return (
    <span className="mh-set-browser-rename">
      <Input
        ref={inputRef}
        nativeInput
        size="sm"
        autoFocus
        aria-label={gt`Rename ${{ name }}`}
        aria-invalid={empty || undefined}
        aria-describedby={empty ? errorId : undefined}
        maxLength={BROWSER_PROFILE_NAME_MAX_LENGTH}
        value={draft}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => {
          setDraft(event.target.value);
          setEmpty(false);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") {
            // The rest of this key press would open the menu the keyboard goes back to.
            event.preventDefault();
            if (draft.trim() === "") setEmpty(true);
            else leave();
          }
          if (event.key === "Escape") {
            // An unhandled Escape closes the settings page.
            event.preventDefault();
            event.stopPropagation();
            cancelled.current = true;
            leave();
          }
        }}
      />
      {empty ? (
        <span id={errorId} role="alert" className="mh-set-browser-error">
          <T>Enter a name, or press Escape to keep the old one.</T>
        </span>
      ) : null}
    </span>
  );
}

function BrowserProfilesSetting({ disabled }: { readonly disabled: boolean }) {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const userProfiles = useClientSettings((settings) => settings.browserProfiles);
  const defaultProfileId = useClientSettings((settings) => settings.browserDefaultProfileId);
  const settingsHydrated = useClientSettingsHydrated();
  // Profile edits pair with profile data on disk, so they save for this device in every scope.
  const updateSettings = useUpdatePrimarySettings();
  const updateDefaultProfile = useUpdateScopedSettings();
  const { scope } = useSettingsScope();
  // The default profile is a device preference, which a project cannot override.
  const defaultProfileReadOnly = scope.kind === "project" || scope.kind === "checkout";
  const { environments, isReady: environmentsReady } = useEnvironments();
  const primaryEnvironment = usePrimaryEnvironment();
  // Cookie import runs on this desktop, whose policy the primary environment reports.
  const messages = useMessages();
  const cookieImportDenial = managedCapabilityDenial(
    usePrimaryManagedPolicy(),
    "browserCookieImport",
    messages,
  );
  const [sources, setSources] = useState<ReadonlyArray<BrowserImportSource> | null>(null);
  const [importSession, setImportSession] = useState<{
    readonly source: BrowserImportSource;
    readonly environmentId: EnvironmentId;
    readonly environmentName: string;
  } | null>(null);
  const [profilePendingRemoval, setProfilePendingRemoval] = useState<BrowserProfile | null>(null);
  const [profilePendingClear, setProfilePendingClear] = useState<BrowserProfile | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const nameFieldRef = useRef<HTMLInputElement>(null);
  const [profileRemovalError, setProfileRemovalError] = useState<string | null>(null);
  const [profileRemovalInFlight, setProfileRemovalInFlight] = useState(false);
  const serverConfigs = useServerConfigs();
  const runClearServerProfile = useAtomCommand(previewEnvironment.clearProfile, {
    reportFailure: false,
  });
  const serverProfileData: ServerProfileData = {
    environmentIds: environments
      .map((environment) => environment.environmentId)
      .filter(
        (environmentId) =>
          serverConfigs.get(environmentId)?.environment.capabilities.serverBrowser === true,
      ),
    clear: async (environmentId, profileId) => {
      const result = await runClearServerProfile({ environmentId, input: { profileId } });
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    },
  };
  const removalAvailable = browserProfileRemovalAvailable(
    previewBridge !== null,
    environmentsReady,
    environments.length,
    serverProfileData.environmentIds.length,
  );
  const importInFlightRef = useRef(false);
  const [importInFlight, setImportInFlight] = useState(false);
  const profileWritesDisabled = disabled || !settingsHydrated;

  const profiles = resolveBrowserProfiles(userProfiles);
  const listedProfiles = profiles.filter((profile) => profile.kind !== "incognito");
  const resolvedDefaultId =
    findBrowserProfile(listedProfiles, defaultProfileId)?.id ?? DEFAULT_BROWSER_PROFILE_ID;

  const createProfile = (baseName: string) => {
    if (!settingsHydrated || importInFlightRef.current) return undefined;
    const currentProfiles = getClientSettings().browserProfiles;
    // Check live settings; repeated clicks before render can bypass the disabled control.
    if (currentProfiles.length >= BROWSER_PROFILE_MAX_COUNT) return undefined;
    const resolvedProfiles = resolveBrowserProfiles(currentProfiles);
    const taken = new Set(resolvedProfiles.map((profile) => profile.name));
    let name = baseName;
    for (let index = 2; taken.has(name); index += 1) name = `${baseName} ${index}`;
    const profile = { id: `profile-${randomUUID()}`, name, kind: "persistent" as const };
    updateSettings({ browserProfiles: [...currentProfiles, profile] });
    return profile;
  };

  const renameProfile = (id: string, next: string) => {
    if (!settingsHydrated || importInFlightRef.current) return;
    const name = next.trim().slice(0, BROWSER_PROFILE_NAME_MAX_LENGTH);
    if (name === "") return;
    const currentProfiles = getClientSettings().browserProfiles;
    updateSettings({
      browserProfiles: currentProfiles.map((profile) =>
        profile.id === id ? { ...profile, name } : profile,
      ),
    });
  };

  const clearProfileData = (id: string, name: string) => {
    if (!settingsHydrated || importInFlightRef.current) return;
    if (!removalAvailable) {
      toastManager.add({
        type: "error",
        title: gt`Could not clear ${{ name }}'s data`,
        description: gt`You're not connected to a server yet.`,
      });
      return;
    }
    void clearBrowserProfileData(
      previewBridge,
      environments.map((environment) => environment.environmentId),
      id,
      serverProfileData,
    )
      .then(() => {
        toastManager.add({
          type: "success",
          title: gt`Cleared ${{ name }}'s cookies and cache`,
        });
      })
      .catch(() => {
        toastManager.add({ type: "error", title: gt`Could not clear ${{ name }}'s data` });
      });
  };

  const removeProfile = async (id: string) => {
    if (!settingsHydrated || importInFlightRef.current) return;
    if (!removalAvailable) {
      setProfileRemovalError(gt`Connect to an environment before removing this profile.`);
      return;
    }
    setProfileRemovalError(null);
    setProfileRemovalInFlight(true);
    try {
      await clearBrowserProfileData(
        previewBridge,
        environmentsReady ? environments.map((environment) => environment.environmentId) : [],
        id,
        serverProfileData,
      );
    } catch {
      setProfileRemovalError(gt`Profile data could not be deleted. Try again.`);
      setProfileRemovalInFlight(false);
      return;
    }
    const currentSettings = getClientSettings();
    updateSettings({
      browserProfiles: currentSettings.browserProfiles.filter((profile) => profile.id !== id),
      ...(currentSettings.browserDefaultProfileId === id
        ? { browserDefaultProfileId: DEFAULT_BROWSER_PROFILE_ID }
        : {}),
    });
    setProfileRemovalInFlight(false);
    setProfilePendingRemoval(null);
  };

  const importableSources = (sources ?? []).filter(
    (source) =>
      source.unavailable !== "notInstalled" && source.unavailable !== "unsupportedPlatform",
  );

  const loadSources = () => {
    if (!previewBridge) return;
    void previewBridge
      .listBrowserImportSources()
      .then(setSources)
      .catch(() => setSources((previous) => previous ?? []));
  };

  const runWizardImport = async (
    source: BrowserImportSource,
    environmentId: EnvironmentId,
    input: { readonly sourceProfileDirectory: string; readonly target: WizardTarget },
  ): Promise<ImportOutcome> => {
    if (!previewBridge) return { kind: "blocked", reason: "sessionUnavailable" };
    if (!settingsHydrated) return { kind: "blocked", reason: "sessionUnavailable" };
    if (
      input.target.kind === "existing" &&
      !resolveBrowserProfiles(getClientSettings().browserProfiles).some(
        (profile) => profile.id === input.target.profileId,
      )
    ) {
      return { kind: "blocked", reason: "readFailed" };
    }
    if (importInFlightRef.current) return { kind: "blocked", reason: "readFailed" };
    importInFlightRef.current = true;
    setImportInFlight(true);
    return importBrowserCookiesIntoTarget(previewBridge, source, environmentId, input).finally(
      () => {
        importInFlightRef.current = false;
        setImportInFlight(false);
      },
    );
  };

  const refreshImportSource = async (
    sourceId: BrowserImportSource["id"],
  ): Promise<BrowserImportSource | undefined> => {
    if (!previewBridge) return undefined;
    try {
      const latest = await previewBridge.listBrowserImportSources();
      setSources(latest);
      return latest.find((source) => source.id === sourceId);
    } catch {
      return undefined;
    }
  };

  const atProfileLimit = userProfiles.length >= BROWSER_PROFILE_MAX_COUNT;
  const locked = profileWritesDisabled || importInFlight;

  return (
    <SettingsSection
      id="browser"
      title={gt`Profiles`}
      description={gt`Profiles keep cookies and logins apart. Incognito data is cleared when the app closes.`}
      headerAction={
        <Menu onOpenChange={(open) => open && loadSources()}>
          <MenuTrigger
            render={
              <Button
                size="sm"
                variant="outline"
                disabled={locked}
                aria-describedby={desktopOnlyNote(disabled)}
              />
            }
          >
            <PlusIcon />
            <T>Add profile</T>
          </MenuTrigger>
          <MenuPopup align="end" finalFocus={() => nameFieldRef.current ?? true}>
            <MenuItem
              disabled={!settingsHydrated || atProfileLimit}
              onClick={() => {
                const created = createProfile(gt`New profile`);
                if (created) setRenamingId(created.id);
              }}
            >
              <T>Blank profile</T>
            </MenuItem>
            {atProfileLimit ? (
              <MenuItem disabled>
                <T>You&rsquo;ve reached the profile limit</T>
              </MenuItem>
            ) : null}
            <MenuSeparator />
            <MenuGroup>
              <MenuGroupLabel>
                <T>Import from</T>
              </MenuGroupLabel>
              {cookieImportDenial !== undefined ? (
                <MenuItem disabled>{cookieImportDenial}</MenuItem>
              ) : sources === null ? (
                <MenuItem disabled>
                  <T>Looking for browsers…</T>
                </MenuItem>
              ) : importableSources.length === 0 ? (
                <MenuItem disabled>
                  <T>No supported browsers found</T>
                </MenuItem>
              ) : (
                <>
                  {importableSources.map((source) => (
                    <MenuItem
                      key={source.id}
                      disabled={!settingsHydrated || primaryEnvironment == null}
                      onClick={() => {
                        if (!settingsHydrated || primaryEnvironment == null) return;
                        setImportSession({
                          source,
                          environmentId: primaryEnvironment.environmentId,
                          environmentName: resolveEnvironmentOptionLabel(
                            {
                              isPrimary: true,
                              environmentId: primaryEnvironment.environmentId,
                              runtimeLabel: primaryEnvironment.label,
                            },
                            messages,
                          ),
                        });
                      }}
                    >
                      {source.name}
                    </MenuItem>
                  ))}
                  {primaryEnvironment == null ? (
                    <MenuItem disabled>
                      <T>Connect to an environment to import cookies</T>
                    </MenuItem>
                  ) : null}
                </>
              )}
            </MenuGroup>
          </MenuPopup>
        </Menu>
      }
    >
      <SettingsSearchTarget
        id={searchableSetting("browser-profiles").id}
        className="mh-set-group mh-set-browser-profiles"
        data-divided=""
      >
        {listedProfiles.map((profile) => {
          const builtIn = isBuiltInBrowserProfileId(profile.id);
          const isDefault = profile.id === resolvedDefaultId;
          const optionsId = `browser-profile-options-${profile.id}`;
          const stopRenaming = () =>
            setRenamingId((current) => (current === profile.id ? null : current));
          return (
            <div key={profile.id} className="mh-set-item">
              <span className="mh-set-item-body">
                {renamingId === profile.id && !locked ? (
                  <ProfileNameField
                    name={profile.name}
                    inputRef={nameFieldRef}
                    returnFocusId={optionsId}
                    onRename={(next) => renameProfile(profile.id, next)}
                    onClose={stopRenaming}
                  />
                ) : (
                  <span className="mh-set-item-title">
                    <span dir="auto" className="min-w-0 wrap-anywhere">
                      {profile.name}
                    </span>
                  </span>
                )}
              </span>
              <span className="mh-set-item-end">
                {isDefault ? <T>Default for new tabs</T> : null}
                <Menu>
                  <MenuTrigger
                    render={
                      <Button
                        id={optionsId}
                        size="icon-sm"
                        variant="ghost-muted"
                        disabled={locked}
                        aria-label={gt`${{ name: profile.name }} options`}
                        aria-describedby={desktopOnlyNote(disabled)}
                      />
                    }
                  >
                    <MoreVertical />
                  </MenuTrigger>
                  <MenuPopup align="end" finalFocus={() => nameFieldRef.current ?? true}>
                    <MenuItem
                      disabled={!settingsHydrated || isDefault || defaultProfileReadOnly}
                      onClick={() => {
                        if (settingsHydrated) {
                          updateDefaultProfile({ browserDefaultProfileId: profile.id });
                        }
                      }}
                    >
                      <T>Set as default</T>
                    </MenuItem>
                    {builtIn ? null : (
                      <MenuItem
                        disabled={!settingsHydrated}
                        onClick={() => setRenamingId(profile.id)}
                      >
                        <T>Rename</T>
                      </MenuItem>
                    )}
                    <MenuItem
                      disabled={!settingsHydrated || !removalAvailable}
                      onClick={() => {
                        if (serverProfileData.environmentIds.length > 0) {
                          setProfilePendingClear(profile);
                        } else clearProfileData(profile.id, profile.name);
                      }}
                    >
                      <T>Clear cookies and cache</T>
                    </MenuItem>
                    {builtIn ? null : (
                      <MenuItem
                        variant="destructive"
                        disabled={!settingsHydrated || !removalAvailable}
                        onClick={() => {
                          if (settingsHydrated) setProfilePendingRemoval(profile);
                        }}
                      >
                        <T>Remove profile and data</T>
                      </MenuItem>
                    )}
                    {!removalAvailable ? (
                      <>
                        <MenuSeparator />
                        <MenuItem disabled>
                          {environmentsReady
                            ? gt`Connect to an environment to clear profile data`
                            : gt`Checking environments…`}
                        </MenuItem>
                      </>
                    ) : null}
                  </MenuPopup>
                </Menu>
              </span>
            </div>
          );
        })}
      </SettingsSearchTarget>
      <AlertDialog
        open={profilePendingRemoval !== null}
        onOpenChange={(open) => {
          if (!open && !profileRemovalInFlight) {
            setProfilePendingRemoval(null);
            setProfileRemovalError(null);
          }
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>
                Remove “<Var>{profilePendingRemoval?.name}</Var>”?
              </T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                Its cookies and logins are deleted. Desktop tabs already open in this profile stay
                open until you close them; server browser tabs close now.
              </T>
            </AlertDialogDescription>
            {profileRemovalError ? (
              <p role="alert" className="text-sm text-bad">
                {profileRemovalError}
              </p>
            ) : null}
            {!removalAvailable ? (
              <p className="text-sm text-muted-foreground">
                <T>Connect to an environment to remove this profile and its data.</T>
              </p>
            ) : null}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              disabled={profileRemovalInFlight}
              render={<Button variant="outline" disabled={profileRemovalInFlight} />}
            >
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={profileRemovalInFlight || !settingsHydrated || !removalAvailable}
              onClick={() => {
                if (profilePendingRemoval && settingsHydrated && removalAvailable) {
                  void removeProfile(profilePendingRemoval.id);
                }
              }}
            >
              {profileRemovalInFlight ? gt`Removing…` : gt`Remove profile and data`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
      <AlertDialog
        open={profilePendingClear !== null}
        onOpenChange={(open) => {
          if (!open) setProfilePendingClear(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>
                Clear cookies and cache for “<Var>{profilePendingClear?.name}</Var>”?
              </T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                You are signed out of its sites. Server browser tabs open in this profile close now.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                if (profilePendingClear)
                  clearProfileData(profilePendingClear.id, profilePendingClear.name);
                setProfilePendingClear(null);
              }}
            >
              <T>Clear cookies and cache</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
      {importSession ? (
        <BrowserImportWizard
          source={importSession.source}
          destinationEnvironmentName={importSession.environmentName}
          targetProfiles={listedProfiles.map((profile) => ({ id: profile.id, name: profile.name }))}
          canCreateProfile={settingsHydrated && !atProfileLimit}
          onImport={(input) =>
            runWizardImport(importSession.source, importSession.environmentId, input)
          }
          onRefreshSource={() => refreshImportSource(importSession.source.id)}
          onCheckFullDiskAccess={
            window.desktopBridge
              ? () => window.desktopBridge!.checkSystemPermission("full-disk-access")
              : undefined
          }
          onOpenFullDiskAccessSettings={async () => {
            await readLocalApi()
              ?.shell.openSystemSettings("full-disk-access")
              .catch(() => {
                toastManager.add({
                  type: "error",
                  title: gt`Could not open System Settings`,
                  description: gt`Open Privacy & Security → Full Disk Access manually.`,
                });
              });
          }}
          onClose={() => setImportSession(null)}
        />
      ) : null}
    </SettingsSection>
  );
}

export function BrowserSettingsPanel() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const desktopOnly = !isElectron;

  return (
    <SettingsPageContainer>
      {desktopOnly ? (
        <p id={DESKTOP_ONLY_NOTE_ID} className="mh-set-hint mh-set-browser-where">
          <InfoIcon aria-hidden />
          <T>
            In a web browser you can change site previews, agent access and the search engine. The
            other settings here are only available in the desktop app.
          </T>
        </p>
      ) : null}
      {/* Not desktop-only: finished sites also open in server-run browser tabs. */}
      <SettingsSection id="browser-site-preview" title={gt`Site previews`}>
        <OpenReadySiteSetting />
        <PreviewPositionSetting />
      </SettingsSection>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" render={<Link to="/settings/snap-shot" />}>
          <T>SnapShots</T>
        </Button>
        <Button size="sm" variant="outline" render={<Link to="/settings/tools" />}>
          <T>Tools &amp; MCP</T>
        </Button>
      </div>
      <SettingsSection id="browser-agent-access" title={gt`Agent access`}>
        <AgentBrowserAccessSetting />
        <BrowserAutoShowFloatingPreviewSetting disabled={desktopOnly} />
      </SettingsSection>
      <BrowserProfilesSetting disabled={desktopOnly} />
      <SettingsSection id="browser-links" title={gt`Opening links and search`}>
        <BrowserLinkTargetSetting disabled={desktopOnly} />
        {/* Not desktop-only: web clients search from server-run browser tabs too. */}
        <BrowserSearchEngineSetting />
      </SettingsSection>
      <SettingsSection id="browser-recordings" title={gt`Recordings`}>
        <BrowserRecordingInputSettings disabled={desktopOnly} />
        <BrowserRecordingFrameRateSetting disabled={desktopOnly} />
      </SettingsSection>
      <SettingsSection id="browser-new-tabs" title={gt`New tabs`} hideTitle>
        <AdvancedSettings
          targetIds={[
            searchableSetting("browser-default-viewport").id,
            searchableSetting("browser-default-zoom").id,
            searchableSetting("browser-default-appearance").id,
          ]}
        >
          <BrowserViewportSetting disabled={desktopOnly} />
          <BrowserZoomSetting disabled={desktopOnly} />
          <BrowserAppearanceSetting disabled={desktopOnly} />
        </AdvancedSettings>
      </SettingsSection>
    </SettingsPageContainer>
  );
}

export function DevicesSettingsPanel() {
  return (
    <SettingsPageContainer>
      <DeviceIntegrationSettings />
    </SettingsPageContainer>
  );
}
