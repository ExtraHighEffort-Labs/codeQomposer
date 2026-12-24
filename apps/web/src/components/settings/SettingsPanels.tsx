import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { useAtomValue } from "@effect/atom-react";
import { NotificationSettings } from "./NotificationSettings";
import { WebPushSettings } from "./WebPushSettings";
import { PrivacyFacts } from "./BetaPrivacy";
import { BetaSupport } from "./BetaSupport";
import {
  BellIcon,
  ClockIcon,
  FoldersIcon,
  MonitorIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  StethoscopeIcon,
  HardDriveIcon,
  FlaskConicalIcon,
  MoonIcon,
  LockKeyholeIcon,
  LifeBuoyIcon,
} from "lucide-react";
import { msg, T, useGT, useMessages, plural, part, type Msg } from "gt-react";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useRef, useState } from "react";
import { TelemetrySettings } from "./TelemetrySettings";
import { SidebarNavigationSettings } from "./SidebarNavigationSettings";
import { useHiddenNavigationEntries } from "../../hooks/useHiddenNavigationEntries";
import {
  DEFAULT_RESIZE_IMAGE_ATTACHMENTS,
  useResizeImageAttachments,
} from "../../hooks/useResizeImageAttachments";
import {
  AgentFeedbackMode,
  type DesktopUpdateChannel,
  type ServerSettings,
  type SidebarProjectGroupingMode,
  type ClientSettings,
} from "@t3tools/contracts";
import {
  DEFAULT_UNIFIED_SETTINGS,
  type DiffLayout,
  type QuitConfirmationMode,
  SidebarProjectSortOrder,
  ScreenReaderAnnouncements,
  ToolCallVisibility,
} from "@t3tools/contracts/settings";
import {
  managedUpdatesDenial,
  managedUpdatesMessage,
} from "@t3tools/client-runtime/contract-labels";
import { desktopUpdateChannelOf, desktopDownloadPage } from "@t3tools/shared/cliRelease";
import { myHarnessVersionName } from "@t3tools/shared/releaseResource";
import { resolvePastedPath } from "@t3tools/shared/path";
import {
  APP_VERSION,
  DESKTOP_DOWNLOAD_URL,
  HOSTED_APP_CHANNEL,
  HOSTED_APP_CHANNEL_LABEL,
} from "../../branding";
import { AboutHelp, AboutReleases } from "./AboutReleases";
import { AboutVersionTitle } from "./AboutVersionTitle";
import { CliCommandSettingsRow } from "./CliCommandSettingsRow";
import {
  canCheckForUpdate,
  getDesktopUpdateButtonTooltip,
  getDesktopUpdateDisabledReason,
  isDesktopUpdateButtonDisabled,
  manualUpdateGuidance,
  resolveDesktopUpdateButtonAction,
} from "../../components/desktopUpdate.logic";
import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { isElectron } from "../../env";
import { buildHostedChannelSelectionUrl, type HostedAppChannel } from "../../hostedPairing";
import { useReopenLastWorkspacePreference } from "../../lastWorkspace";
import {
  readAppearanceModePreference,
  readThemeHalves,
  readThemePreference,
  useTheme,
} from "../../hooks/useTheme";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";
import { useSettingsScope } from "./SettingsScopeContext";
import { ProjectLocationPreview } from "../ProjectFolderPicker";
import { localSidebarRowLayoutSetAt } from "../../hooks/useDefaultTheme";
import { ProjectDefaultsSettings } from "./ProjectDefaultsSettings";
import { SnoozePresetsRow } from "./SnoozePresetsSettings";
import { useDesktopUpdateState } from "../../state/desktopUpdate";
import { usePrimaryManagedPolicy } from "../../state/managedPolicy";
import { ensureLocalApi, readLocalApi } from "../../localApi";
import { isMacPlatform } from "../../lib/utils";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { ScopedSwitch } from "./ScopedSwitch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  isProjectGroupingEnabled,
  projectGroupingModeFromToggle,
  readLastEnabledProjectGroupingMode,
  rememberEnabledProjectGroupingMode,
} from "./SettingsPanels.logic";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSearchTarget,
  SettingsSection,
} from "./settingsLayout";
import { ProjectFoldersRow } from "./ProjectFoldersSetting";
import { useSettingsFrame } from "./SettingsFrameContext";
import { SettingsChoiceItem } from "./SettingsChoiceItem";
import { SettingsScopeNotice } from "./SettingsScopeNotice";
import { generalDeviceRestore } from "./GeneralDeviceRestore.logic";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsLinkItem } from "./SettingsLinkItem";
import {
  SETTINGS_SECTION_LABELS,
  type SettingsSearchItemId,
  useSearchableSetting,
} from "./settingsSearch";
import {
  useHasSecretProvidersEnvironment,
  useHasTelemetryReceiver,
} from "./useAvailableSettingsSearchItems";
import { nativeLanguageName } from "@t3tools/client-runtime/locales";
import { DEFAULT_LOCALE } from "../../i18n/locales";
import {
  BackgroundActivityAdvanced,
  BackgroundActivitySettingsRow,
} from "./BackgroundActivitySettings";
import { NOTIFICATION_MODE_LABELS } from "../../threadNotifications";
import { useUpdatePrimarySettings } from "../../hooks/useSettings";
import { AdvancedSettings, PreferenceSection } from "./AdvancedSettings";
import { AutoSettleDaysInput } from "./AutoSettleDaysInput";
import { PullRequestLinksOpenInAppSetting } from "./IntegrationsSettings";
import { StorageCleanupSections } from "./StorageSettings";
import { UpdateTrackSwitchDialog } from "./UpdateTrackSwitchDialog";
import { environmentIdsKey } from "~/state/environmentAtomList";
import { environmentSessionStatesAtom } from "~/state/session";
import { useCheckProviderUpdates } from "../ProviderUpdatesAction";
import { canUpdateServer } from "../ServerUpdateAction";
import { confirmAndInstallLocalUpdate, downloadLocalUpdate } from "../sidebar/SidebarUpdatePill";
import { useUpdateEverythingRun } from "../sidebar/updateEverythingRun";
import { awaitsTrackSwitch, channelSwitchLabel } from "../sidebar/updateEverything.logic";
import { isHostedByThisApp } from "../sidebar/useUpdateEverything";

const APP_VERSION_NAME = myHarnessVersionName(APP_VERSION);

const SIDEBAR_PROJECT_SORT_ORDER_LABELS: Record<SidebarProjectSortOrder, string> = {
  updated_at: msg("Last user message"),
  created_at: msg("Created at"),
  manual: msg("Manual"),
};

const TIMESTAMP_FORMAT_LABELS = {
  locale: msg("System default"),
  "12-hour": msg("12-hour"),
  "24-hour": msg("24-hour"),
};

const DIFF_LAYOUT_LABELS: Record<DiffLayout, string | Msg> = {
  stacked: msg({ context: "diff layout" })`Stacked`,
  split: msg({ context: "diff layout" })`Split`,
};

const QUIT_CONFIRMATION_MODE_LABELS: Record<QuitConfirmationMode, string> = {
  direct: msg("Direct"),
  hold: msg("Hold"),
  "double-click": msg("Double press"),
};

const QUIT_CONFIRMATION_MODE_NOTES: Record<QuitConfirmationMode, string> = {
  direct: msg("Quits on the first press."),
  hold: msg("Quits when you keep the shortcut down, or press it twice quickly."),
  "double-click": msg("Quits on the second of two quick presses."),
};

type SwitchField<Settings> = {
  [Key in keyof Settings]-?: Settings[Key] extends boolean ? Key : never;
}[keyof Settings];

/** A switch saved with this app. */
function SwitchRow({
  id,
  field,
  description,
  disabled = false,
}: {
  readonly id: SettingsSearchItemId;
  readonly field: SwitchField<ClientSettings>;
  readonly description: ReactNode;
  readonly disabled?: boolean;
}) {
  const gt = useGT();
  const setting = useSearchableSetting()(id);
  const settings = useScopedSettings();
  const updateSettings = useUpdatePrimarySettings();
  return (
    <SettingsRow
      {...setting}
      description={description}
      resetAction={
        settings[field] === DEFAULT_UNIFIED_SETTINGS[field] ? null : (
          <SettingResetButton
            ariaLabel={gt`Reset ${{ title: setting.title }} to default`}
            tooltip={DEFAULT_UNIFIED_SETTINGS[field] ? gt`Reset to On` : gt`Reset to Off`}
            onClick={() => updateSettings({ [field]: DEFAULT_UNIFIED_SETTINGS[field] })}
          />
        )
      }
      control={
        <Switch
          checked={settings[field]}
          disabled={disabled}
          onCheckedChange={(checked) => updateSettings({ [field]: Boolean(checked) })}
          aria-label={setting.title}
        />
      }
    />
  );
}

/** A switch saved on the selected environments, or on a project where that is possible. */
function ScopedSwitchRow({
  id,
  field,
  description,
  status,
  disabled = false,
}: {
  readonly id: SettingsSearchItemId;
  readonly field: SwitchField<ServerSettings>;
  readonly description: ReactNode;
  readonly status?: ReactNode;
  readonly disabled?: boolean;
}) {
  const gt = useGT();
  const setting = useSearchableSetting()(id);
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      serverScoped
      settingKeys={[field]}
      {...setting}
      description={description}
      status={status}
      resetAction={
        disabled || settings[field] === DEFAULT_UNIFIED_SETTINGS[field] ? null : (
          <SettingResetButton
            ariaLabel={gt`Reset ${{ title: setting.title }} to default`}
            tooltip={DEFAULT_UNIFIED_SETTINGS[field] ? gt`Reset to On` : gt`Reset to Off`}
            onClick={() => updateSettings({ [field]: DEFAULT_UNIFIED_SETTINGS[field] })}
          />
        )
      }
      control={
        <ScopedSwitch
          settingKeys={[field]}
          checked={settings[field]}
          disabled={disabled}
          onCheckedChange={(checked) => updateSettings({ [field]: Boolean(checked) })}
          aria-label={setting.title}
        />
      }
    />
  );
}

/** One of a few choices, saved with this app. A choice says what it does where its name does not. */
function ChoiceRow<Value extends string>({
  id,
  description,
  value,
  initial,
  changed,
  choices,
  sample,
  onChange,
}: {
  readonly id: SettingsSearchItemId;
  readonly description: ReactNode;
  readonly value: Value;
  readonly initial: Value;
  readonly changed?: boolean;
  readonly choices: ReadonlyArray<{
    readonly value: Value;
    readonly label: string;
    readonly note?: string;
  }>;
  readonly sample?: ReactNode;
  readonly onChange: (value: Value) => void;
}) {
  const gt = useGT();
  const setting = useSearchableSetting()(id);
  return (
    <SettingsRow
      {...setting}
      description={description}
      resetAction={
        (changed ?? value !== initial) ? (
          <SettingResetButton
            ariaLabel={gt`Reset ${{ title: setting.title }} to default`}
            tooltip={gt`Reset to ${{ value: choices.find((choice) => choice.value === initial)?.label ?? initial }}`}
            onClick={() => onChange(initial)}
          />
        ) : null
      }
      control={
        <Select
          value={value}
          onValueChange={(next) => {
            const choice = choices.find((candidate) => candidate.value === next);
            if (choice) onChange(choice.value);
          }}
        >
          <SelectTrigger size="sm" aria-label={setting.title}>
            {sample}
            <SelectValue>{choices.find((choice) => choice.value === value)?.label}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {choices.map((choice) => (
              <SettingsChoiceItem key={choice.value} {...choice} />
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

function UpdateChannelSettings() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const messages = useMessages();
  const updateState = useDesktopUpdateState();
  const [switchChannel, setSwitchChannel] = useState<DesktopUpdateChannel | null>(null);
  const [isUpdateActionPending, setIsUpdateActionPending] = useState(false);
  const { environments } = useEnvironments();
  const sessionStates = useAtomValue(
    environmentSessionStatesAtom(
      environmentIdsKey(environments.map(({ environmentId }) => environmentId)),
    ),
  );
  // A second run would replace the first run's progress and local download.
  const updateRun = useUpdateEverythingRun();
  const checkProviderUpdates = useCheckProviderUpdates();

  const hasDesktopBridge = typeof window !== "undefined" && Boolean(window.desktopBridge);
  const selectedUpdateChannel = updateState?.channel ?? "latest";
  // The desktop updates this machine, whose policy the primary environment reports.
  const primaryPolicy = usePrimaryManagedPolicy();
  const updatesDenial = hasDesktopBridge
    ? managedUpdatesDenial(primaryPolicy, messages)
    : undefined;
  const nightlyDeniedBy =
    hasDesktopBridge && primaryPolicy?.limits?.updates?.allowNightly === false
      ? primaryPolicy.organization
      : undefined;
  const selectedHostedAppChannel = hasDesktopBridge ? null : HOSTED_APP_CHANNEL;
  // A switch that failed part way leaves this app or a server on the other track.
  // With its updater off, a switch cannot move this app, so it is not counted.
  const appOffTrack =
    updateState?.enabled !== false && desktopUpdateChannelOf(APP_VERSION) !== selectedUpdateChannel;
  const unswitchedMachines =
    (appOffTrack ? 1 : 0) +
    environments.filter(
      (environment, index) =>
        environment.connection.phase === "connected" &&
        canUpdateServer(sessionStates[index]!) &&
        awaitsTrackSwitch(
          {
            serverConfig: environment.serverConfig,
            hostedByThisApp: isHostedByThisApp(environment),
          },
          selectedUpdateChannel,
          messages,
        ),
    ).length;

  const handleButtonClick = async () => {
    const bridge = window.desktopBridge;
    if (!bridge) return;

    const action = updateState ? resolveDesktopUpdateButtonAction(updateState) : "none";

    if (action === "download") {
      void downloadLocalUpdate(bridge, { notifyDownloaded: false });
      return;
    }

    if (action === "install" && updateState) {
      if (isUpdateActionPending) return;
      setIsUpdateActionPending(true);
      void confirmAndInstallLocalUpdate(bridge, updateState).finally(() =>
        setIsUpdateActionPending(false),
      );
      return;
    }

    if (typeof bridge.checkForUpdate !== "function") return;
    void checkProviderUpdates();
    void bridge
      .checkForUpdate()
      .then((result) => {
        if (!result.checked) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Could not check for updates`,
              description:
                updatesDenial ??
                result.state.message ??
                gt`Automatic updates are not available in this build.`,
            }),
          );
        }
      })
      .catch((error: unknown) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not check for updates`,
            description:
              error instanceof Error
                ? (thrownErrorMessage(error, messages) ?? error.message)
                : gt`Update check failed.`,
          }),
        );
      });
  };

  const action = updateState ? resolveDesktopUpdateButtonAction(updateState) : "none";
  const disabledReason = getDesktopUpdateDisabledReason(updateState, updatesDenial, messages);
  const buttonTooltip =
    action === "none" && disabledReason !== null
      ? null
      : updateState
        ? getDesktopUpdateButtonTooltip(updateState, messages)
        : null;
  const buttonDisabled =
    action === "none"
      ? !canCheckForUpdate(updateState)
      : isDesktopUpdateButtonDisabled(updateState);

  const actionLabel: Record<string, string> = { download: gt`Download`, install: gt`Install` };
  const statusLabel: Record<string, string> = {
    checking: gt`Checking…`,
    downloading: gt`Downloading…`,
    // Off its track, "up to date" only means no switch is pending; Review moves it.
    ...(appOffTrack ? {} : { "up-to-date": gt`Up to date` }),
  };
  const buttonLabel =
    actionLabel[action] ?? statusLabel[updateState?.status ?? ""] ?? gt`Check for updates`;
  const description =
    updateState?.status === "manual" && updateState.availableVersion && !updatesDenial ? (
      <>
        {gt`Update ${{ version: updateState.availableVersion }} available`}.{" "}
        {messages(manualUpdateGuidance)}{" "}
        <Button
          size="xs"
          variant="link"
          onClick={() =>
            void ensureLocalApi().shell.openExternal(desktopDownloadPage(updateState.channel))
          }
        >
          <T>Open downloads</T>
        </Button>
      </>
    ) : updateState?.enabled === false && disabledReason === null ? (
      messages(manualUpdateGuidance)
    ) : action === "download" || action === "install" ? (
      gt`Update available.`
    ) : (
      (disabledReason ?? gt`Looks for a newer release of this app.`)
    );

  return (
    <>
      <SettingsRow
        title={gt`App updates`}
        description={description}
        managed={updatesDenial}
        control={
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="sm"
                  variant="outline"
                  disabled={buttonDisabled || isUpdateActionPending}
                  onClick={handleButtonClick}
                >
                  {buttonLabel}
                </Button>
              }
            />
            {buttonTooltip ? <TooltipPopup>{buttonTooltip}</TooltipPopup> : null}
          </Tooltip>
        }
      />
      {hasDesktopBridge ? (
        <SettingsRow
          {...setting("update-track")}
          description={
            nightlyDeniedBy !== undefined ? (
              selectedUpdateChannel === "nightly" ? (
                gt`${{ policy: managedUpdatesMessage(nightlyDeniedBy, messages) }} Nightly builds are not available; switch to Stable to keep getting updates.`
              ) : (
                gt`${{ policy: managedUpdatesMessage(nightlyDeniedBy, messages) }} Nightly builds are not available.`
              )
            ) : unswitchedMachines > 0 ? (
              <>
                {gt`${plural(
                  { count: unswitchedMachines },
                  {
                    one: part`${{ count: unswitchedMachines }} machine still runs ${{
                      track: channelSwitchLabel(
                        selectedUpdateChannel === "nightly" ? "latest" : "nightly",
                        messages,
                      ),
                    }}.`,
                    other: part`${{ count: unswitchedMachines }} machines still run ${{
                      track: channelSwitchLabel(
                        selectedUpdateChannel === "nightly" ? "latest" : "nightly",
                        messages,
                      ),
                    }}.`,
                  },
                )}`}{" "}
                {/* The dialog moves what it can and says why it skips the rest. */}
                <Button
                  size="xs"
                  variant="link"
                  disabled={updateRun !== null}
                  onClick={() => setSwitchChannel(selectedUpdateChannel)}
                >
                  <T>Review</T>
                </Button>
              </>
            ) : (
              gt`Switches this app and every connected machine whose database the target release supports.`
            )
          }
          managed={updatesDenial}
          control={
            <Select
              value={selectedUpdateChannel}
              onValueChange={(value) => {
                if (value !== selectedUpdateChannel) {
                  setSwitchChannel(value as DesktopUpdateChannel);
                }
              }}
            >
              <SelectTrigger
                size="sm"
                aria-label={gt`Update track`}
                disabled={switchChannel !== null || updateRun !== null}
              >
                <SelectValue>{channelSwitchLabel(selectedUpdateChannel, messages)}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem hideIndicator value="latest">
                  <T>Stable</T>
                </SelectItem>
                <SelectItem
                  hideIndicator
                  value="nightly"
                  disabled={nightlyDeniedBy !== undefined && selectedUpdateChannel !== "nightly"}
                >
                  <T>Nightly</T>
                </SelectItem>
              </SelectPopup>
            </Select>
          }
        />
      ) : selectedHostedAppChannel ? (
        <SettingsRow
          {...setting("update-track")}
          description={gt`Switches the hosted app release channel.`}
          control={
            <Select
              value={selectedHostedAppChannel}
              onValueChange={(value) => {
                if (value === selectedHostedAppChannel) return;
                window.location.assign(
                  buildHostedChannelSelectionUrl({ channel: value as HostedAppChannel }),
                );
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Update track`}>
                <SelectValue>{HOSTED_APP_CHANNEL_LABEL}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem hideIndicator value="latest">
                  <T>Latest</T>
                </SelectItem>
                <SelectItem hideIndicator value="nightly">
                  <T>Nightly</T>
                </SelectItem>
              </SelectPopup>
            </Select>
          }
        />
      ) : null}
      {hasDesktopBridge ? <CliCommandSettingsRow /> : null}
      {switchChannel === null ? null : (
        <UpdateTrackSwitchDialog channel={switchChannel} onClose={() => setSwitchChannel(null)} />
      )}
    </>
  );
}

function useSettingsRestore(onRestored?: () => void) {
  const setting = useSearchableSetting();
  const gt = useGT();
  const [hiddenNavigationEntries, setHiddenNavigationEntries] = useHiddenNavigationEntries();
  const [resizeImageAttachments, setResizeImageAttachments] = useResizeImageAttachments();
  const {
    theme,
    setTheme,
    followSystem,
    setFollowSystem,
    setThemeHalf,
    clearThemeHalves,
    themeHalves,
  } = useTheme();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const [reopenLastWorkspace, setReopenLastWorkspace] = useReopenLastWorkspacePreference();

  const { ids, patch } = generalDeviceRestore(settings);
  const changedSettingLabels = [
    ...(hiddenNavigationEntries.length > 0 ? [setting("navigation-entries").title] : []),
    ...(theme !== "system" ? [setting("theme").title] : []),
    ...(!followSystem ? [setting("color-scheme").title] : []),
    ...(themeHalves !== null ? [gt`Theme mix`] : []),
    ...(!reopenLastWorkspace ? [setting("reopen-last-workspace").title] : []),
    ...(resizeImageAttachments === DEFAULT_RESIZE_IMAGE_ATTACHMENTS
      ? []
      : [setting("resize-image-attachments").title]),
    ...ids.map((id) => setting(id).title),
  ];

  const restoreDefaults = async () => {
    if (changedSettingLabels.length === 0) return;
    const api = readLocalApi();
    const confirmed = await (api ?? ensureLocalApi()).dialogs.confirm(
      [
        gt`Restore this device's default settings?`,
        gt`This will reset: ${{ settings: changedSettingLabels.join(", ") }}.`,
      ].join("\n"),
      { variant: "destructive" },
    );
    if (!confirmed) return;

    // Reset only dirty theme keys so storage failures cannot block other settings; re-read after confirmation
    // for safe rollback.
    let previousTheme = theme;
    try {
      previousTheme = readThemePreference();
    } catch {}
    const liveHalves = readThemeHalves();
    const needsThemeReset = previousTheme !== "system";
    const needsMixReset = liveHalves !== null;
    const needsFollowSystemReset = readAppearanceModePreference(previousTheme) !== "system";
    const notifyThemeRestoreFailure = () => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not restore theme settings`,
          description: gt`Try again.`,
        }),
      );
    };
    // Restore the base preference before the mix because restoring the base clears the mix.
    const previousHalves = liveHalves;
    const rollbackThemeState = () => {
      if (needsThemeReset) setTheme(previousTheme);
      if (previousHalves?.light) setThemeHalf("light", previousHalves.light);
      if (previousHalves?.dark) setThemeHalf("dark", previousHalves.dark);
    };
    if (needsThemeReset && !setTheme("system")) {
      notifyThemeRestoreFailure();
      return;
    }
    if (needsMixReset && !clearThemeHalves()) {
      rollbackThemeState();
      notifyThemeRestoreFailure();
      return;
    }
    if (needsFollowSystemReset && !setFollowSystem(true)) {
      rollbackThemeState();
      notifyThemeRestoreFailure();
      return;
    }
    if (!reopenLastWorkspace) {
      setReopenLastWorkspace(true);
    }
    if (hiddenNavigationEntries.length > 0) setHiddenNavigationEntries([]);
    setResizeImageAttachments(DEFAULT_RESIZE_IMAGE_ATTACHMENTS);
    if (ids.length > 0) {
      updateSettings({
        ...patch,
        ...("sidebarRowLayout" in patch
          ? { sidebarRowLayoutSetAt: localSidebarRowLayoutSetAt() }
          : {}),
      });
    }
    onRestored?.();
  };

  return {
    changedSettingLabels,
    restoreDefaults,
  };
}

function RestoreDefaultsButton() {
  const { remountPage } = useSettingsFrame();
  const { changedSettingLabels, restoreDefaults } = useSettingsRestore(remountPage);
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={changedSettingLabels.length === 0}
      onClick={() => void restoreDefaults()}
    >
      <T>Restore device defaults</T>
    </Button>
  );
}

const AUTO_SETTLE_DEFAULT_DAYS = DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleAfterDays ?? 7;

export function GeneralSettingsPanel() {
  const gt = useGT();
  const m = useMessages();
  const searchableSetting = useSearchableSetting();
  const grouping = searchableSetting("project-grouping");
  const reopenLastWorkspaceSetting = searchableSetting("reopen-last-workspace");
  const [reopenLastWorkspace, setReopenLastWorkspace] = useReopenLastWorkspacePreference();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const lastEnabledProjectGroupingMode = useRef<SidebarProjectGroupingMode>(
    readLastEnabledProjectGroupingMode(),
  );
  const language = searchableSetting("language");
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const byChannel = HOSTED_APP_CHANNEL !== null && !(isElectron && primaryEnvironmentId !== null);
  const confirmations = [
    settings.confirmThreadUnpin,
    settings.confirmThreadArchive,
    settings.confirmThreadDelete,
    settings.confirmTerminalClose,
  ].filter(Boolean).length;

  return (
    <SettingsPageContainer
      actions={<RestoreDefaultsButton />}
      searchTargetFallbacks={{
        ...(!byChannel ? { "update-track": "app-updates", "cli-command": "app-updates" } : {}),
        ...(!settings.projectFoldersEnabled
          ? { "boring-sidebar-multiline": "boring-sidebar" }
          : {}),
        ...(!isElectron ? { "quit-confirmation": "confirmations" } : {}),
      }}
    >
      <div>
        <PreferenceSection
          id="startup"
          title={gt`Startup`}
          icon={MonitorIcon}
          summary={
            reopenLastWorkspace
              ? gt`Reopen the last workspace on this device`
              : gt`Open Home on this device`
          }
          targetIds={["reopen-last-workspace"]}
          defaultOpen
        >
          <SettingsRow
            {...reopenLastWorkspaceSetting}
            devicePreference
            description={gt`Opens your last valid conversation, draft or project on this device. Falls back safely if that host or workspace is unavailable. Turn off to start on Home.`}
            resetAction={
              reopenLastWorkspace ? null : (
                <SettingResetButton
                  ariaLabel={gt`Reset ${{ title: reopenLastWorkspaceSetting.title }} to default`}
                  tooltip={gt`Reset to On`}
                  onClick={() => setReopenLastWorkspace(true)}
                />
              )
            }
            control={
              <Switch
                checked={reopenLastWorkspace}
                onCheckedChange={(checked) => setReopenLastWorkspace(Boolean(checked))}
                aria-label={reopenLastWorkspaceSetting.title}
              />
            }
          />
        </PreferenceSection>

        <PreferenceSection
          id="notifications"
          title={gt`Notifications`}
          icon={BellIcon}
          summary={gt`${{ mode: m(NOTIFICATION_MODE_LABELS[settings.notificationMode]) }} · In-app notifications ${{ status: settings.inAppNotificationsEnabled ? gt`on` : gt`off` }}`}
          targetIds={[
            "thread-notifications",
            "notifications-only-when-needed",
            "in-app-notifications",
            "host-request-notifications",
            "phone-alerts",
          ]}
        >
          <NotificationSettings />
          <SwitchRow
            id="notifications-only-when-needed"
            field="notificationsOnlyWhenNeeded"
            description={gt`Approvals, questions and failures. Finished turns stay quiet.`}
            disabled={settings.notificationMode === "off"}
          />
          <SwitchRow
            id="in-app-notifications"
            field="inAppNotificationsEnabled"
            description={gt`A message here when another conversation finishes, fails or needs you, while this app has focus.`}
          />
          {isElectron && hasCloudPublicConfig() ? (
            <SwitchRow
              id="host-request-notifications"
              field="hostRequestNotificationsEnabled"
              description={gt`Shows a notification when a machine asks to join. Dismissing or rejecting a request silences new ones for 24 hours.`}
            />
          ) : null}
          <WebPushSettings />
        </PreferenceSection>

        <PreferenceSection
          id="sidebar"
          title={gt`Sidebar`}
          icon={FoldersIcon}
          summary={m(SIDEBAR_PROJECT_SORT_ORDER_LABELS[settings.sidebarProjectSortOrder])}
          targetIds={[
            "project-grouping",
            "project-order",
            "navigation-entries",
            "working-shelf",
            "boring-sidebar",
            "boring-sidebar-multiline",
          ]}
        >
          <ProjectFoldersRow />
          <SettingsRow
            {...grouping}
            description={gt`Shows a repository once when several environments have it.`}
            resetAction={
              settings.sidebarProjectGroupingMode !==
              DEFAULT_UNIFIED_SETTINGS.sidebarProjectGroupingMode ? (
                <SettingResetButton
                  ariaLabel={gt`Reset ${{ title: grouping.title }} to default`}
                  tooltip={
                    isProjectGroupingEnabled(DEFAULT_UNIFIED_SETTINGS.sidebarProjectGroupingMode)
                      ? gt`Reset to On`
                      : gt`Reset to Off`
                  }
                  onClick={() =>
                    updateSettings({
                      sidebarProjectGroupingMode:
                        DEFAULT_UNIFIED_SETTINGS.sidebarProjectGroupingMode,
                    })
                  }
                />
              ) : null
            }
            control={
              <Switch
                checked={isProjectGroupingEnabled(settings.sidebarProjectGroupingMode)}
                onCheckedChange={(checked) => {
                  if (!checked && settings.sidebarProjectGroupingMode !== "separate") {
                    lastEnabledProjectGroupingMode.current = settings.sidebarProjectGroupingMode;
                    rememberEnabledProjectGroupingMode(settings.sidebarProjectGroupingMode);
                  }
                  updateSettings({
                    sidebarProjectGroupingMode: projectGroupingModeFromToggle(
                      checked,
                      lastEnabledProjectGroupingMode.current,
                    ),
                  });
                }}
                aria-label={grouping.title}
              />
            }
          />
          <ChoiceRow
            id="project-order"
            description={gt`How projects are ordered in the project picker and command palette.`}
            value={settings.sidebarProjectSortOrder}
            initial={DEFAULT_UNIFIED_SETTINGS.sidebarProjectSortOrder}
            choices={SidebarProjectSortOrder.literals.map((value) => ({
              value,
              label: m(SIDEBAR_PROJECT_SORT_ORDER_LABELS[value]),
            }))}
            onChange={(value) => updateSettings({ sidebarProjectSortOrder: value })}
          />
          <SidebarNavigationSettings />
          <SwitchRow
            id="working-shelf"
            field="sidebarWorkingShelfEnabled"
            description={gt`Folds working conversations into one section of the inbox. They return to the top when they need you. Project folders have no such section.`}
          />
        </PreferenceSection>

        <PreferenceSection
          id="confirmations"
          title={gt`Confirmations`}
          icon={ShieldCheckIcon}
          summary={gt`${{ count: confirmations }} of 4 conversation and terminal safeguards enabled`}
          targetIds={[
            "unpin-confirmation",
            "archive-confirmation",
            "delete-confirmation",
            "terminal-close-confirmation",
            "quit-confirmation",
          ]}
        >
          <SwitchRow
            id="unpin-confirmation"
            field="confirmThreadUnpin"
            description={gt`Asks before a conversation leaves the pinned section.`}
          />
          <SwitchRow
            id="archive-confirmation"
            field="confirmThreadArchive"
            description={gt`Needs a second click on Archive in the sidebar.`}
          />
          <SwitchRow
            id="delete-confirmation"
            field="confirmThreadDelete"
            description={gt`Asks before a conversation and its history are deleted.`}
          />
          <SwitchRow
            id="terminal-close-confirmation"
            field="confirmTerminalClose"
            description={gt`Asks before a terminal closes and what runs in it stops.`}
          />
          {isElectron ? (
            <ChoiceRow
              id="quit-confirmation"
              description={gt`What pressing the quit shortcut does.`}
              value={settings.confirmQuit}
              initial={DEFAULT_UNIFIED_SETTINGS.confirmQuit}
              choices={(["direct", "hold", "double-click"] as const).map((value) => ({
                value,
                label: m(QUIT_CONFIRMATION_MODE_LABELS[value]),
                note: m(QUIT_CONFIRMATION_MODE_NOTES[value]),
              }))}
              onChange={(value) => updateSettings({ confirmQuit: value })}
            />
          ) : null}
        </PreferenceSection>

        <PreferenceSection
          id="display"
          title={gt`Language and time`}
          icon={ClockIcon}
          summary={gt`${{ language: nativeLanguageName(DEFAULT_LOCALE) }} · ${{ time: m(TIMESTAMP_FORMAT_LABELS[settings.timestampFormat]) }}`}
          targetIds={["language", "time-format"]}
        >
          <SettingsRow {...language} control={nativeLanguageName(DEFAULT_LOCALE)} />
          <ChoiceRow
            id="time-format"
            description={gt`System default follows your browser or operating system.`}
            value={settings.timestampFormat}
            initial={DEFAULT_UNIFIED_SETTINGS.timestampFormat}
            choices={(["locale", "12-hour", "24-hour"] as const).map((value) => ({
              value,
              label: m(TIMESTAMP_FORMAT_LABELS[value]),
            }))}
            onChange={(value) => updateSettings({ timestampFormat: value })}
          />
        </PreferenceSection>

        <PreferenceSection
          id="updates"
          title={gt`Updates`}
          icon={RefreshCwIcon}
          summary={
            APP_VERSION_NAME
              ? gt`App version ${{ version: APP_VERSION_NAME }} · Provider checks and restart preferences`
              : gt`Development build · Provider checks and restart preferences`
          }
          targetIds={["app-updates", "update-track", "cli-command"]}
        >
          <SettingsSearchTarget id="app-updates">
            <AppUpdates byChannel={byChannel} />
          </SettingsSearchTarget>
          <SettingsLinkItem
            to="/settings/maintenance"
            hash="updates"
            title={gt`Updates and restarts`}
            note={gt`Provider checks and conversation recovery, in Advanced.`}
          />
          <SettingsLinkItem
            to="/settings/about"
            hash="app-version"
            title={m(SETTINGS_SECTION_LABELS["/settings/about"])}
            note={gt`Version and release history.`}
            value={APP_VERSION_NAME ?? gt`Development build`}
          />
        </PreferenceSection>
      </div>
    </SettingsPageContainer>
  );
}

const TOOL_CALL_VISIBILITY_LABELS: Record<ToolCallVisibility, string | Msg> = {
  showAll: msg("Show all"),
  hideSuccessful: msg("Hide successful"),
  hideAll: msg("Hide all"),
  zen: msg({ context: "tool call visibility" })`Zen`,
};

const TOOL_CALL_VISIBILITY_NOTES: Record<ToolCallVisibility, string> = {
  showAll: msg("Every command, edit and search."),
  hideSuccessful: msg("Only the ones that failed."),
  hideAll: msg("None of them."),
  zen: msg("Only final answers."),
};

const SCREEN_READER_ANNOUNCEMENTS_LABELS: Record<ScreenReaderAnnouncements, string> = {
  status: msg("Status only"),
  messages: msg("Status and messages"),
  everything: msg("Everything"),
};

const SCREEN_READER_ANNOUNCEMENTS_NOTES: Record<ScreenReaderAnnouncements, string> = {
  status: msg("A turn starting, needing you and ending."),
  messages: msg("Also what the agent writes before its last message."),
  everything: msg("Also each step it takes."),
};

export function ChatSettingsPanel() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const modifier = isMacPlatform(navigator.platform) ? "⌘" : "Ctrl";
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const [resizeImageAttachments, setResizeImageAttachments] = useResizeImageAttachments();
  const resizeImages = setting("resize-image-attachments");

  return (
    <SettingsPageContainer>
      <SettingsSection id="composer" title={gt`Writing`}>
        <ChoiceRow
          id="send-shortcut"
          description={gt`When Enter sends a prompt, and when it starts a new line.`}
          value={settings.sendShortcut}
          initial={DEFAULT_UNIFIED_SETTINGS.sendShortcut}
          choices={[
            { value: "enter", label: "Enter" },
            {
              value: "mod-enter-multiline",
              label: gt`${{ modifierLabel: modifier }} + Enter for multiline prompts`,
            },
            {
              value: "mod-enter",
              label: gt`${{ modifierLabel: modifier }} + Enter always`,
            },
          ]}
          onChange={(value) => updateSettings({ sendShortcut: value })}
        />
        <SwitchRow
          id="composer-rich-text"
          field="composerRichTextEnabled"
          description={gt`Shows Markdown formatted as you type.`}
        />
        <SettingsRow
          {...resizeImages}
          devicePreference
          description={gt`Scales attached images to at most 2000px on the longest edge. Turn off to keep original dimensions up to 10 MB. Some providers reject oversized images in long conversations.`}
          resetAction={
            resizeImageAttachments === DEFAULT_RESIZE_IMAGE_ATTACHMENTS ? null : (
              <SettingResetButton
                ariaLabel={gt`Reset ${{ title: resizeImages.title }} to default`}
                tooltip={gt`Reset to On`}
                onClick={() => setResizeImageAttachments(DEFAULT_RESIZE_IMAGE_ATTACHMENTS)}
              />
            )
          }
          control={
            <Switch
              checked={resizeImageAttachments}
              onCheckedChange={(checked) => setResizeImageAttachments(Boolean(checked))}
              aria-label={resizeImages.title}
            />
          }
        />
        <AdvancedSettings targetIds={[setting("skills-in-slash-menu").id]}>
          <SwitchRow
            id="skills-in-slash-menu"
            field="showSkillsInSlashMenu"
            description={gt`Also lists skills in the / command menu. They always appear when you type $.`}
          />
        </AdvancedSettings>
      </SettingsSection>

      <SettingsSection id="follow-ups" title={gt`Follow-ups`}>
        <ChoiceRow
          id="follow-up-behavior"
          description={
            settings.sendShortcut === "mod-enter-multiline"
              ? gt`For one message, ${{ modifier }} + Enter does the opposite. If the prompt has several lines, it is ${{ modifier }} + Shift + Enter.`
              : settings.sendShortcut === "mod-enter"
                ? gt`For one message, ${{ modifier }} + Shift + Enter does the opposite.`
                : gt`For one message, ${{ modifier }} + Enter does the opposite.`
          }
          value={settings.followUpBehavior}
          initial={DEFAULT_UNIFIED_SETTINGS.followUpBehavior}
          choices={[
            {
              value: "queue",
              label: gt`Queue`,
              note: gt`Waits until the agent finishes its run.`,
            },
            { value: "steer", label: gt`Steer`, note: gt`Goes into the run in progress.` },
          ]}
          onChange={(value) => updateSettings({ followUpBehavior: value })}
        />
      </SettingsSection>

      <SettingsSection id="side-threads" title={gt`Subagents and side chats`}>
        <ChoiceRow
          id="side-thread-open-target"
          description={
            settings.sideThreadOpenTarget === "panel"
              ? gt`Where a click opens a subagent, a side chat or a conversation on a linked environment. ${{ modifier }}-click or middle-click opens it in the main view instead.`
              : gt`Where a click opens a subagent, a side chat or a conversation on a linked environment. ${{ modifier }}-click or middle-click opens it in the side panel instead.`
          }
          value={settings.sideThreadOpenTarget}
          initial={DEFAULT_UNIFIED_SETTINGS.sideThreadOpenTarget}
          choices={[
            { value: "panel", label: gt`Side panel` },
            { value: "main", label: gt`Main view` },
          ]}
          onChange={(value) => updateSettings({ sideThreadOpenTarget: value })}
        />
      </SettingsSection>

      <SettingsSection id="activity" title={gt`In a conversation`}>
        <SwitchRow
          id="open-threads-at-last-user-message"
          field="openThreadsAtLastUserMessage"
          description={gt`Shows your last message at the top with the reply below it, instead of jumping to the end.`}
        />
        <ChoiceRow
          id="tool-call-visibility"
          description={gt`Which commands, edits and searches show. Approvals, questions and errors always do.`}
          value={settings.toolCallVisibility}
          initial={DEFAULT_UNIFIED_SETTINGS.toolCallVisibility}
          choices={ToolCallVisibility.literals.map((value) => ({
            value,
            label: m(TOOL_CALL_VISIBILITY_LABELS[value]),
            note: m(TOOL_CALL_VISIBILITY_NOTES[value]),
          }))}
          onChange={(value) => updateSettings({ toolCallVisibility: value })}
        />
      </SettingsSection>

      <SettingsSection id="screen-reader" title={gt`Screen reader`}>
        <ChoiceRow
          id="screen-reader-announcements"
          description={gt`What a screen reader says about the open conversation.`}
          value={settings.screenReaderAnnouncements}
          initial={DEFAULT_UNIFIED_SETTINGS.screenReaderAnnouncements}
          choices={ScreenReaderAnnouncements.literals.map((value) => ({
            value,
            label: m(SCREEN_READER_ANNOUNCEMENTS_LABELS[value]),
            note: m(SCREEN_READER_ANNOUNCEMENTS_NOTES[value]),
          }))}
          onChange={(value) => updateSettings({ screenReaderAnnouncements: value })}
        />
        <SwitchRow
          id="screen-reader-window-title"
          field="screenReaderWindowTitle"
          description={gt`Starts the window title with the conversation's status and name. Taskbars, shared screens and time trackers see it too.`}
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}

export function DiffsSettingsSections() {
  const m = useMessages();
  const gt = useGT();
  const settings = useScopedSettings();
  const updateSettings = useUpdatePrimarySettings();

  return (
    <>
      <SettingsSection id="diffs" title={gt`Diffs`} description={gt`This device`}>
        <ChoiceRow
          id="diff-layout"
          description={gt`Stacked in one column, or side by side. The switch above a diff changes this too.`}
          value={settings.diffLayout}
          initial={DEFAULT_UNIFIED_SETTINGS.diffLayout}
          choices={(["stacked", "split"] as const).map((value) => ({
            value,
            label: m(DIFF_LAYOUT_LABELS[value]),
          }))}
          onChange={(value) => updateSettings({ diffLayout: value })}
        />
        <ChoiceRow
          id="default-diff-file-state"
          description={gt`How files start in a diff and in a pull request's Code tab.`}
          value={settings.diffFilesCollapsed ? "collapsed" : "expanded"}
          initial={DEFAULT_UNIFIED_SETTINGS.diffFilesCollapsed ? "collapsed" : "expanded"}
          choices={[
            { value: "expanded", label: gt`Expanded` },
            { value: "collapsed", label: gt`Collapsed` },
          ]}
          onChange={(value) => updateSettings({ diffFilesCollapsed: value === "collapsed" })}
        />
        <SwitchRow
          id="hide-whitespace-changes"
          field="diffIgnoreWhitespace"
          description={gt`Leaves out lines where only spacing changed. A diff can still show them.`}
        />
        <ChoiceRow
          id="diff-color-scheme"
          description={gt`Colors for additions and deletions, in diffs and change counts.`}
          value={settings.diffColorScheme}
          initial={DEFAULT_UNIFIED_SETTINGS.diffColorScheme}
          choices={[
            { value: "red-green", label: gt`Red and green` },
            { value: "blue-orange", label: gt`Blue and orange` },
          ]}
          sample={
            <span aria-hidden className="mh-set-general-sample">
              <span className="text-diff-addition-foreground">+24</span>
              <span className="text-diff-deletion-foreground">−8</span>
            </span>
          }
          onChange={(value) => updateSettings({ diffColorScheme: value })}
        />
      </SettingsSection>

      <SettingsSection id="pull-requests" title={gt`Pull requests`} description={gt`This device`}>
        <SwitchRow
          id="proactive-panels"
          field="proactivePanelsEnabled"
          description={gt`Opens active subagents and a linked pull request beside the conversation. Without either, opens Changes once at least 3 files or 50 lines change.`}
        />
        <PullRequestLinksOpenInAppSetting />
      </SettingsSection>
    </>
  );
}

export function ThreadsSettingsPanel() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const inactive = setting("auto-settle-inactive-threads");
  const startsIn = setting("add-project-starts-in");
  const { connectedEnvironments, scope } = useSettingsScope();
  const isProjectScope = scope.kind === "project" || scope.kind === "checkout";
  const hasServerTargets = connectedEnvironments.length > 0;
  const supportsAutoSettlementScope = connectedEnvironments.every(
    (target) => target.serverConfig?.environment.capabilities.threadAutoSettlementScope === true,
  );
  const mixedAddProjectBaseDirectory = useScopedSettingsMixed(["addProjectBaseDirectory"]);

  return (
    <SettingsPageContainer>
      <ProjectDefaultsSettings category="general" />

      {!isProjectScope ? (
        <SettingsSection id="snooze" title={gt`Snooze`}>
          <SnoozePresetsRow />
        </SettingsSection>
      ) : null}

      {hasServerTargets ? (
        <SettingsSection
          id="auto-settle"
          title={gt`Settling`}
          description={gt`A settled conversation moves out of the way. Any new activity brings it back.`}
        >
          <ScopedSwitchRow
            id="auto-settle-merged-threads"
            field="sidebarAutoSettleOnMerge"
            description={gt`Settles a conversation once its pull request merges and the agent is done. A message after that makes it active again. Closing the pull request settles it either way.`}
          />
          <SettingsRow
            serverScoped
            settingKeys={["sidebarAutoSettleAfterDays"]}
            {...inactive}
            description={gt`Settles a conversation that has been quiet for long enough.`}
            resetAction={
              settings.sidebarAutoSettleAfterDays !==
              DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleAfterDays ? (
                <SettingResetButton
                  ariaLabel={gt`Reset ${{ title: inactive.title }} to default`}
                  tooltip={
                    DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleAfterDays === null
                      ? gt`Reset to Off`
                      : gt`Reset to ${{ days: DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleAfterDays }} days`
                  }
                  onClick={() =>
                    updateSettings({
                      sidebarAutoSettleAfterDays:
                        DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleAfterDays,
                    })
                  }
                />
              ) : null
            }
            control={
              <ScopedSwitch
                settingKeys={["sidebarAutoSettleAfterDays"]}
                checked={settings.sidebarAutoSettleAfterDays !== null}
                onCheckedChange={(checked) =>
                  updateSettings({
                    sidebarAutoSettleAfterDays: checked ? AUTO_SETTLE_DEFAULT_DAYS : null,
                  })
                }
                aria-label={inactive.title}
              />
            }
          />
          {settings.sidebarAutoSettleAfterDays !== null ? (
            <SettingsGroup className="mh-set-indent">
              <SettingsRow
                serverScoped
                settingKeys={["sidebarAutoSettleAfterDays"]}
                title={setting("days-before-auto-settle").title}
                control={
                  <AutoSettleDaysInput
                    title={setting("days-before-auto-settle").title}
                    value={settings.sidebarAutoSettleAfterDays}
                    onCommit={(days, options) =>
                      updateSettings({ sidebarAutoSettleAfterDays: days }, options)
                    }
                  />
                }
              />
              {supportsAutoSettlementScope ? (
                <SettingsRow
                  serverScoped
                  settingKeys={["sidebarAutoSettleKeepPullRequests"]}
                  title={setting("keep-threads-with-pull-requests").title}
                  description={gt`Being quiet does not settle them. Merging or closing the pull request still does.`}
                  control={
                    <ScopedSwitch
                      settingKeys={["sidebarAutoSettleKeepPullRequests"]}
                      checked={settings.sidebarAutoSettleKeepPullRequests}
                      onCheckedChange={(checked) =>
                        updateSettings({ sidebarAutoSettleKeepPullRequests: checked })
                      }
                      aria-label={setting("keep-threads-with-pull-requests").title}
                    />
                  }
                />
              ) : null}
            </SettingsGroup>
          ) : null}
        </SettingsSection>
      ) : null}

      <SettingsSection id="replies" title={gt`Replies`}>
        <ScopedSwitchRow
          id="prompt-suggestions"
          field="promptSuggestionsEnabled"
          description={gt`Shows a predicted next message in the empty composer after a reply, for providers that support it. Tab uses it on web and desktop, Space on mobile. Each is an extra cached request on your plan. Open conversations may need a restart to pick up a change. For other agents, a text generator can do it; turn that on under Text generators.`}
        />
        <SettingsLinkItem
          to="/settings/instructions"
          hash="response-streaming"
          title={setting("response-streaming").title}
          note={gt`Choose when replies appear in Agents.`}
        />
      </SettingsSection>

      <SettingsSection id="new-projects" title={gt`New projects`}>
        <SettingsRow
          serverScoped
          settingKeys={["addProjectBaseDirectory"]}
          {...startsIn}
          description={gt`The folder Add project opens in. Empty means your home folder.`}
          resetAction={
            settings.addProjectBaseDirectory !==
            DEFAULT_UNIFIED_SETTINGS.addProjectBaseDirectory ? (
              <SettingResetButton
                ariaLabel={gt`Reset ${{ title: startsIn.title }} to default`}
                onClick={() =>
                  updateSettings({
                    addProjectBaseDirectory: DEFAULT_UNIFIED_SETTINGS.addProjectBaseDirectory,
                  })
                }
              />
            ) : null
          }
          control={
            <DraftInput
              size="sm"
              className="w-72 max-w-full"
              dir="ltr"
              value={mixedAddProjectBaseDirectory ? "" : settings.addProjectBaseDirectory}
              onCommit={(next) => updateSettings({ addProjectBaseDirectory: next })}
              normalizeDraft={resolvePastedPath}
              placeholder={mixedAddProjectBaseDirectory ? gt`Mixed` : "~/"}
              spellCheck={false}
              aria-label={startsIn.title}
            />
          }
        />
        <ScopedSwitchRow
          id="ghq-clone-layout"
          field="ghqCloneLayout"
          description={gt`Clones into github.com/owner/repo under that folder, the way ghq does.`}
        />
        {!isProjectScope && <ProjectLocationPreview environmentIds={scope.environmentIds} />}
      </SettingsSection>
    </SettingsPageContainer>
  );
}

const AGENT_FEEDBACK_MODES = AgentFeedbackMode.literals;
const AGENT_FEEDBACK_MODE_LABELS: Record<AgentFeedbackMode, string> = {
  off: msg("Off"),
  "on-request": msg("When I ask"),
  auto: msg("Automatic"),
};
const AGENT_FEEDBACK_MODE_DESCRIPTIONS: Record<AgentFeedbackMode, string> = {
  off: msg("Agents send no feedback to the codeQomposer team."),
  "on-request": msg(
    "When you ask, agents show you a short report about codeQomposer and send it to the codeQomposer team if you approve.",
  ),
  auto: msg(
    "Agents also report problems they hit on their own, such as a built-in tool that failed. Reports go to the codeQomposer team.",
  ),
};

/** Shows only when every machine in scope honors it; older servers drop the setting. */
function AgentFeedbackRow() {
  const setting = useSearchableSetting()("agent-feedback");
  const { scope, connectedEnvironments } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  const m = useMessages();
  const mixed = useScopedSettingsMixed(["agentFeedback"]);
  if (
    scope.kind === "project" ||
    scope.kind === "checkout" ||
    connectedEnvironments.length === 0 ||
    connectedEnvironments.some(
      (environment) => environment.serverConfig?.environment.capabilities.agentFeedback !== true,
    )
  )
    return null;
  return (
    <SettingsRow
      serverScoped
      {...setting}
      settingKeys={["agentFeedback"]}
      description={
        mixed
          ? gt`The selected machines use different agent feedback modes.`
          : m(AGENT_FEEDBACK_MODE_DESCRIPTIONS[settings.agentFeedback.mode])
      }
      control={
        <Select
          value={mixed ? null : settings.agentFeedback.mode}
          onValueChange={(mode) => {
            if (mode !== null) updateSettings({ agentFeedback: { mode } });
          }}
        >
          <SelectTrigger size="sm" aria-label={setting.title}>
            <SelectValue>
              {(mode: AgentFeedbackMode | null) =>
                mode === null ? gt`Mixed` : m(AGENT_FEEDBACK_MODE_LABELS[mode])
              }
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {AGENT_FEEDBACK_MODES.map((mode) => (
              <SelectItem key={mode} hideIndicator value={mode}>
                {m(AGENT_FEEDBACK_MODE_LABELS[mode])}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

export function MaintenanceSettingsPanel() {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const gt = useGT();
  const m = useMessages();
  const { scope, environment, connectedEnvironments, configPending } = useSettingsScope();
  const environmentId = environment?.environmentId ?? null;
  const selectedMachine = {
    machine: environmentId ?? undefined,
    project: undefined,
    checkout: undefined,
  };
  const projectSelected = scope.kind === "project" || scope.kind === "checkout";
  const hasServerTargets = connectedEnvironments.length > 0;
  const hasSecretProviders = useHasSecretProvidersEnvironment();
  const hasTelemetryReceiver = useHasTelemetryReceiver();

  return (
    <SettingsPageContainer>
      <section data-cq-health="">
        <div>
          <h2>
            <T>System health</T>
          </h2>
          <p>
            {gt`${{ connected: connectedEnvironments.length }} of ${{ total: scope.environmentIds.length }} selected machines connected`}
          </p>
          {environment ? (
            <p>{gt`Diagnostics will run on ${{ machine: environment.label }} when requested.`}</p>
          ) : null}
        </div>
        {environment ? (
          <Button
            size="sm"
            variant="outline"
            render={
              <Link
                to="/settings/diagnostics"
                search={selectedMachine}
                hash="diagnostics-health"
                replace
              />
            }
          >
            <T>Check health</T>
          </Button>
        ) : (
          <Button size="sm" variant="outline" render={<Link to="/settings/connections" replace />}>
            <T>Open Connections</T>
          </Button>
        )}
      </section>
      <div>
        <PreferenceSection
          id="diagnostics-section"
          title={gt`Troubleshoot`}
          icon={StethoscopeIcon}
          summary={gt`Check a slow app, a failed operation or a disconnected machine`}
          targetIds={["diagnostics", "agent-feedback"]}
        >
          <SettingsSearchTarget id="diagnostics">
            <SettingsLinkItem
              to="/settings/diagnostics"
              scope={selectedMachine}
              title={gt`Diagnostics`}
              note={gt`Check access, then open live readings and logs for one machine.`}
            />
          </SettingsSearchTarget>
          <SettingsLinkItem
            to="/settings/diagnostics"
            scope={selectedMachine}
            hash="diagnostics-resources"
            title={gt`App running slowly`}
            note={gt`Compare CPU and disk activity over time in Diagnostics, then check the busiest processes.`}
          />
          <SettingsLinkItem
            to="/settings/diagnostics"
            scope={selectedMachine}
            hash="diagnostics-failures"
            title={gt`A task failed`}
            note={gt`Find the latest failure in Diagnostics, then check its trace ID against the logs.`}
          />
          <SettingsLinkItem
            to="/settings/connections"
            title={gt`Machine disconnected`}
            note={gt`Check the machine in Connections and reconnect before trying again.`}
          />
          {primaryEnvironmentId !== null ? (
            <SettingsLinkItem
              to="/settings/about"
              hash="diagnostic-file"
              title={gt`Prepare a diagnostic file`}
              note={gt`Preview this device’s support information in About before saving it to share yourself.`}
            />
          ) : null}
          <AgentFeedbackRow />
        </PreferenceSection>
        <PreferenceSection
          id="privacy"
          title={gt`Privacy and data`}
          icon={LockKeyholeIcon}
          summary={gt`Telemetry destinations, provider access and local data`}
          targetIds={["telemetry"]}
        >
          {hasTelemetryReceiver ? <TelemetrySettings /> : null}
          <SettingsLinkItem
            to="/settings/diagnostics"
            scope={selectedMachine}
            hash="telemetry-export"
            title={gt`OpenTelemetry export`}
            note={gt`Inspect, test or clear the machine’s destinations for traces, metrics and logs, in Diagnostics.`}
          />
          <SettingsLinkItem
            to="/settings/providers"
            title={m(SETTINGS_SECTION_LABELS["/settings/providers"])}
            note={gt`Review accounts and their access to usage data.`}
          />
          {hasSecretProviders ? (
            <SettingsLinkItem
              to="/settings/secrets"
              title={gt`Secrets`}
              note={gt`Manage secret providers for the selected machine.`}
            />
          ) : null}
          <SettingsLinkItem
            to="/settings/about"
            hash="privacy-policy"
            title={gt`Privacy and data`}
            note={gt`Storage, analytics and what providers receive, in About.`}
          />
        </PreferenceSection>
        <PreferenceSection
          id="storage"
          title={gt`Maintenance and storage`}
          icon={HardDriveIcon}
          summary={gt`Database, browser captures, rotated logs and cleanup`}
          targetIds={[
            "storage-artifacts",
            "storage-database",
            "storage-delete-now",
            "storage-cleanup",
            "storage-cleanup-last-run",
          ]}
          onDemand
        >
          {projectSelected ? (
            <SettingsScopeNotice inline target="environment" targetId="storage">
              {gt`Select a machine to review its storage and cleanup settings.`}
            </SettingsScopeNotice>
          ) : (
            <StorageCleanupSections />
          )}
          <SettingsLinkItem
            to="/settings/worktrees"
            hash="storage-worktrees"
            title={gt`Worktree cleanup`}
            note={gt`Choose which unused worktrees to keep, in Worktrees.`}
          />
        </PreferenceSection>
        <PreferenceSection
          id="updates"
          title={gt`Updates and restarts`}
          icon={RefreshCwIcon}
          summary={gt`Provider checks and conversation recovery`}
          targetIds={["provider-update-checks", "continue-threads-after-server-update"]}
        >
          <ScopedSwitchRow
            id="provider-update-checks"
            field="enableProviderUpdateChecks"
            description={gt`Looks for newer versions of the agent CLIs you have, and for new models. When off, new models may not appear.`}
          />
          <ScopedSwitchRow
            id="continue-threads-after-server-update"
            field="continueThreadsAfterServerUpdate"
            description={gt`Resumes interrupted conversations by itself after an update, a crash or a restart.`}
            status={
              !configPending && !hasServerTargets
                ? gt`No selected environment is connected.`
                : undefined
            }
            disabled={!hasServerTargets}
          />
          <SettingsLinkItem
            to="/settings/general"
            hash="app-updates"
            title={gt`Updates`}
            note={gt`This app’s version and how it is updated, in General.`}
            value={APP_VERSION_NAME ?? gt`Development build`}
          />
        </PreferenceSection>

        <PreferenceSection
          id="background"
          title={gt`Background work`}
          icon={MoonIcon}
          summary={gt`Activity, refresh intervals and sleep`}
          targetIds={["background-activity", "keep-awake-while-agents-work", "git-fetch-interval"]}
        >
          <BackgroundActivitySettingsRow />
          <ScopedSwitchRow
            id="keep-awake-while-agents-work"
            field="keepAwakeWhileAgentsWork"
            description={gt`Keeps the computer from sleeping until agents finish. Closing a laptop lid still puts it to sleep.`}
          />
          <BackgroundActivityAdvanced />
        </PreferenceSection>
        <PreferenceSection
          id="experimental-features"
          title={gt`Experimental features`}
          summary={gt`Optional features available in this build`}
          icon={FlaskConicalIcon}
        >
          <SettingsLinkItem
            to="/settings/labs"
            title={gt`Labs`}
            note={gt`Review each feature and its requirements before enabling it.`}
          />
        </PreferenceSection>
      </div>
    </SettingsPageContainer>
  );
}

/** How this build gets newer, which depends on where it came from. */
function AppUpdates({ byChannel }: { readonly byChannel: boolean }) {
  const gt = useGT();
  const m = useMessages();
  if (byChannel) return <UpdateChannelSettings />;
  if (isElectron) {
    return (
      <SettingsRow
        title={gt`Installed by hand`}
        description={gt`This app does not update itself. Download a newer installer from the releases page, then run it.`}
        control={
          <Button
            size="sm"
            variant="outline"
            render={<a href={DESKTOP_DOWNLOAD_URL} target="_blank" rel="noreferrer noopener" />}
          >
            <T>Releases</T>
          </Button>
        }
      />
    );
  }
  return (
    <SettingsLinkItem
      to="/settings/connections"
      title={m(SETTINGS_SECTION_LABELS["/settings/connections"])}
      note={gt`This page comes from the environment you opened it on, and updates when that does.`}
    />
  );
}

export function AboutSettingsPanel() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const primaryPolicy = usePrimaryManagedPolicy();
  // Support reads this computer's agents, so it needs an environment here.
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  return (
    <SettingsPageContainer>
      <SettingsSection id="about" title={gt`This build`} hideTitle>
        <SettingsSearchTarget id={setting("app-version").id}>
          <AboutVersionTitle />
        </SettingsSearchTarget>
        {primaryPolicy ? (
          <SettingsRow
            title={gt`Organization`}
            description={gt`This environment is managed by ${{ organization: primaryPolicy.organization }}. Some settings and features follow its policy.`}
            control={
              primaryPolicy.supportUrl ? (
                <Button
                  render={
                    <a href={primaryPolicy.supportUrl} target="_blank" rel="noreferrer noopener" />
                  }
                  size="sm"
                  variant="outline"
                >
                  <T>Get help</T>
                </Button>
              ) : null
            }
          />
        ) : null}
      </SettingsSection>

      <AboutReleases />
      <SettingsSection
        id="help"
        title={gt`Help and support`}
        description={gt`Documentation and issue reports open on the public GitHub repository. Leave credentials and private project details out of reports.`}
        variant="plain"
      >
        <AboutHelp />
        {primaryEnvironmentId === null ? null : (
          <PreferenceSection
            id="support-details"
            icon={LifeBuoyIcon}
            title={gt`Setup and diagnostics`}
            summary={gt`Check agent readiness, reopen setup or preview a diagnostic file.`}
            targetIds={["support", "welcome-page", "diagnostic-file"]}
          >
            <BetaSupport environmentId={primaryEnvironmentId} />
          </PreferenceSection>
        )}
        <PreferenceSection
          id={setting("privacy-policy").id}
          title={gt`Privacy and data`}
          icon={LockKeyholeIcon}
          summary={gt`What stays here and what providers can receive.`}
        >
          <PrivacyFacts />
          <SettingsLinkItem
            to="/settings/maintenance"
            hash="privacy"
            title={gt`Privacy controls`}
            note={gt`Manage export destinations and access in Advanced.`}
          />
        </PreferenceSection>
      </SettingsSection>

      <SettingsSection id="legal" title={gt`Licenses`}>
        <SettingsRow
          {...setting("open-source-licenses")}
          description={gt`codeQomposer is an unofficial fork of T3 Code. It is not affiliated with, endorsed by, or maintained by T3 Tools Inc. T3 Code is released under the MIT license. See the upstream and third-party notices.`}
          control={
            <Button
              render={<Link to="/settings/open-source-licenses" />}
              size="sm"
              variant="outline"
            >
              <T>View licenses</T>
            </Button>
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}
