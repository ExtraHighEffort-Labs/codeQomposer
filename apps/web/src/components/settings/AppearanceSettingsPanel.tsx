import type { CSSProperties, ReactNode } from "react";
import { ChevronRightIcon } from "lucide-react";
import { msg, useGT, useMessages, type Msg } from "gt-react";
import {
  DEFAULT_ENVIRONMENT_IDENTIFICATION_MODE,
  DEFAULT_UNIFIED_SETTINGS,
  type EffortDisplay,
  type EnvironmentIdentificationMode,
  type HtmlPreviewWidth,
  MAX_APPEARANCE_CONTRAST,
  MAX_GLASS_OPACITY,
  MAX_PANEL_ANIMATION_DURATION_MS,
  MIN_APPEARANCE_CONTRAST,
  MIN_GLASS_OPACITY,
  MIN_PANEL_ANIMATION_DURATION_MS,
} from "@t3tools/contracts/settings";
import {
  resolveSidebarStageBackdropVariant,
  type SidebarStageBackdropVariant,
  useEnvironmentStageLabel,
} from "../SidebarStageBackdrop";
import { useEnvironmentIdentificationMode } from "../../hooks/useSettings";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { ThemeLibrary } from "./ThemeSettings";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { AdvancedSettings } from "./AdvancedSettings";
import { AppearanceOverview } from "./AppearanceOverview";
import { PanelAnimationsPreview } from "./PanelAnimationsPreview";
import { IllustrationSettings } from "./IllustrationSettings";
import { TypographySection } from "./TypographySettings";
import { ThreadDetailsItemsRow } from "./ThreadDetailsItemsRow";
import { SidebarRowLayoutRow } from "./SidebarRowLayoutRow";

const ENVIRONMENT_IDENTIFICATION_LABELS: Record<EnvironmentIdentificationMode, string> = {
  artwork: msg("Artwork"),
  "nightly-artwork": msg("Nightly artwork"),
  "dev-artwork": msg("Dev artwork"),
  pill: msg("Version label"),
  none: msg("None"),
};

// The default "artwork" follows the running channel, so it is labeled as that channel's art,
// or as "None" on Latest. The other channel's art is offered as a fixed choice.
function environmentIdentificationOptions(
  stageVariant: SidebarStageBackdropVariant | null,
): ReadonlyArray<readonly [EnvironmentIdentificationMode, string]> {
  if (stageVariant === "dev") {
    return [
      ["artwork", msg("Dev artwork")],
      ["nightly-artwork", msg("Nightly artwork")],
      ["pill", msg("Version label")],
      ["none", msg("None")],
    ];
  }
  if (stageVariant === "nightly") {
    return [
      ["artwork", msg("Nightly artwork")],
      ["dev-artwork", msg("Dev artwork")],
      ["pill", msg("Version label")],
      ["none", msg("None")],
    ];
  }
  return [
    ["artwork", msg("None")],
    ["nightly-artwork", msg("Nightly artwork")],
    ["dev-artwork", msg("Dev artwork")],
  ];
}

const EFFORT_DISPLAY_LABELS: Record<EffortDisplay, string | Msg> = {
  label: msg({ context: "show effort as a word" })`Word`,
  bars: msg({ context: "show effort as bars" })`Bars`,
};

const HTML_PREVIEW_WIDTH_LABELS: Record<HtmlPreviewWidth, string | Msg> = {
  chat: msg({ context: "HTML preview width" })`Match chat`,
  wide: msg("Wide"),
  full: msg({ context: "chat width" })`Full`,
};

/** A slider with the value it stands at, readable and spoken. */
function RangeControl({
  id,
  label,
  min,
  max,
  step,
  value,
  text,
  onChange,
}: {
  id: string;
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  text: string;
  onChange: (value: number) => void;
}) {
  const ratio = (value - min) / (max - min);
  return (
    <div className="mh-set-appearance-range">
      <input
        aria-label={label}
        aria-valuetext={text}
        className="settings-slider"
        id={id}
        max={max}
        min={min}
        onChange={(event) => {
          const next = Number(event.currentTarget.value);
          if (Number.isInteger(next) && next >= min && next <= max) onChange(next);
        }}
        step={step}
        style={
          {
            "--settings-slider-progress": `${ratio * 100}%`,
            "--settings-slider-fill-offset": `${0.5 - ratio}rem`,
          } as CSSProperties
        }
        type="range"
        value={value}
      />
      <output htmlFor={id}>{text}</output>
    </div>
  );
}

function AppearanceGroup({
  title,
  summary,
  children,
}: {
  title: string;
  summary: string;
  children: ReactNode;
}) {
  return (
    <details>
      <summary data-appearance-trigger="">
        <ChevronRightIcon aria-hidden />
        <span>
          {title}
          <small>{summary}</small>
        </span>
      </summary>
      <div data-appearance-body="">{children}</div>
    </details>
  );
}

export function AppearanceSettingsPanel() {
  const gt = useGT();
  return (
    <SettingsPageContainer>
      <AppearanceOverview />
      <div data-appearance-groups="">
        <AppearanceGroup
          title={gt`Theme library`}
          summary={gt`Choose day and night colors, create a theme or import one.`}
        >
          <ThemeLibrary />
        </AppearanceGroup>
        <AppearanceGroup
          title={gt`Typography`}
          summary={gt`Interface, prompt, code and terminal fonts, smoothing and word wrap.`}
        >
          <TypographySection />
        </AppearanceGroup>
        <AppearanceGroup
          title={gt`Project illustrations`}
          summary={gt`Automatic artwork and the model that draws it.`}
        >
          <IllustrationSettings />
        </AppearanceGroup>
        <AppearanceGroup
          title={gt`Conversations`}
          summary={gt`Conversation details, HTML previews, reasoning effort, math and composer controls.`}
        >
          <ConversationSection />
        </AppearanceGroup>
        <AppearanceGroup
          title={gt`Interface`}
          summary={gt`Contrast, transparency, motion and environment labels.`}
        >
          <InterfaceSection />
        </AppearanceGroup>
      </div>
    </SettingsPageContainer>
  );
}

function ConversationSection() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsSection id="appearance-conversations" title={gt`Conversations`}>
      <ThreadDetailsItemsRow />
      <SidebarRowLayoutRow />
      <SettingsRow
        {...searchableSetting("html-preview-width")}
        description={gt`Let HTML previews in a conversation grow wider than its messages, which stay centered.`}
        resetAction={
          settings.htmlPreviewWidth !== DEFAULT_UNIFIED_SETTINGS.htmlPreviewWidth ? (
            <SettingResetButton
              ariaLabel={gt`Reset HTML preview width to default`}
              tooltip={m(HTML_PREVIEW_WIDTH_LABELS[DEFAULT_UNIFIED_SETTINGS.htmlPreviewWidth])}
              onClick={() =>
                updateSettings({ htmlPreviewWidth: DEFAULT_UNIFIED_SETTINGS.htmlPreviewWidth })
              }
            />
          ) : null
        }
        control={
          <Select
            value={settings.htmlPreviewWidth}
            onValueChange={(value) => {
              if (value === "chat" || value === "wide" || value === "full")
                updateSettings({ htmlPreviewWidth: value });
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`HTML preview width`}>
              <SelectValue>{m(HTML_PREVIEW_WIDTH_LABELS[settings.htmlPreviewWidth])}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem value="chat">{gt`Match chat (default)`}</SelectItem>
              <SelectItem value="wide">{m(HTML_PREVIEW_WIDTH_LABELS.wide)}</SelectItem>
              <SelectItem value="full">{m(HTML_PREVIEW_WIDTH_LABELS.full)}</SelectItem>
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        {...searchableSetting("effort-display")}
        description={gt`Show reasoning effort in the composer as its name, such as High, or as bars.`}
        resetAction={
          settings.effortDisplay !== DEFAULT_UNIFIED_SETTINGS.effortDisplay ? (
            <SettingResetButton
              ariaLabel={gt`Reset effort display to default`}
              tooltip={m(EFFORT_DISPLAY_LABELS[DEFAULT_UNIFIED_SETTINGS.effortDisplay])}
              onClick={() =>
                updateSettings({ effortDisplay: DEFAULT_UNIFIED_SETTINGS.effortDisplay })
              }
            />
          ) : null
        }
        control={
          <Select
            value={settings.effortDisplay}
            onValueChange={(value) => {
              if (value === "bars" || value === "label") updateSettings({ effortDisplay: value });
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Effort display`}>
              <SelectValue>{m(EFFORT_DISPLAY_LABELS[settings.effortDisplay])}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem value="label">{gt`Word (default)`}</SelectItem>
              <SelectItem value="bars">{m(EFFORT_DISPLAY_LABELS.bars)}</SelectItem>
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        {...searchableSetting("math-rendering")}
        description={gt`Typeset LaTeX math, such as $x^2$ or \\[x^2\\], in messages and Markdown previews. The composer keeps the source editable.`}
        resetAction={
          settings.mathRenderingEnabled !== DEFAULT_UNIFIED_SETTINGS.mathRenderingEnabled ? (
            <SettingResetButton
              ariaLabel={gt`Reset math rendering to default`}
              tooltip={
                DEFAULT_UNIFIED_SETTINGS.mathRenderingEnabled ? gt`Reset to On` : gt`Reset to Off`
              }
              onClick={() =>
                updateSettings({
                  mathRenderingEnabled: DEFAULT_UNIFIED_SETTINGS.mathRenderingEnabled,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={settings.mathRenderingEnabled}
            onCheckedChange={(checked) =>
              updateSettings({ mathRenderingEnabled: Boolean(checked) })
            }
            aria-label={gt`Render math`}
          />
        }
      />
      <SettingsRow
        {...searchableSetting("composer-context")}
        description={gt`Keep branch and worktree controls below the composer after a conversation starts.`}
        resetAction={
          settings.persistComposerContextStrip !==
          DEFAULT_UNIFIED_SETTINGS.persistComposerContextStrip ? (
            <SettingResetButton
              ariaLabel={gt`Reset composer context to default`}
              tooltip={
                DEFAULT_UNIFIED_SETTINGS.persistComposerContextStrip
                  ? gt`Reset to On`
                  : gt`Reset to Off`
              }
              onClick={() =>
                updateSettings({
                  persistComposerContextStrip: DEFAULT_UNIFIED_SETTINGS.persistComposerContextStrip,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={settings.persistComposerContextStrip}
            onCheckedChange={(checked) =>
              updateSettings({ persistComposerContextStrip: Boolean(checked) })
            }
            aria-label={gt`Keep composer context visible in active conversations`}
          />
        }
      />
    </SettingsSection>
  );
}

function InterfaceSection() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const environmentStageLabel = useEnvironmentStageLabel();
  const environmentStageVariant = resolveSidebarStageBackdropVariant(environmentStageLabel);
  const environmentIdentificationOptionList =
    environmentIdentificationOptions(environmentStageVariant);
  const environmentIdentificationLabel = m(
    environmentIdentificationOptionList.find(
      ([value]) => value === settings.environmentIdentificationMode,
    )?.[1] ?? ENVIRONMENT_IDENTIFICATION_LABELS[settings.environmentIdentificationMode],
  );
  const effectiveEnvironmentIdentificationMode = useEnvironmentIdentificationMode();
  const themeHidesEnvironmentArtwork =
    effectiveEnvironmentIdentificationMode === "pill" &&
    resolveSidebarStageBackdropVariant(
      environmentStageLabel,
      settings.environmentIdentificationMode,
    ) !== null;
  const environmentIdentificationDescription = themeHidesEnvironmentArtwork
    ? environmentStageVariant
      ? gt`Only built-in themes show artwork, so this theme shows the version label.`
      : gt`Only built-in themes show artwork.`
    : environmentStageVariant
      ? gt`Marks this environment's build with artwork or a label in the sidebar header.`
      : gt`Artwork in the sidebar header and on the send button. This build has none of its own.`;
  return (
    <SettingsSection id="appearance-interface" title={gt`Interface`}>
      <SettingsRow
        {...searchableSetting("setting-appearance-contrast")}
        description={gt`How strongly colors and borders stand out.`}
        resetAction={
          settings.appearanceContrast !== DEFAULT_UNIFIED_SETTINGS.appearanceContrast ? (
            <SettingResetButton
              ariaLabel={gt`Reset contrast to default`}
              tooltip={gt`Reset to ${{ amount: DEFAULT_UNIFIED_SETTINGS.appearanceContrast }}%`}
              onClick={() =>
                updateSettings({
                  appearanceContrast: DEFAULT_UNIFIED_SETTINGS.appearanceContrast,
                })
              }
            />
          ) : null
        }
        control={
          <RangeControl
            id="appearance-contrast"
            label={gt`Contrast`}
            min={MIN_APPEARANCE_CONTRAST}
            max={MAX_APPEARANCE_CONTRAST}
            step={5}
            value={settings.appearanceContrast}
            text={`${settings.appearanceContrast}%`}
            onChange={(appearanceContrast) => updateSettings({ appearanceContrast })}
          />
        }
      />
      <SettingsRow
        {...searchableSetting("setting-glass-opacity")}
        description={gt`Higher values make menus, dialogs and the composer more solid.`}
        resetAction={
          settings.glassOpacity !== DEFAULT_UNIFIED_SETTINGS.glassOpacity ? (
            <SettingResetButton
              ariaLabel={gt`Reset glass opacity to default`}
              tooltip={gt`Reset to ${{ amount: DEFAULT_UNIFIED_SETTINGS.glassOpacity }}%`}
              onClick={() =>
                updateSettings({ glassOpacity: DEFAULT_UNIFIED_SETTINGS.glassOpacity })
              }
            />
          ) : null
        }
        control={
          <RangeControl
            id="glass-opacity"
            label={gt`Glass opacity`}
            min={MIN_GLASS_OPACITY}
            max={MAX_GLASS_OPACITY}
            step={5}
            value={settings.glassOpacity}
            text={`${settings.glassOpacity}%`}
            onChange={(glassOpacity) => updateSettings({ glassOpacity })}
          />
        }
      />
      <SettingsRow
        {...searchableSetting("shared-panel-width")}
        description={gt`Use one right panel width in every conversation. When off, each conversation keeps its own width.`}
        resetAction={
          settings.sharedPanelWidth !== DEFAULT_UNIFIED_SETTINGS.sharedPanelWidth ? (
            <SettingResetButton
              ariaLabel={gt`Reset shared panel width to default`}
              onClick={() =>
                updateSettings({ sharedPanelWidth: DEFAULT_UNIFIED_SETTINGS.sharedPanelWidth })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={settings.sharedPanelWidth}
            onCheckedChange={(checked) => updateSettings({ sharedPanelWidth: Boolean(checked) })}
            aria-label={gt`Use the same right panel width in every conversation`}
          />
        }
      />
      <AdvancedSettings
        targetIds={[
          searchableSetting("panel-animations").id,
          searchableSetting("environment-identification").id,
        ]}
      >
        <SettingsRow
          {...searchableSetting("panel-animations")}
          description={gt`How long panels take to open and close. At 0 ms they switch at once.`}
          resetAction={
            settings.panelAnimationDurationMs !==
            DEFAULT_UNIFIED_SETTINGS.panelAnimationDurationMs ? (
              <SettingResetButton
                ariaLabel={gt`Reset panel animations to default`}
                tooltip={gt`Reset to ${{ duration: DEFAULT_UNIFIED_SETTINGS.panelAnimationDurationMs }} ms`}
                onClick={() =>
                  updateSettings({
                    panelAnimationDurationMs: DEFAULT_UNIFIED_SETTINGS.panelAnimationDurationMs,
                  })
                }
              />
            ) : null
          }
          control={
            <div className="mh-set-appearance-motion">
              <PanelAnimationsPreview durationMs={settings.panelAnimationDurationMs} />
              <RangeControl
                id="panel-animation-duration"
                label={gt`Panel animation duration`}
                min={MIN_PANEL_ANIMATION_DURATION_MS}
                max={MAX_PANEL_ANIMATION_DURATION_MS}
                step={25}
                value={settings.panelAnimationDurationMs}
                text={gt`${{ duration: settings.panelAnimationDurationMs }} ms`}
                onChange={(panelAnimationDurationMs) =>
                  updateSettings({ panelAnimationDurationMs })
                }
              />
            </div>
          }
        />
        <SettingsRow
          {...searchableSetting("environment-identification")}
          description={environmentIdentificationDescription}
          resetAction={
            settings.environmentIdentificationMode !== DEFAULT_ENVIRONMENT_IDENTIFICATION_MODE ? (
              <SettingResetButton
                ariaLabel={gt`Reset environment identification to default`}
                onClick={() =>
                  updateSettings({
                    environmentIdentificationMode: DEFAULT_ENVIRONMENT_IDENTIFICATION_MODE,
                  })
                }
              />
            ) : null
          }
          control={
            <Select
              value={settings.environmentIdentificationMode}
              onValueChange={(value) => {
                const option = environmentIdentificationOptionList.find(
                  ([optionValue]) => optionValue === value,
                );
                if (option) updateSettings({ environmentIdentificationMode: option[0] });
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Environment identification`}>
                <SelectValue>{environmentIdentificationLabel}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {environmentIdentificationOptionList.map(([value, label]) => (
                  <SelectItem hideIndicator key={value} value={value}>
                    {m(label)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
      </AdvancedSettings>
    </SettingsSection>
  );
}
