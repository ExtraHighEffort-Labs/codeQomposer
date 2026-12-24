import "./AppearanceOverview.css";
import { useAtomValue } from "@effect/atom-react";
import {
  type ChatWidth,
  DEFAULT_UNIFIED_SETTINGS,
  MAX_CODE_FONT_SIZE,
  MAX_INTERFACE_FONT_SIZE,
  MIN_CODE_FONT_SIZE,
  MIN_INTERFACE_FONT_SIZE,
  type ToolCallVisibility,
} from "@t3tools/contracts/settings";
import { msg, useGT, useMessages, plural, part, type Msg } from "gt-react";
import { MessageSquarePlusIcon, MonitorIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import {
  chosenInterfaceFontSize,
  COMPACT_INTERFACE_QUERY,
  interfaceFontSizeAtom,
  resolveInterfaceFontSize,
} from "../../appearanceFonts";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useClientSettings } from "../../hooks/useSettings";
import { effectiveShortcutsForCommand } from "../../keybindings";
import {
  defaultModelSelectionsAreMixed,
  getCustomModelOptionsByInstance,
} from "../../modelSelection";
import { useEnvironmentProviders } from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS, primaryServerKeybindingsAtom } from "../../state/server";
import { NOTIFICATION_MODE_LABELS } from "../../threadNotifications";
import { agentNames } from "../chat/planAgents";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { runtimeModeConfig } from "../chat/runtimeModeConfig";
import { Kbd, KbdGroup } from "../ui/kbd";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "../ui/number-field";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { APPEARANCE_PRESETS, appearancePreset, deviceSystemName } from "./AppearanceOverview.logic";
import { AppearancePreview, DensityPicker } from "./DensityPicker";
import { buildKeybindingRows, shortcutKeyLabels } from "./KeybindingsSettings.logic";
import { SettingsLinkItem } from "./SettingsLinkItem";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingResetButton, SettingsSearchTarget, SettingsSection } from "./settingsLayout";
import { SETTINGS_SECTION_LABELS, useSearchableSetting } from "./settingsSearch";
import { ThemeChoices } from "./ThemeSettings";
import { useDefaultModelPresentation } from "./useDefaultModelPresentation";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

const CHAT_WIDTH_LABELS: Record<ChatWidth, string | Msg> = {
  comfortable: msg({ context: "chat width" })`Standard`,
  wide: msg("Wide"),
  full: msg({ context: "chat width" })`Full`,
};

// The same words the chat page uses for this setting.
const TOOL_CALL_VISIBILITY_LABELS: Record<ToolCallVisibility, string | Msg> = {
  showAll: msg("Show all"),
  hideSuccessful: msg("Hide successful"),
  hideAll: msg("Hide all"),
  zen: msg({ context: "tool call visibility" })`Zen`,
};

/** The everyday choices: how the app looks, how big its text is, and where the rest live. */
export function AppearanceOverview() {
  return (
    <>
      <ThemeChoices />
      <DensitySection />
      <div className="mh-set-appearance-duo" data-appearance-adjust="">
        <AppearancePreview />
        <TextSection />
      </div>
      <div className="mh-set-appearance-duo">
        <DeviceLinks />
        <NewChatLinks />
      </div>
    </>
  );
}

function DensitySection() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const density = searchableSetting("interface-density");
  const preset = appearancePreset(settings);
  return (
    <SettingsSection
      {...density}
      className="mh-set-appearance-lead"
      titleAction={<small data-appearance-scope="">{gt`This device`}</small>}
      headerAction={
        preset === "compact" ? null : (
          <button
            type="button"
            data-appearance-reset=""
            onClick={() => updateSettings(APPEARANCE_PRESETS.compact)}
          >
            {gt`Reset to Compact`}
          </button>
        )
      }
    >
      <DensityPicker
        label={density.title}
        value={preset}
        onChange={(name) => updateSettings(APPEARANCE_PRESETS[name])}
      />
      {preset === null ? (
        <p data-appearance-custom="">
          {gt`Custom size and spacing. Choosing a preset replaces both.`}
        </p>
      ) : null}
    </SettingsSection>
  );
}

/** A name on the left, its control on the right, on one short line. */
function Preference({
  id,
  name,
  reset,
  children,
}: {
  id?: string;
  name: string;
  reset: ReactNode;
  children: ReactNode;
}) {
  return (
    <SettingsSearchTarget {...(id === undefined ? {} : { id })} className="mh-set-appearance-pref">
      <span>{name}</span>
      <span className="mh-set-appearance-pref-end">
        {reset}
        {children}
      </span>
    </SettingsSearchTarget>
  );
}

/** Whole pixels, typed or stepped. The setting changes once a step or an edit is done. */
function PixelStepper({
  labels,
  value,
  min,
  max,
  onCommit,
}: {
  labels: { readonly input: string; readonly decrease: string; readonly increase: string };
  value: number;
  min: number;
  max: number;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState({ saved: value, value: value as number | null });
  if (draft.saved !== value) setDraft({ saved: value, value });
  return (
    <NumberField
      className="w-36"
      size="sm"
      min={min}
      max={max}
      step={1}
      value={draft.value}
      onValueChange={(next) => setDraft((current) => ({ ...current, value: next }))}
      onValueCommitted={(next) => {
        const size = next === null ? null : Math.round(next);
        if (size === null || size < min || size > max) {
          setDraft((current) => ({ ...current, value: current.saved }));
          return;
        }
        if (size !== value) onCommit(size);
      }}
    >
      <NumberFieldGroup>
        <NumberFieldDecrement aria-label={labels.decrease} />
        <NumberFieldInput aria-label={labels.input} />
        <span aria-hidden className="mh-set-appearance-unit">
          px
        </span>
        <NumberFieldIncrement aria-label={labels.increase} />
      </NumberFieldGroup>
    </NumberField>
  );
}

function TextSection() {
  const gt = useGT();
  const m = useMessages();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  // Until a size is picked, this is the one the density asks for.
  const interfaceFontSize = useAtomValue(interfaceFontSizeAtom);
  const chatWidth = searchableSetting("chat-width");
  const finePointer = useMediaQuery(COMPACT_INTERFACE_QUERY);
  const automaticSize = resolveInterfaceFontSize(
    { ...DEFAULT_UNIFIED_SETTINGS, interfaceDensity: settings.interfaceDensity },
    finePointer,
  );
  return (
    <SettingsSection
      id="appearance-text"
      title={gt`Text and spacing`}
      titleAction={<small data-appearance-scope="">{gt`This device`}</small>}
      className="mh-set-appearance-lead"
    >
      <Preference
        name={gt`Spacing`}
        reset={
          settings.interfaceDensity === DEFAULT_UNIFIED_SETTINGS.interfaceDensity ? null : (
            <SettingResetButton
              ariaLabel={gt`Reset spacing to Compact`}
              tooltip={gt`Reset spacing to Compact`}
              onClick={() =>
                updateSettings({ interfaceDensity: DEFAULT_UNIFIED_SETTINGS.interfaceDensity })
              }
            />
          )
        }
      >
        <Select
          value={settings.interfaceDensity}
          onValueChange={(value) => {
            if (value === "compact" || value === "comfortable")
              updateSettings({ interfaceDensity: value });
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Spacing`}>
            <SelectValue>
              {settings.interfaceDensity === "compact" ? gt`Compact` : gt`Comfortable`}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            <SelectItem value="compact">{gt`Compact`}</SelectItem>
            <SelectItem value="comfortable">{gt`Comfortable`}</SelectItem>
          </SelectPopup>
        </Select>
      </Preference>
      <Preference
        name={gt`Interface size`}
        reset={
          chosenInterfaceFontSize(settings) !== null ? (
            <SettingResetButton
              ariaLabel={gt`Reset interface size to ${{ size: automaticSize }} px`}
              tooltip={gt`Reset to ${{ size: automaticSize }} px`}
              onClick={() =>
                updateSettings({
                  fontSizeInterface: DEFAULT_UNIFIED_SETTINGS.fontSizeInterface,
                  fontSizeInterfaceChosen: DEFAULT_UNIFIED_SETTINGS.fontSizeInterfaceChosen,
                })
              }
            />
          ) : null
        }
      >
        <PixelStepper
          labels={{
            input: gt`Interface size in pixels`,
            decrease: gt`Smaller interface text`,
            increase: gt`Larger interface text`,
          }}
          value={interfaceFontSize}
          min={MIN_INTERFACE_FONT_SIZE}
          max={MAX_INTERFACE_FONT_SIZE}
          onCommit={(fontSizeInterface) =>
            updateSettings({ fontSizeInterface, fontSizeInterfaceChosen: true })
          }
        />
      </Preference>
      <Preference
        name={gt`Code size`}
        reset={
          settings.fontSizeCode !== DEFAULT_UNIFIED_SETTINGS.fontSizeCode ? (
            <SettingResetButton
              ariaLabel={gt`Reset code size to ${{ size: DEFAULT_UNIFIED_SETTINGS.fontSizeCode }} px`}
              tooltip={gt`Reset to ${{ size: DEFAULT_UNIFIED_SETTINGS.fontSizeCode }} px`}
              onClick={() =>
                updateSettings({ fontSizeCode: DEFAULT_UNIFIED_SETTINGS.fontSizeCode })
              }
            />
          ) : null
        }
      >
        <PixelStepper
          labels={{
            input: gt`Code size in pixels`,
            decrease: gt`Smaller code text`,
            increase: gt`Larger code text`,
          }}
          value={settings.fontSizeCode}
          min={MIN_CODE_FONT_SIZE}
          max={MAX_CODE_FONT_SIZE}
          onCommit={(fontSizeCode) => updateSettings({ fontSizeCode })}
        />
      </Preference>
      <Preference
        id={chatWidth.id}
        name={chatWidth.title}
        reset={
          settings.chatWidth !== DEFAULT_UNIFIED_SETTINGS.chatWidth ? (
            <SettingResetButton
              ariaLabel={gt`Reset chat width to Standard`}
              tooltip={gt`Reset to Standard`}
              onClick={() => updateSettings({ chatWidth: DEFAULT_UNIFIED_SETTINGS.chatWidth })}
            />
          ) : null
        }
      >
        <Select
          value={settings.chatWidth}
          onValueChange={(value) => {
            if (value === "comfortable" || value === "wide" || value === "full")
              updateSettings({ chatWidth: value });
          }}
        >
          <SelectTrigger size="sm" aria-label={chatWidth.title} data-settings-search-control="">
            <SelectValue>{m(CHAT_WIDTH_LABELS[settings.chatWidth])}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            <SelectItem value="comfortable">
              {gt({ context: "chat width" })`Standard (default)`}
            </SelectItem>
            <SelectItem value="wide">{m(CHAT_WIDTH_LABELS.wide)}</SelectItem>
            <SelectItem value="full">{m(CHAT_WIDTH_LABELS.full)}</SelectItem>
          </SelectPopup>
        </Select>
      </Preference>
    </SettingsSection>
  );
}

/** Choices kept on this device, each opened where it is set. */
function DeviceLinks() {
  const gt = useGT();
  const m = useMessages();
  const settings = useScopedSettings();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const system = deviceSystemName();
  const changedShortcuts = buildKeybindingRows(keybindings).filter(
    (row) => row.source === "Custom",
  ).length;
  const dictation = effectiveShortcutsForCommand(keybindings, "composer.dictation", {
    context: { terminalFocus: false },
  })[0];
  const dictationKeys = dictation ? shortcutKeyLabels(dictation) : null;
  return (
    <SettingsSection
      id="appearance-device"
      icon={<MonitorIcon aria-hidden />}
      title={gt`This device`}
      className="mh-set-appearance-lead"
    >
      <SettingsLinkItem
        to="/settings/keybindings"
        title={gt`Keyboard shortcuts`}
        value={
          changedShortcuts > 0
            ? gt`${plural(
                { count: changedShortcuts },
                {
                  one: part`${{ count: changedShortcuts }} changed`,
                  other: part`${{ count: changedShortcuts }} changed`,
                },
              )}`
            : system
              ? gt`${{ system }} defaults`
              : gt({ context: "keyboard shortcuts left as they come" })`Defaults`
        }
      />
      <SettingsLinkItem
        to="/settings/general"
        hash="thread-notifications"
        title={gt`Notifications`}
        note={m(SETTINGS_SECTION_LABELS["/settings/general"])}
        value={m(NOTIFICATION_MODE_LABELS[settings.notificationMode])}
      />
      <SettingsLinkItem
        to="/settings/voice"
        title={m(SETTINGS_SECTION_LABELS["/settings/voice"])}
        value={
          dictationKeys ? (
            <KbdGroup>
              {dictationKeys.map((key) => (
                <Kbd key={key} variant="outline">
                  {key}
                </Kbd>
              ))}
            </KbdGroup>
          ) : (
            gt`No shortcut`
          )
        }
      />
      <SettingsLinkItem
        to="/settings/appearance"
        hash="panel-animations"
        title={gt`Reduce motion`}
        value={
          reducedMotion
            ? system
              ? gt`On in ${{ system }}`
              : gt`On for this device`
            : system
              ? gt`Follows ${{ system }}`
              : gt`Follows this device`
        }
      />
    </SettingsSection>
  );
}

/** What a new conversation starts with, read for the targets chosen on other pages. */
function NewChatLinks() {
  const gt = useGT();
  const m = useMessages();
  const settings = useScopedSettings();
  const clientSettings = useClientSettings();
  const { targets } = useSettingsScope();
  const providersByEnvironment = useEnvironmentProviders();
  const { providers, entries, presentation } = useDefaultModelPresentation();
  const selection = presentation.selection;
  const mixedModel = defaultModelSelectionsAreMixed(
    clientSettings,
    targets.map((candidate) => ({
      projectId: candidate.projectId,
      settings: candidate.settings,
      providers: providersByEnvironment.get(candidate.environmentId) ?? EMPTY_SERVER_PROVIDERS,
    })),
  );
  const modelOptions = getCustomModelOptionsByInstance(
    settings,
    providers,
    selection?.instanceId,
    selection?.model,
  );
  const entry = entries.find((candidate) => candidate.instanceId === selection?.instanceId);
  const names = selection ? agentNames({ entries, options: modelOptions }, selection) : null;
  const mixedPermissions = useScopedSettingsMixed(["defaultRuntimeMode"]);
  const permission = runtimeModeConfig[settings.defaultRuntimeMode];
  const PermissionIcon = permission.icon;
  const mixed = gt({ context: "values differ across targets" })`Mixed`;
  return (
    <SettingsSection
      id="appearance-new-chats"
      icon={<MessageSquarePlusIcon aria-hidden />}
      title={gt`New chats`}
      className="mh-set-appearance-lead"
    >
      <SettingsLinkItem
        to="/settings/threads"
        hash="default-model"
        title={gt`Default model`}
        note={m(SETTINGS_SECTION_LABELS["/settings/threads"])}
        value={
          mixedModel ? (
            mixed
          ) : names ? (
            <>
              {entry ? (
                <ProviderInstanceIcon
                  driverKind={entry.driverKind}
                  displayName={entry.displayName}
                  accentColor={entry.accentColor}
                  acpRegistryAgentId={entry.acpRegistryAgentId}
                  acpRegistryIconUrl={entry.acpRegistryIconUrl}
                  size="compact"
                />
              ) : null}
              {gt`${{ agent: names.agent }} · ${{ model: names.model }}`}
            </>
          ) : (
            gt`No providers available`
          )
        }
      />
      <SettingsLinkItem
        to="/settings/instructions"
        hash="default-permissions"
        title={gt`Permissions`}
        note={m(SETTINGS_SECTION_LABELS["/settings/instructions"])}
        value={
          mixedPermissions ? (
            mixed
          ) : (
            <>
              <PermissionIcon aria-hidden />
              {m(permission.label)}
            </>
          )
        }
      />
      <SettingsLinkItem
        to="/settings/chat"
        hash="tool-call-visibility"
        title={gt`Tool calls in chat`}
        note={m(SETTINGS_SECTION_LABELS["/settings/chat"])}
        value={m(TOOL_CALL_VISIBILITY_LABELS[settings.toolCallVisibility])}
      />
      <SettingsLinkItem
        to="/settings/browser"
        hash="browser-preview-position"
        title={gt`Preview position`}
        note={m(SETTINGS_SECTION_LABELS["/settings/browser"])}
        value={settings.browserPreviewPosition === "expanded" ? gt`Expanded` : gt`Beside chat`}
      />
    </SettingsSection>
  );
}
