import {
  type ModelSelection,
  PROVIDER_DISPLAY_NAMES,
  type ProviderDriverKind,
  type ProviderInstanceId,
  RuntimeMode,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { T, useGT, useMessages } from "gt-react";
import {
  BuildingIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  RotateCcwIcon,
  Settings2Icon,
} from "lucide-react";
import { type ComponentProps, memo, use, useId, useRef, useState } from "react";

import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { DesignStudioContext } from "../design/designStudio";
import { Menu, MenuItem, MenuItemDetail, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ComposerControl, ComposerControlIcon } from "./ComposerControl";
import { focusRequestedPermission, useComposerMenuProps } from "./composerEventScope";
import {
  type ProviderModeNote,
  providerModeNote,
  type RuntimeModeExplanation,
  type RuntimeModeSource,
} from "./composerPermission.logic";
import { resolveModelPickerSelectedModel } from "./ModelPickerContent";
import { ProviderModelPicker } from "./ProviderModelPicker";
import { resolveRuntimeModeOption, runtimeModeConfig } from "./runtimeModeConfig";
import { useComposerMenuState } from "./useComposerMenuState";
import {
  RuntimeModeLimitsTargetContext,
  useProviderRuntimeModeLimits,
} from "../../state/runtimeModeLimits";

export type RuntimeModeOption = ReturnType<typeof resolveRuntimeModeOption>;

/**
 * Where the composer's mode comes from and what limits it. Optional everywhere: without it the
 * Permissions controls show only the modes they are given, as before.
 */
export interface ComposerPermissionDetails {
  readonly explanation: RuntimeModeExplanation;
  readonly driver: ProviderDriverKind | null;
  readonly providerName: string | null;
  readonly projectName: string | null;
  readonly environmentName: string | null;
  /** Drops the draft's own choice (useComposerSelection's restoreRuntimeModeStable). */
  readonly onRestore?: (() => void) | undefined;
  /** Opens Settings at the permission default for this project and machine. */
  readonly onOpenDefaults?: (() => void) | undefined;
}

type Translate = ReturnType<typeof useGT>;

function permissionSourceLabel(
  source: RuntimeModeSource,
  details: Pick<ComposerPermissionDetails, "projectName" | "environmentName">,
  gt: Translate,
): string {
  switch (source) {
    case "thread":
      return gt`Recorded on this conversation`;
    case "pending":
      return gt`Saved with your next message`;
    case "draft":
      return gt`Chosen for this draft`;
    case "project":
      return details.projectName
        ? gt`${{ project: details.projectName }} override`
        : gt`Project override`;
    case "environment":
      return details.environmentName
        ? gt`${{ environment: details.environmentName }} default`
        : gt`Environment default`;
    case "default":
      return gt`Initial default`;
  }
}

function providerModeNoteText(
  note: ProviderModeNote | null,
  details: Pick<ComposerPermissionDetails, "driver" | "providerName">,
  gt: Translate,
): string | null {
  switch (note) {
    case null:
      return null;
    case "claude-full-access":
      return gt`Claude can still ask when its settings disable bypass or require approval.`;
    case "no-auto-review":
      return gt`OpenCode has no automatic review, so Auto asks like Supervised.`;
    case "grok-auto":
      return gt`Actions Grok's review does not approve come to you.`;
    case "grok-no-auto-accept-edits":
      return gt`Grok offers no Auto-accept edits.`;
    case "antigravity-auto":
      return gt`Needs an Antigravity sign-in that provides Auto. Actions its review declines come to you.`;
    case "antigravity-no-auto":
      return gt`Your Antigravity sign-in does not provide Auto.`;
    case "antigravity-full-access":
      return gt`Antigravity can still send its own approval requests.`;
    case "supervised-and-full-access-only":
      return gt`${{ provider: (details.driver && PROVIDER_DISPLAY_NAMES[details.driver]) ?? details.providerName ?? gt`This provider` }} offers only Supervised and Full access.`;
    case "kiro-supervised":
      return gt`Kiro also asks you to review a turn's file changes.`;
    case "fx-auto":
      return gt`Prompts fx still sends come to you.`;
    case "fx-no-auto-accept-edits":
      return gt`fx has no Auto-accept edits.`;
    case "fx-full-access-version":
      return gt`Needs fx 0.0.14 or later.`;
    case "acp-own-tools":
      return gt`This agent runs its own tools; its approval requests are answered by this mode.`;
    case "not-offered":
      return details.providerName
        ? gt`${{ provider: details.providerName }} does not offer this mode.`
        : gt`This provider does not offer this mode.`;
  }
}

/** The mode options to show: every mode, with the provider's or the policy's reason when unavailable. */
function explainedRuntimeModeOptions(
  options: ReadonlyArray<RuntimeModeOption>,
  details: ComposerPermissionDetails,
  messages: ReturnType<typeof useMessages>,
  gt: Translate,
): RuntimeModeOption[] {
  const { cap, choices } = details.explanation;
  return RuntimeMode.literals.map((mode) => {
    const given = options.find((option) => option.mode === mode);
    const unavailable = choices.find((choice) => choice.mode === mode)?.unavailable ?? null;
    // A mode the caller left out stays unavailable even if the explanation disagrees.
    const offered = given !== undefined && unavailable !== "provider";
    const note = providerModeNoteText(providerModeNote(details.driver, mode, offered), details, gt);
    const base = given ?? resolveRuntimeModeOption(mode, messages);
    const capReason =
      unavailable === "cap" && cap
        ? gt`${{ organization: cap.organization }} limits threads to ${{ mode: messages(runtimeModeConfig[cap.mode].label) }}.`
        : undefined;
    const disabledReason = given?.disabledReason ?? capReason ?? (offered ? undefined : note);
    const description = offered && note ? `${base.description} ${note}` : base.description;
    return disabledReason == null
      ? { ...base, description }
      : { ...base, description, disabledReason };
  });
}
export const ComposerFooterModeControls = memo(function ComposerFooterModeControls(props: {
  runtimeMode: RuntimeMode;
  runtimeModeOptions: ReadonlyArray<RuntimeModeOption>;
  size?: "sm" | "xs";
  hidden?: boolean;
  /** How the permissions chip shows: hidden while the thread matches the user's default. */
  accessDisplay?: "label" | "icon" | "hidden";
  /** Draw the icon in the label color, not muted (the mode differs from the user's default). */
  emphasized?: boolean;
  disabled?: boolean;
  /** The mode's source and limits; the chip then names them and flags a blocked or replaced mode. */
  permission?: ComposerPermissionDetails | undefined;
  onRuntimeModeChange: (mode: RuntimeMode) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const size = props.size ?? "sm";
  const accessDisplay = props.accessDisplay ?? "label";
  const composerFloatingLayerProps = useComposerMenuProps();
  const [open, setOpen] = useComposerMenuState(props.hidden);
  const permissionsChipRef = useRef<HTMLButtonElement>(null);
  const designing = use(DesignStudioContext)?.mode === "design";
  const runtimeModeOption =
    props.runtimeModeOptions.find((option) => option.mode === props.runtimeMode) ??
    resolveRuntimeModeOption("approval-required", messages);
  const RuntimeModeIcon = runtimeModeOption.icon;
  const explanation = props.permission?.explanation;
  const attention = explanation?.blocked
    ? gt({ context: "permission mode exceeds a managed policy" })`above the limit`
    : explanation?.replaced
      ? gt({
          context: "permission mode the provider replaced",
        })`instead of ${{ mode: messages(runtimeModeConfig[explanation.requested].label) }}`
      : null;
  // The chip opens the same Permissions toggle used in the model picker and the overflow menu.
  const permissionsTooltip = props.permission
    ? gt`Permissions: ${{ mode: runtimeModeOption.label }} · ${{ source: permissionSourceLabel(props.permission.explanation.source, props.permission, gt) }}. ${{ description: runtimeModeOption.description }}`
    : gt`Permissions: ${{ mode: runtimeModeOption.label }}. ${{ description: runtimeModeOption.description }}`;
  const permissionsChip = (
    <Menu
      open={open}
      onOpenChange={setOpen}
      onOpenChangeComplete={(isOpen) =>
        focusRequestedPermission(isOpen, permissionsChipRef.current)
      }
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              disabled={props.disabled}
              render={
                <ComposerControl
                  ref={permissionsChipRef}
                  data-composer-shortcut="composer.mode"
                  size={size}
                  // Mirrors the model trigger's trailing pe-1 so the gaps on both sides of the chip match.
                  className="ps-1.5"
                  aria-label={
                    attention
                      ? gt`Permissions: ${{ mode: runtimeModeOption.label }}, ${{ status: attention }}`
                      : gt`Permissions: ${{ mode: runtimeModeOption.label }}`
                  }
                />
              }
            />
          }
        >
          <ComposerControlIcon
            icon={RuntimeModeIcon}
            size={size}
            // Match the label, not full foreground: the chip's presence already marks the mode.
            {...(props.emphasized ? { className: "text-current" } : {})}
          />
          <span
            data-composer-control-label
            className={accessDisplay === "icon" ? "sr-only" : undefined}
          >
            {runtimeModeOption.label}
            {attention ? (
              <CircleAlertIcon
                aria-hidden="true"
                data-composer-permission-attention
                className="ms-1 inline size-3 text-warning-foreground"
              />
            ) : null}
            {accessDisplay === "label" ? (
              <ChevronDownIcon
                aria-hidden="true"
                data-composer-control-chevron
                className="mh-control-chevron"
              />
            ) : null}
          </span>
        </TooltipTrigger>
        <TooltipPopup side="top">{permissionsTooltip}</TooltipPopup>
      </Tooltip>
      <MenuPopup align="start" {...composerFloatingLayerProps}>
        <ComposerPermissionsSection
          runtimeMode={props.runtimeMode}
          runtimeModeOptions={props.runtimeModeOptions}
          permission={props.permission}
          onRuntimeModeChange={props.onRuntimeModeChange}
        />
      </MenuPopup>
    </Menu>
  );

  // This mode applies to Code; beside a locked project it would contradict the lock.
  return designing || accessDisplay === "hidden" ? null : permissionsChip;
});

/**
 * Permission modes as one horizontal toggle, with the shown mode named below.
 * Each segment is a real menu radio item, so arrow keys reach it from the rest of the menu
 * and a pick closes the menu. Lives inside a Menu: the permissions chip, the model picker,
 * or the overflow menu.
 */
export function ComposerPermissionsSection(props: {
  runtimeMode: RuntimeMode;
  runtimeModeOptions: ReadonlyArray<RuntimeModeOption>;
  /** Adds the mode's source, its limits, a way back to the inherited mode and the defaults link. */
  permission?: ComposerPermissionDetails | undefined;
  onRuntimeModeChange: (mode: RuntimeMode) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const permission = props.permission;
  const runtimeModeOptions = permission
    ? explainedRuntimeModeOptions(props.runtimeModeOptions, permission, messages, gt)
    : props.runtimeModeOptions;
  // Hover or keyboard focus previews a mode's name and description before a pick.
  const [previewMode, setPreviewMode] = useState<RuntimeMode | null>(null);
  const shownMode = previewMode ?? props.runtimeMode;
  const shown =
    runtimeModeOptions.find((option) => option.mode === shownMode) ??
    resolveRuntimeModeOption("approval-required", messages);
  const descriptionId = useId();
  // Mounted only while a picker is open, so this asks the server again each time one opens.
  useProviderRuntimeModeLimits(use(RuntimeModeLimitsTargetContext), "picker");
  return (
    <div data-composer-permissions className="grid w-72 gap-1.5 px-2 py-1.5">
      <div className="flex min-w-0 items-baseline justify-between gap-2 text-xs">
        <span className="font-medium text-muted-foreground">
          <T>Permissions</T>
        </span>
        {permission ? (
          <span data-composer-permission-source className="truncate text-muted-foreground">
            {permissionSourceLabel(permission.explanation.source, permission, gt)}
          </span>
        ) : null}
      </div>
      <MenuPrimitive.RadioGroup
        aria-label={gt`Permissions`}
        value={props.runtimeMode}
        onValueChange={(value: RuntimeMode) => {
          if (value !== props.runtimeMode) props.onRuntimeModeChange(value);
        }}
        className="flex rounded-lg bg-input/40 p-0.5"
        // Menus navigate with Up/Down only; the row reads horizontally, so Left/Right move too.
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          const items = Array.from(
            event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
          );
          const index = items.findIndex(
            (item) => item === event.currentTarget.ownerDocument.activeElement,
          );
          const next = items[index + (event.key === "ArrowRight" ? 1 : -1)];
          if (index < 0 || !next) return;
          event.preventDefault();
          event.stopPropagation();
          next.focus();
        }}
      >
        {runtimeModeOptions.map((option) => {
          const OptionIcon = option.icon;
          return (
            <MenuPrimitive.RadioItem
              key={option.mode}
              value={option.mode}
              disabled={option.disabledReason !== undefined}
              label={option.label}
              aria-label={option.label}
              aria-describedby={`${descriptionId}-${option.mode}`}
              closeOnClick
              onPointerEnter={() => setPreviewMode(option.mode)}
              onPointerLeave={() => setPreviewMode(null)}
              onFocus={() => setPreviewMode(option.mode)}
              onBlur={() => setPreviewMode(null)}
              className="flex h-6 flex-1 cursor-pointer items-center justify-center text-muted-foreground outline-none first:rounded-l-md last:rounded-r-md data-disabled:cursor-not-allowed data-disabled:opacity-40 data-checked:bg-input/72 data-checked:text-foreground data-highlighted:text-foreground not-data-checked:data-highlighted:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset forced-colors:data-checked:outline-2 forced-colors:data-checked:outline-solid forced-colors:data-checked:-outline-offset-2"
            >
              <OptionIcon aria-hidden="true" className="size-3.5" />
            </MenuPrimitive.RadioItem>
          );
        })}
      </MenuPrimitive.RadioGroup>
      <div className="grid grid-cols-1 gap-0.5">
        <span
          aria-hidden="true"
          className={
            shownMode === props.runtimeMode
              ? "text-foreground text-sm"
              : "text-muted-foreground text-sm"
          }
        >
          {shown.label}
        </span>
        {/* The radio descriptions size the same cell so a longer preview never moves the icons. */}
        <div className="grid min-h-8 grid-cols-1 text-xs leading-4 text-muted-foreground wrap-anywhere">
          {runtimeModeOptions.map((option) => (
            <span
              key={option.mode}
              id={`${descriptionId}-${option.mode}`}
              className="invisible col-start-1 row-start-1"
            >
              {option.disabledReason ?? option.description}
            </span>
          ))}
          <span aria-hidden="true" className="col-start-1 row-start-1">
            {shown.disabledReason ?? shown.description}
          </span>
        </div>
      </div>
      {permission ? (
        <ComposerPermissionConsequence permission={permission} effective={props.runtimeMode} />
      ) : null}
    </div>
  );
}

/** What the shown mode means here: a block or substitution, the policy, its scope and the way back. */
function ComposerPermissionConsequence(props: {
  permission: ComposerPermissionDetails;
  effective: RuntimeMode;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { permission } = props;
  const { explanation } = permission;
  const label = (mode: RuntimeMode) => messages(runtimeModeConfig[mode].label);
  const status = explanation.blocked
    ? explanation.cap
      ? gt`${{ mode: label(explanation.requested) }} is above ${{ organization: explanation.cap.organization }}'s limit. Choose ${{ cap: label(explanation.cap.mode) }} or lower to send.`
      : gt`${{ mode: label(explanation.requested) }} is above the limit. Choose a lower mode to send.`
    : explanation.replaced
      ? permission.providerName
        ? gt`${{ provider: permission.providerName }} runs this as ${{ effective: label(props.effective) }}, not ${{ requested: label(explanation.requested) }}.`
        : gt`Runs as ${{ effective: label(props.effective) }}, not ${{ requested: label(explanation.requested) }}.`
      : null;
  const scope =
    explanation.source === "thread"
      ? gt`Only this conversation. Defaults and other conversations keep their own.`
      : explanation.source === "pending" && explanation.recorded !== null
        ? gt`This conversation stays ${{ mode: label(explanation.recorded) }} until you send.`
        : gt`Applies to this draft. Defaults and existing conversations stay as they are.`;
  const restore = explanation.restore;
  return (
    <>
      {status ? (
        <p
          data-composer-permission-status
          className="flex gap-1.5 text-warning-foreground text-xs leading-4"
        >
          <CircleAlertIcon aria-hidden="true" className="mt-px size-3 shrink-0" />
          <span>{status}</span>
        </p>
      ) : explanation.cap ? (
        <p className="flex gap-1.5 text-muted-foreground text-xs leading-4">
          <BuildingIcon aria-hidden="true" className="mt-px size-3 shrink-0" />
          <span>
            {gt`${{ organization: explanation.cap.organization }} limits threads to ${{ mode: label(explanation.cap.mode) }}.`}
          </span>
        </p>
      ) : null}
      <p className="text-muted-foreground text-xs leading-4">{scope}</p>
      {(restore && permission.onRestore) || permission.onOpenDefaults ? <MenuSeparator /> : null}
      {restore && permission.onRestore ? (
        <MenuItem data-composer-permission-restore onClick={permission.onRestore}>
          <RotateCcwIcon aria-hidden="true" />
          <span className="grid min-w-0">
            <span>
              {restore.to === "recorded"
                ? gt`Keep ${{ mode: label(restore.mode) }}`
                : gt`Use ${{ mode: label(restore.mode) }}`}
            </span>
            {/* Going back can allow more; say so before the click, never after. */}
            {restore.raises ? (
              <span className="text-warning-foreground text-xs">
                {gt`Allows more than ${{ mode: label(explanation.requested) }}.`}
              </span>
            ) : null}
          </span>
          <MenuItemDetail>{permissionSourceLabel(restore.source, permission, gt)}</MenuItemDetail>
        </MenuItem>
      ) : null}
      {permission.onOpenDefaults ? (
        <MenuItem data-composer-permission-defaults onClick={permission.onOpenDefaults}>
          <Settings2Icon aria-hidden="true" />
          <T>Defaults for new conversations</T>
        </MenuItem>
      ) : null}
    </>
  );
}

/**
 * The composer's model picker. It owns the single- and multi-model selection
 * handlers so they are cached against the selection state, not rebuilt on
 * every ChatComposer render.
 */
export function ComposerModelPicker({
  comparePicker,
  multipleModelsEnabled,
  multipleModelSelections,
  onMultipleModelSelectionsChange,
  selectedModelSelection,
  onProviderModelSelect,
  ...pickerProps
}: Omit<
  ComponentProps<typeof ProviderModelPicker>,
  "selectedModels" | "onToggleModel" | "onInstanceModelChange"
> & {
  readonly multipleModelsEnabled: boolean;
  readonly comparePicker?: boolean;
  readonly multipleModelSelections: ReadonlyArray<ModelSelection> | null;
  readonly onMultipleModelSelectionsChange: (
    selections: ReadonlyArray<ModelSelection> | null,
  ) => void;
  readonly selectedModelSelection: ModelSelection;
  readonly onProviderModelSelect: (
    instanceId: ProviderInstanceId,
    model: string,
    options?: { focusComposer?: boolean },
  ) => void;
}) {
  const { instanceEntries, modelOptionsByInstance } = pickerProps;
  const gt = useGT();
  const toggleModel = (instanceId: ProviderInstanceId, model: string) => {
    const current = multipleModelSelections ?? [selectedModelSelection];
    const matchesModel = (selection: ModelSelection) => {
      if (selection.instanceId !== instanceId) return false;
      const entry = instanceEntries.find((entry) => entry.instanceId === selection.instanceId);
      const resolvedModel = resolveModelPickerSelectedModel({
        driverKind: entry?.driverKind,
        model: selection.model,
        options: modelOptionsByInstance?.get(selection.instanceId) ?? [],
      });
      return (resolvedModel?.slug ?? selection.model) === model;
    };
    const exists = current.some(matchesModel);
    const next = exists
      ? current.filter((selection) => !matchesModel(selection))
      : [...current, createModelSelection(instanceId, model)];
    if (next.length > 1) {
      onMultipleModelSelectionsChange(next);
    } else {
      onMultipleModelSelectionsChange(null);
      const remaining = next[0] ?? selectedModelSelection;
      onProviderModelSelect(remaining.instanceId, remaining.model, {
        focusComposer: false,
      });
    }
  };
  return (
    <ProviderModelPicker
      {...pickerProps}
      startComparing={Boolean(comparePicker && multipleModelsEnabled)}
      {...(multipleModelSelections !== null
        ? {
            triggerLabel: gt`Model settings and comparison`,
            triggerContent: <Settings2Icon aria-hidden className="size-4" />,
            triggerClassName: "group/model-trigger cq-launch-settings",
          }
        : {})}
      {...(multipleModelsEnabled
        ? {
            ...(multipleModelSelections !== null
              ? { selectedModels: multipleModelSelections }
              : {}),
            onToggleModel: toggleModel,
          }
        : {})}
      onInstanceModelChange={(instanceId, model) => {
        onMultipleModelSelectionsChange(null);
        onProviderModelSelect(instanceId, model, { focusComposer: false });
      }}
    />
  );
}
