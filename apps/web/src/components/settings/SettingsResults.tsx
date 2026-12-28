import "./SettingsResults.css";

import {
  isManagedSettingPath,
  PREVIEW_ZOOM_LEVELS,
  type ClientSettings,
  type PreviewAppearancePreference,
  type PreviewViewportSetting,
  type ServerSettings,
} from "@t3tools/contracts";
import {
  findSearchTokenRanges,
  foldSearchQuery,
  splitSearchText,
} from "@t3tools/shared/paletteSearch";
import { PREVIEW_VIEWPORT_PRESETS } from "@t3tools/shared/previewViewport";
import { Link } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, plural, part as gtPart, type Msg } from "gt-react";
import {
  ArrowUpRightIcon,
  ChevronRightIcon,
  FolderIcon,
  LayersIcon,
  MonitorIcon,
  PencilIcon,
  ServerIcon,
  type LucideIcon,
} from "lucide-react";
import { useId, type ReactNode } from "react";

import { isElectron } from "../../env";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { FEATURE_OPTIONS } from "../features/featureOptions";
import { Button } from "../ui/button";
import { Kbd, KbdGroup } from "../ui/kbd";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import {
  buildKeybindingRows,
  whenAstToExpression,
  whenSummary,
  type KeybindingRow,
} from "./KeybindingsSettings.logic";
import { KeyCaps } from "./KeybindingsEditor";
import { PreviewPositionSelect } from "./FinishedSitePreferences";
import { ScopedSwitch } from "./ScopedSwitch";
import { isProjectScopedSettingKey } from "./scopedSettings";
import { SettingsPageContainer, SettingsResultsContext } from "./settingsLayout";
import {
  groupSettingsResults,
  resolveShortcutResult,
  SETTINGS_RESULTS_ID,
  settingsResultId,
  shortcutResultCommand,
  type SettingsResultGroup,
} from "./SettingsResults.logic";
import { SETTINGS_DEVICE_ONLY_PATHS } from "./SettingsScopeBar";
import { useOptionalSettingsScope, useSettingsScope } from "./SettingsScopeContext";
import {
  type SettingsPath,
  SETTINGS_SECTION_LABELS,
  settingsItemFeature,
  type SettingsSearchItem,
} from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useScopedSettingsWriteAllowed,
  useUpdateScopedSettings,
} from "./useScopedSettings";
import { useSettingsFeatures } from "./useSettingsFeatures";
import { useShortcutScope } from "./useShortcutScope";

import { SETTINGS_SECTION_ICONS } from "./settingsSectionIcons";

type BooleanKey<Settings> = {
  [Key in keyof Settings]-?: Settings[Key] extends boolean ? Key : never;
}[keyof Settings];

interface ControlProps {
  readonly title: string;
  /** Its page would let this app and the selected scope change it. */
  readonly allowed: boolean;
}

/**
 * A setting that edits in place, as its own page edits it. Anything else opens on its page, so
 * an entry needs the same value, write path and limits as the page's row.
 */
interface ResultControl {
  /** On this device alone, or wherever the selected scope keeps it. */
  readonly kept: "device" | "scope";
  /** Only the desktop app can change it. */
  readonly desktopOnly?: boolean;
  /** The line its page shows under its name. */
  readonly description: (projectScope: boolean) => string;
  readonly render: (props: ControlProps) => ReactNode;
}

const RESULT_CONTROLS: Readonly<Record<string, ResultControl | undefined>> = {
  "agent-browser-access": {
    kept: "scope",
    description: (projectScope) =>
      projectScope
        ? msg(
            "Allow agents in this project to use the shared browser. Applies when the agent session next starts.",
          )
        : msg("Allow agents to use the shared browser. Projects can override it."),
    render: (props) => <ScopedSettingSwitch {...props} setting="enableAgentBrowserAccess" />,
  },
  "browser-open-ready-site": {
    kept: "scope",
    description: () => msg("Show finished sites in Preview when the agent is done."),
    render: (props) => <ScopedSettingSwitch {...props} setting="openPreviewWhenSiteReady" />,
  },
  "browser-preview-position": {
    kept: "device",
    description: () => msg("Where Preview opens a finished website."),
    render: ({ title, allowed }) =>
      allowed ? <PreviewPositionSelect title={title} /> : <PreviewPositionValue />,
  },
  "browser-auto-show-floating-preview": {
    kept: "device",
    desktopOnly: true,
    description: () =>
      msg(
        "Show the floating preview when an agent opens a browser or device, unless the agent asks not to, and when you close the right panel.",
      ),
    render: (props) => <DeviceSwitch {...props} setting="browserAutoShowFloatingPreview" />,
  },
  "browser-default-viewport": {
    kept: "device",
    desktopOnly: true,
    description: () =>
      msg("Tab size for you and agents. Fill fits the panel; other sizes show the device toolbar."),
    render: () => <ViewportValue />,
  },
  "browser-default-zoom": {
    kept: "device",
    desktopOnly: true,
    description: () => msg("Page zoom for new tabs."),
    render: (props) => <ZoomSelect {...props} />,
  },
  "browser-default-appearance": {
    kept: "device",
    desktopOnly: true,
    description: () =>
      msg("The color scheme pages are asked to use. System follows your operating system."),
    render: (props) => <PreviewAppearanceSelect {...props} />,
  },
  "browser-recording-key-presses": {
    kept: "device",
    desktopOnly: true,
    description: () =>
      msg("Show pressed keys and shortcuts in new recordings. Password fields are left out."),
    render: (props) => <DeviceSwitch {...props} setting="browserRecordingShowKeyPresses" />,
  },
  "browser-recording-mouse-presses": {
    kept: "device",
    desktopOnly: true,
    description: () => msg("Highlight mouse presses and held buttons in new recordings."),
    render: (props) => <DeviceSwitch {...props} setting="browserRecordingShowMousePresses" />,
  },
  "hide-whitespace-changes": {
    kept: "device",
    description: () =>
      msg("Leaves out lines where only spacing changed. A diff can still show them."),
    render: (props) => <DeviceSwitch {...props} setting="diffIgnoreWhitespace" />,
  },
  "unpin-confirmation": {
    kept: "device",
    description: () => msg("Asks before a conversation leaves the pinned section."),
    render: (props) => <DeviceSwitch {...props} setting="confirmThreadUnpin" />,
  },
  "archive-confirmation": {
    kept: "device",
    description: () => msg("Needs a second click on Archive in the sidebar."),
    render: (props) => <DeviceSwitch {...props} setting="confirmThreadArchive" />,
  },
  "delete-confirmation": {
    kept: "device",
    description: () => msg("Asks before a conversation and its history are deleted."),
    render: (props) => <DeviceSwitch {...props} setting="confirmThreadDelete" />,
  },
  "terminal-close-confirmation": {
    kept: "device",
    description: () => msg("Asks before a terminal closes and what runs in it stops."),
    render: (props) => <DeviceSwitch {...props} setting="confirmTerminalClose" />,
  },
};

const PREVIEW_APPEARANCE_LABELS: Readonly<Record<PreviewAppearancePreference, string | Msg>> = {
  system: msg({ context: "appearance follows the system" })`System`,
  light: msg({ context: "appearance" })`Light`,
  dark: msg({ context: "appearance" })`Dark`,
};

const zoomLabel = (zoomFactor: number) => `${Math.round(zoomFactor * 100)}%`;

// A row picked by pointer or Tab is already in view; scrolling it could move it from under the click.
const rowsInView = new WeakSet<Element>();

function revealResult(row: HTMLElement | null) {
  if (row === null || rowsInView.delete(row)) return;
  row.scrollIntoView({ block: "nearest" });
}

function Marked({ text, query }: { readonly text: string; readonly query: string }) {
  return splitSearchText(text, findSearchTokenRanges(text, foldSearchQuery(query))).map((part) =>
    part.highlighted ? <mark key={part.start}>{part.text}</mark> : part.text,
  );
}

function ValueText({ children }: { readonly children: ReactNode }) {
  return <span data-settings-result-value="">{children}</span>;
}

function OnOff({ on }: { readonly on: boolean }) {
  const gt = useGT();
  return on
    ? gt({ context: "a setting that is turned on" })`On`
    : gt({ context: "a setting that is turned off" })`Off`;
}

function DeviceSwitch({
  title,
  allowed,
  setting,
}: ControlProps & { readonly setting: BooleanKey<ClientSettings> }) {
  const checked = useClientSettings((settings) => settings[setting]);
  if (!allowed) {
    return (
      <ValueText>
        <OnOff on={checked} />
      </ValueText>
    );
  }
  return (
    <Switch
      checked={checked}
      aria-label={title}
      onCheckedChange={(next) => void updateClientSettings({ [setting]: Boolean(next) })}
    />
  );
}

/** Saved where the selected scope keeps it, with the limits its page's row has. */
function ScopedSettingSwitch({
  title,
  allowed,
  setting,
}: ControlProps & { readonly setting: BooleanKey<ServerSettings> }) {
  const gt = useGT();
  const { scope, connectedEnvironments } = useSettingsScope();
  const checked = useScopedSettings((settings) => settings[setting]);
  const mixed = useScopedSettingsMixed([setting]);
  const writeAllowed = useScopedSettingsWriteAllowed();
  const updateSettings = useUpdateScopedSettings();
  const projectScope = scope.kind === "project" || scope.kind === "checkout";
  const managed = connectedEnvironments.some((environment) => {
    const policy = environment.serverConfig?.managedPolicy;
    return policy !== undefined && isManagedSettingPath(policy, setting);
  });
  if (
    !allowed ||
    !writeAllowed ||
    managed ||
    (projectScope && !isProjectScopedSettingKey(setting))
  ) {
    return (
      <ValueText>
        {mixed ? (
          gt({ context: "a setting's value differs between environments" })`Mixed`
        ) : (
          <OnOff on={checked} />
        )}
      </ValueText>
    );
  }
  return (
    <ScopedSwitch
      settingKeys={[setting]}
      aria-label={title}
      checked={checked}
      onCheckedChange={(enabled) => updateSettings({ [setting]: Boolean(enabled) })}
    />
  );
}

function PreviewPositionValue() {
  const gt = useGT();
  const position = useClientSettings((settings) => settings.browserPreviewPosition);
  return (
    <ValueText>
      {position === "expanded"
        ? gt({ context: "the preview panel fills the window" })`Expanded`
        : gt`Beside chat`}
    </ValueText>
  );
}

function ZoomSelect({ title, allowed }: ControlProps) {
  const zoomFactor = useClientSettings((settings) => settings.browserDefaultZoomFactor);
  if (!allowed) return <ValueText>{zoomLabel(zoomFactor)}</ValueText>;
  return (
    <Select
      value={String(zoomFactor)}
      onValueChange={(value) => {
        const next = PREVIEW_ZOOM_LEVELS.find((level) => String(level) === value);
        if (next !== undefined) void updateClientSettings({ browserDefaultZoomFactor: next });
      }}
    >
      <SelectTrigger size="sm" className="w-auto min-w-0" aria-label={title}>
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
  );
}

function PreviewAppearanceSelect({ title, allowed }: ControlProps) {
  const m = useMessages();
  const appearance = useClientSettings((settings) => settings.browserDefaultAppearance);
  if (!allowed) return <ValueText>{m(PREVIEW_APPEARANCE_LABELS[appearance])}</ValueText>;
  return (
    <Select
      value={appearance}
      onValueChange={(value) => {
        if (value === "system" || value === "light" || value === "dark") {
          void updateClientSettings({ browserDefaultAppearance: value });
        }
      }}
    >
      <SelectTrigger size="sm" className="w-auto min-w-0" aria-label={title}>
        <SelectValue>{m(PREVIEW_APPEARANCE_LABELS[appearance])}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        {Object.entries(PREVIEW_APPEARANCE_LABELS).map(([value, label]) => (
          <SelectItem hideIndicator key={value} value={value}>
            {m(label)}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function viewportLabel(viewport: PreviewViewportSetting, fill: string, responsive: string) {
  if (viewport._tag === "fill") return fill;
  const preset =
    viewport._tag === "preset"
      ? PREVIEW_VIEWPORT_PRESETS.find((candidate) => candidate.id === viewport.presetId)
      : undefined;
  return `${preset?.label ?? responsive} · ${viewport.width} × ${viewport.height}`;
}

/** Sizes are typed in on the page, so the value only shows here. */
function ViewportValue() {
  const gt = useGT();
  const viewport = useClientSettings((settings) => settings.browserDefaultViewport);
  return <ValueText>{viewportLabel(viewport, gt`Fill panel`, gt`Responsive`)}</ValueText>;
}

function ShortcutKeys({
  row,
  active,
}: {
  readonly row: KeybindingRow | null;
  readonly active: boolean;
}) {
  if (row === null || row.isUnassigned) {
    return (
      <ValueText>
        <T context="keyboard shortcut with no key assigned">Unassigned</T>
      </ValueText>
    );
  }
  return <KeyCaps keys={row.binding.shortcut} size={active ? "large" : "row"} />;
}

function ScopeLabel({ icon: Icon, label }: { readonly icon: LucideIcon; readonly label: string }) {
  return (
    <>
      <Icon aria-hidden />
      <span>{label}</span>
    </>
  );
}

interface ShortcutRows {
  readonly shared: ReadonlyArray<KeybindingRow>;
  readonly project: ReadonlyArray<KeybindingRow> | null;
  readonly projectLabel: string | null;
}

interface ResultRowProps {
  readonly item: SettingsSearchItem;
  readonly index: number;
  readonly active: boolean;
  readonly query: string;
  readonly shortcuts: ShortcutRows;
  readonly featureSettings: ReturnType<typeof useSettingsFeatures>;
  readonly onChoose: (item: SettingsSearchItem, showAll?: SettingsPath) => void;
  readonly onActivate: (index: number) => void;
}

function ResultRow({
  item,
  index,
  active,
  query,
  shortcuts,
  featureSettings,
  onChoose,
  onActivate,
}: ResultRowProps) {
  const gt = useGT();
  const m = useMessages();
  const noteId = useId();
  const context = useOptionalSettingsScope();
  const scopeKind = context?.scope.kind ?? "all";
  const projectScope = scopeKind === "project" || scopeKind === "checkout";
  const title = m(item.title);
  const command = shortcutResultCommand(item);
  const shortcut = command
    ? resolveShortcutResult(command, shortcuts.shared, shortcuts.project)
    : null;
  const control = command ? undefined : RESULT_CONTROLS[item.id];

  let note: string | null = null;
  let scope: ReactNode = null;
  let value: ReactNode = <ChevronRightIcon aria-hidden data-settings-result-go="" />;
  if (shortcut) {
    const when = shortcut.row?.binding.whenAst;
    note = when
      ? (whenSummary(when, m) ?? whenAstToExpression(when))
      : command === "preview.toggle"
        ? gt`Show or hide Preview beside your chat.`
        : null;
    scope = shortcut.projectOwned ? (
      <ScopeLabel icon={FolderIcon} label={shortcuts.projectLabel ?? gt`This project`} />
    ) : (
      <ScopeLabel icon={LayersIcon} label={gt`All projects`} />
    );
    value = (
      <>
        <ShortcutKeys row={shortcut.row} active={active} />
        {active ? (
          <Button
            aria-label={gt`Edit shortcut for ${{ command: title }}`}
            onClick={() => onChoose(item)}
          >
            <PencilIcon aria-hidden />
            {gt`Edit`}
          </Button>
        ) : null}
      </>
    );
  } else if (control) {
    note = m(control.description(projectScope));
    const allowed =
      (!control.desktopOnly || isElectron) &&
      (control.kept === "scope" ||
        !projectScope ||
        item.scope === null ||
        SETTINGS_DEVICE_ONLY_PATHS.has(item.to));
    value = control.render({ title, allowed });
    if (control.kept === "device") {
      scope = <ScopeLabel icon={MonitorIcon} label={gt`This device`} />;
    } else if (context && context.scope.kind !== "unavailable") {
      scope = (
        <ScopeLabel
          icon={projectScope ? FolderIcon : scopeKind === "environment" ? ServerIcon : LayersIcon}
          label={context.scope.label}
        />
      );
    }
  }

  const feature = settingsItemFeature(item);
  const featureOn = feature === null || featureSettings.features[feature];
  if (feature && item.to === "/settings/features") {
    note = m(FEATURE_OPTIONS[feature].description);
    value = (
      <ValueText>
        <OnOff on={featureOn} />
      </ValueText>
    );
  }
  if (feature && !featureOn) {
    const name = m(FEATURE_OPTIONS[feature].label);
    if (item.to !== "/settings/features") note = gt`Part of ${{ feature: name }}, which is off.`;
    value = featureSettings.canChange(feature) ? (
      <Button
        size="sm"
        variant="outline"
        aria-label={gt`Enable ${{ feature: name }}`}
        onClick={(event) => {
          // This button leaves once the feature is on, so the row's name takes the focus.
          event.currentTarget
            .closest("[data-settings-result]")
            ?.querySelector<HTMLElement>("[data-settings-result-open]")
            ?.focus();
          featureSettings.save({ [feature]: true });
        }}
      >
        {gt`Enable`}
      </Button>
    ) : (
      <ValueText>
        <OnOff on={false} />
      </ValueText>
    );
  }

  return (
    <div
      role="row"
      ref={active ? revealResult : undefined}
      data-settings-result=""
      data-active={active || undefined}
      onPointerDown={(event) => {
        if (active) return;
        rowsInView.add(event.currentTarget);
        onActivate(index);
      }}
      onFocus={(event) => {
        if (active) return;
        rowsInView.add(event.currentTarget);
        onActivate(index);
      }}
    >
      <div
        role="gridcell"
        id={settingsResultId(item)}
        aria-selected={active}
        data-settings-result-main=""
      >
        <button
          type="button"
          data-settings-result-open=""
          aria-describedby={note ? noteId : undefined}
          onClick={() => onChoose(item)}
        >
          <Marked text={title} query={query} />
        </button>
        {note ? (
          <span id={noteId} data-settings-result-note="">
            <Marked text={note} query={query} />
          </span>
        ) : null}
      </div>
      <div role="gridcell" data-settings-result-scope="">
        {scope}
      </div>
      <div role="gridcell" data-settings-result-control="">
        {value}
      </div>
    </div>
  );
}

function ResultGroup({
  group,
  activeIndex,
  ...rowProps
}: Omit<ResultRowProps, "item" | "index" | "active"> & {
  readonly group: SettingsResultGroup;
  readonly activeIndex: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const headingId = useId();
  const Icon = SETTINGS_SECTION_ICONS[group.to];
  const section = m(SETTINGS_SECTION_LABELS[group.to]);
  const first = group.entries[0];
  return (
    <div role="rowgroup" aria-labelledby={headingId} data-settings-results-group="">
      <div role="row">
        <div role="gridcell" aria-colspan={3} className="mh-set-section-head">
          <div>
            <h2 id={headingId}>
              <Icon aria-hidden />
              {section}
            </h2>
          </div>
          <Link
            to={group.to}
            data-settings-results-more=""
            aria-label={gt`Show all ${{ section }} settings`}
            onClick={(event) => {
              if (!first || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
                return;
              event.preventDefault();
              rowProps.onChoose(first.item, group.to);
            }}
          >
            {gt`Show all`}
            <ArrowUpRightIcon aria-hidden />
          </Link>
        </div>
      </div>
      {group.entries.map(({ item, index }) => (
        <ResultRow
          key={item.id}
          item={item}
          index={index}
          active={index === activeIndex}
          {...rowProps}
        />
      ))}
    </div>
  );
}

function ResultHints({ onClear }: { readonly onClear: () => void }) {
  const gt = useGT();
  return (
    <div data-settings-results-hints="">
      <span data-settings-results-key="">
        <KbdGroup>
          <Kbd>↑</Kbd>
          <Kbd>↓</Kbd>
        </KbdGroup>
        {gt`Move`}
      </span>
      <span data-settings-results-key="">
        <Kbd>Enter</Kbd>
        {gt`Open setting`}
      </span>
      <Button variant="ghost" size="xs" onClick={onClear}>
        <Kbd>Esc</Kbd>
        {gt`Clear search`}
      </Button>
    </div>
  );
}

/**
 * Settings that match a search, by the page each lives on, in place of the page. The search
 * field keeps the keyboard: it moves `activeIndex` through `results` and names the active
 * result with `aria-activedescendant`, so a result's own controls stay one Tab away.
 */
export function SettingsResults({
  query,
  results,
  activeIndex,
  onChoose,
  onActivate,
  onClear,
}: {
  readonly query: string;
  readonly results: readonly SettingsSearchItem[];
  readonly activeIndex: number;
  readonly onChoose: (item: SettingsSearchItem, showAll?: SettingsPath) => void;
  readonly onActivate: (index: number) => void;
  readonly onClear: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const shortcutScope = useShortcutScope();
  const featureSettings = useSettingsFeatures();
  const shown = query.trim();
  const hasShortcuts = results.some((item) => shortcutResultCommand(item) !== null);
  const shortcuts: ShortcutRows = {
    shared: hasShortcuts
      ? buildKeybindingRows(shortcutScope.globalBindings, navigator.platform, undefined, m)
      : [],
    project:
      hasShortcuts && shortcutScope.projectSelected
        ? buildKeybindingRows(shortcutScope.projectBindings, navigator.platform, undefined, m)
        : null,
    projectLabel: shortcutScope.projectLabel,
  };
  const summary = gt`${plural(
    { count: results.length },
    {
      one: gtPart`${{ count: results.length }} setting`,
      other: gtPart`${{ count: results.length }} settings`,
    },
  )} for “${{ query: shown }}”`;

  return (
    <SettingsResultsContext value>
      <SettingsPageContainer title={gt`Search results`} description={summary}>
        <p role="status" className="sr-only">
          {summary}
        </p>
        {results.length === 0 ? (
          <p className="mh-set-empty">
            {gt`No settings match “${{ query: shown }}”. Try another word, or clear the search.`}
          </p>
        ) : (
          <div
            role="grid"
            id={SETTINGS_RESULTS_ID}
            aria-label={gt`Search results`}
            data-settings-results=""
          >
            {groupSettingsResults(results).map((group) => (
              <ResultGroup
                key={group.to}
                group={group}
                activeIndex={activeIndex}
                query={shown}
                shortcuts={shortcuts}
                featureSettings={featureSettings}
                onChoose={onChoose}
                onActivate={onActivate}
              />
            ))}
          </div>
        )}
        <ResultHints onClear={onClear} />
      </SettingsPageContainer>
    </SettingsResultsContext>
  );
}
