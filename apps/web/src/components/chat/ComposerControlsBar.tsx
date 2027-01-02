import type { ChatComposerProps } from "./ChatComposer";
import type { PromptUltrathink } from "./TraitsPicker";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { type AppModelOption } from "../../modelSelection";
import { useGT, useMessages } from "gt-react";
import { CircleAlertIcon } from "lucide-react";
import type { Ref } from "react";
import { shortcutLabelForCommand } from "../../keybindings";
import { CompactComposerControlsMenu } from "./CompactComposerControlsMenu";
import { ComposerAgentReports, type AgentReportId } from "./ComposerAgentReports";
import { DesignModeSwitch } from "../design/DesignModeSwitch";
import { ComposerControl } from "./ComposerControl";
import {
  ComposerFooterModeControls,
  ComposerModelPicker,
  type ComposerPermissionDetails,
  type RuntimeModeOption,
} from "./ComposerFooterControls";
import {
  type EnvironmentId,
  type ModelSelection,
  type ProjectRole,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type RuntimeMode,
  type ServerProvider,
} from "@t3tools/contracts";
import type { EffortDisplay } from "@t3tools/contracts/settings";
import { cn } from "~/lib/utils";
import { resolveComposerTraitsInput } from "./composerProviderState";
import { useApplyThreadModelPick } from "./useApplyThreadModelPick";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  ComposerEffortColumn,
  ComposerOptionsSection,
  ComposerPickerFooter,
  describeComposerEffort,
} from "./ComposerModelEffort";
import type { useComposerProviderModel } from "./useComposerProviderModel";
import { resolveComposerControlsOwnership } from "./composerControlsOwnership";
import { MobileComposerSetting } from "./MobileComposerSheet";
import { RolePermissionControl } from "../roles/RolePermissionControl";
import type { GetProviderNotice } from "../roles/roleProtection.logic";
import "./ComposerControlsBar.css";

/**
 * The composer footer controls: the model picker (which also holds effort, speed and
 * permissions), mode controls and the overflow menu for blocks that do not fit. Rendered in the
 * expanded footer or the resting controls host.
 */
// Model and effort share one trigger; it stays filled while its popup is open.
const MODEL_TRIGGER_STATES = "data-popup-open:bg-accent data-popup-open:text-foreground";

export function ComposerControlsBar(props: {
  cycleModeRef: Ref<() => boolean>;
  tickets?: { selected: boolean; select: (active: boolean) => void } | undefined;
  canOperateThread: boolean;
  environmentId: EnvironmentId;
  workspaceCwd: string | null;
  routeKind: ChatComposerProps["routeKind"];
  routeThreadRef: ChatComposerProps["routeThreadRef"];
  draftId: ChatComposerProps["draftId"];
  selectedProvider: ProviderDriverKind;
  selectedInstanceId: ProviderInstanceId;
  selectedModel: string;
  selectedProviderModels: ServerProvider["models"];
  composerModelOptions: ReturnType<typeof useComposerProviderModel>["composerModelOptions"];
  reportedModelSelection: ChatComposerProps["reportedModelSelection"];
  promptUltrathink: PromptUltrathink;
  onPromptEdit: (edit: (prompt: string) => string) => void;
  effortDisplay: EffortDisplay;
  /** The strip under the card names the permissions, so the row does not repeat them. */
  permissionsShownInStrip: boolean;
  permission?: ComposerPermissionDetails | undefined;
  /** The role this chat belongs to. Its saved permission replaces the chat's own everywhere here. */
  role?: ProjectRole | undefined;
  roleLockedReason?: string | undefined;
  /** It isn't known yet whether this chat has a role, so its permissions can't change. */
  roleLoading: boolean;
  compatibleRuntimeMode: RuntimeMode;
  defaultRuntimeMode: RuntimeMode | undefined;
  compatibleRuntimeModeOptions: ReadonlyArray<RuntimeModeOption>;
  handleRuntimeModeChange: (mode: RuntimeMode) => void;
  composerControlsCollapsed: boolean;
  composerControlsHidden: boolean;
  /** A phone lists every control by name in its options sheet, so none overflows. */
  inSheet?: boolean;
  restingHiddenBlockCount: number;
  iconOnlyBlockCount: number;
  showProviderUnavailable: boolean;
  providerSetupInstanceId: ProviderInstanceId | undefined;
  onOpenProviderSetup: ChatComposerProps["onOpenProviderSetup"];
  onAddProvider: (() => void) | undefined;
  providerCatalogPending: boolean;
  isSendBusy: boolean;
  multipleModelsEnabled: boolean;
  comparePicker?: boolean;
  multipleModelSelections: ChatComposerProps["multipleModelSelections"];
  onMultipleModelSelectionsChange: ChatComposerProps["onMultipleModelSelectionsChange"];
  selectedModelSelection: ModelSelection;
  onProviderModelSelect: ChatComposerProps["onProviderModelSelect"];
  activeThreadModelSelection: ChatComposerProps["activeThreadModelSelection"];
  selectedModelForPickerWithCustomFallback: string;
  lockedProvider: ChatComposerProps["lockedProvider"];
  lockedContinuationGroupKey: string | null;
  providerInstanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  keybindings: ChatComposerProps["keybindings"];
  modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>;
  terminalOpen: boolean;
  modelPickerOpen: boolean;
  onModelPickerOpenChange: (open: boolean) => void;
  modelPickerIconClassName: string | undefined;
  getModelDisabledReason: ChatComposerProps["getModelDisabledReason"];
  /** Flags agents that can't hold this chat's read-only role. */
  getProviderNotice?: GetProviderNotice | undefined;
  /** Reported capabilities this conversation cannot use right now, with the reason. */
  agentReportsOff?: Partial<Record<AgentReportId, string>> | undefined;
}) {
  const {
    environmentId,
    routeKind,
    routeThreadRef,
    draftId,
    selectedProvider,
    selectedInstanceId,
    selectedModel,
    selectedProviderModels,
    composerModelOptions,
    reportedModelSelection,
    promptUltrathink,
    onPromptEdit,
    compatibleRuntimeMode,
    defaultRuntimeMode,
    compatibleRuntimeModeOptions,
    handleRuntimeModeChange,
    composerControlsCollapsed,
    composerControlsHidden,
    restingHiddenBlockCount: measuredHiddenBlockCount,
    iconOnlyBlockCount,
    showProviderUnavailable,
    providerSetupInstanceId,
    onOpenProviderSetup,
    onAddProvider,
    providerCatalogPending,
    isSendBusy,
    multipleModelsEnabled,
    comparePicker,
    multipleModelSelections,
    onMultipleModelSelectionsChange,
    selectedModelSelection,
    onProviderModelSelect,
    activeThreadModelSelection,
    selectedModelForPickerWithCustomFallback,
    lockedProvider,
    lockedContinuationGroupKey,
    providerInstanceEntries,
    keybindings,
    modelOptionsByInstance,
    terminalOpen,
    modelPickerOpen,
    onModelPickerOpenChange,
    modelPickerIconClassName,
    getModelDisabledReason,
  } = props;
  const accessMatchesDefault =
    compatibleRuntimeMode === defaultRuntimeMode &&
    !props.permission?.explanation.blocked &&
    !props.permission?.explanation.replaced;
  const {
    accessDisplay,
    showModeBlock,
    hiddenBlockCount: restingHiddenBlockCount,
    hiddenBlockIds: hiddenRestingBlockIds,
    overflowShowsPermissions,
    pickerOwnsModeShortcut,
  } = resolveComposerControlsOwnership({
    canOperateThread: props.canOperateThread,
    // The model picker leaves a role's permission out, so its own control always shows.
    matchesDefault: accessMatchesDefault && !props.role,
    shownInStrip: props.permissionsShownInStrip,
    collapsed: composerControlsCollapsed,
    measuredHiddenBlockCount,
  });
  const controlSize = composerControlsCollapsed ? "xs" : "sm";
  const gt = useGT();
  const m = useMessages();
  const applyThreadModelPick = useApplyThreadModelPick();
  const applyRouteThreadModelPick = useStableCallback(() => applyThreadModelPick(routeThreadRef));
  const traitsInput = resolveComposerTraitsInput({
    provider: selectedProvider,
    instanceId: selectedInstanceId,
    ...(routeKind === "server"
      ? { threadRef: routeThreadRef, onDraftModelOptionsChange: applyRouteThreadModelPick }
      : {}),
    ...(routeKind === "draft" && draftId ? { draftId } : {}),
    model: selectedModel,
    models: selectedProviderModels,
    modelOptions: composerModelOptions?.[selectedInstanceId],
    reportedModelSelection,
    promptUltrathink,
    onPromptEdit,
  });
  const effort = describeComposerEffort(traitsInput, props.effortDisplay, controlSize, m);
  const rolePermission = (iconOnly: boolean, hidden: boolean) =>
    props.role && (
      <RolePermissionControl
        environmentId={environmentId}
        role={props.role}
        modelSelection={selectedModelSelection}
        disabledReason={props.roleLockedReason}
        size={controlSize}
        iconOnly={iconOnly}
        hidden={hidden}
        shortcut
      />
    );
  const restingBlockDefs = showModeBlock
    ? [
        {
          id: "mode",
          content: rolePermission(
            accessDisplay === "icon",
            composerControlsHidden || restingHiddenBlockCount > 0,
          ) ?? (
            <ComposerFooterModeControls
              runtimeMode={compatibleRuntimeMode}
              permission={props.permission}
              runtimeModeOptions={compatibleRuntimeModeOptions}
              size={controlSize}
              hidden={composerControlsHidden || restingHiddenBlockCount > 0}
              accessDisplay={accessDisplay}
              emphasized={!accessMatchesDefault}
              disabled={props.roleLoading}
              onRuntimeModeChange={handleRuntimeModeChange}
            />
          ),
        },
      ]
    : [];
  const agentName = providerInstanceEntries.find(
    (entry) => entry.instanceId === selectedInstanceId,
  )?.displayName;
  // Its own element, so typing (which rebuilds the controls around it) leaves it cached.
  const composerModelPicker = (
    <ComposerModelPicker
      environmentId={environmentId}
      workspaceCwd={props.workspaceCwd}
      compact={false}
      isComposerOwned
      // The trigger grows away from this edge when its model or effort label changes.
      popupAlign={composerControlsCollapsed ? "start" : "end"}
      disabled={providerCatalogPending || isSendBusy}
      multipleModelsEnabled={multipleModelsEnabled}
      comparePicker={Boolean(comparePicker)}
      multipleModelSelections={multipleModelSelections}
      onMultipleModelSelectionsChange={onMultipleModelSelectionsChange}
      selectedModelSelection={selectedModelSelection}
      onProviderModelSelect={onProviderModelSelect}
      activeInstanceId={
        providerCatalogPending
          ? (activeThreadModelSelection?.instanceId ?? selectedInstanceId)
          : selectedInstanceId
      }
      model={
        providerCatalogPending
          ? (activeThreadModelSelection?.model ?? selectedModelForPickerWithCustomFallback)
          : selectedModelForPickerWithCustomFallback
      }
      lockedProvider={lockedProvider}
      lockedContinuationGroupKey={lockedContinuationGroupKey}
      instanceEntries={providerInstanceEntries}
      keybindings={keybindings}
      modelOptionsByInstance={modelOptionsByInstance}
      size={controlSize}
      triggerClassName={cn(
        "group/model-trigger",
        MODEL_TRIGGER_STATES,
        composerControlsCollapsed ? "min-w-13 shrink text-xs!" : "min-w-9",
      )}
      triggerSuffix={effort.suffix}
      currentEffort={effort.effortLabel}
      triggerDetail={effort.detail}
      triggerShortcuts={
        pickerOwnsModeShortcut ? "composer.effort composer.mode" : "composer.effort"
      }
      effortColumn={<ComposerEffortColumn traits={traitsInput} />}
      options={<ComposerOptionsSection traits={traitsInput} />}
      footer={
        <>
          {agentName === undefined ? null : (
            <ComposerAgentReports
              threadRef={routeKind === "server" ? routeThreadRef : null}
              instanceId={selectedInstanceId}
              agent={agentName}
              off={props.agentReportsOff}
            />
          )}
          <ComposerPickerFooter
            traits={traitsInput}
            runtimeMode={compatibleRuntimeMode}
            permission={props.permission}
            runtimeModeOptions={
              props.canOperateThread && !props.role && !props.roleLoading
                ? compatibleRuntimeModeOptions
                : []
            }
            onRuntimeModeChange={handleRuntimeModeChange}
          />
        </>
      }
      terminalOpen={terminalOpen}
      open={modelPickerOpen}
      instanceIndicatorBackground={
        composerControlsCollapsed
          ? "color-mix(in srgb, var(--chat-composer-glass-surface) var(--glass-opacity), transparent)"
          : props.inSheet
            ? "var(--popover)"
            : "var(--contrast-input)"
      }
      {...(modelPickerIconClassName
        ? { activeProviderIconClassName: modelPickerIconClassName }
        : {})}
      onOpenChange={onModelPickerOpenChange}
      getModelDisabledReason={getModelDisabledReason}
      {...(props.getProviderNotice ? { getProviderNotice: props.getProviderNotice } : {})}
      onOpenProviderSetup={onOpenProviderSetup}
      {...(onAddProvider ? { onAddProvider } : {})}
    />
  );
  if (showProviderUnavailable) {
    const providerSetup = (
      <ComposerControl
        type="button"
        disabled={!providerSetupInstanceId}
        onClick={() => {
          if (providerSetupInstanceId) {
            onOpenProviderSetup(providerSetupInstanceId);
          }
        }}
        data-chat-provider-unavailable="true"
        className="shrink-0"
      >
        <CircleAlertIcon className="size-4" />
        {providerSetupInstanceId ? gt`Open Providers & models` : gt`No provider available`}
      </ComposerControl>
    );
    return props.inSheet ? (
      <MobileComposerSetting label={gt`Model`}>{providerSetup}</MobileComposerSetting>
    ) : (
      providerSetup
    );
  }
  const modeSwitch = (
    <DesignModeSwitch
      threadRef={routeThreadRef}
      size={controlSize}
      tickets={props.tickets}
      hidden={composerControlsHidden}
      cycleModeRef={props.cycleModeRef}
      shortcut={shortcutLabelForCommand(keybindings, "composer.cycleMode", {
        context: { composerFocus: true, editableFocus: true },
      })}
    />
  );
  if (props.inSheet) {
    return (
      <>
        <MobileComposerSetting label={gt`Model`}>{composerModelPicker}</MobileComposerSetting>
        <MobileComposerSetting label={gt`Composer mode`}>{modeSwitch}</MobileComposerSetting>
        {restingBlockDefs.map((def) => (
          <MobileComposerSetting key={def.id} label={gt`Permissions`}>
            {def.content}
          </MobileComposerSetting>
        ))}
      </>
    );
  }
  return (
    <>
      {modeSwitch}
      {composerModelPicker}

      <>
        {restingBlockDefs.map((def, index) => {
          const hidden = index >= restingBlockDefs.length - restingHiddenBlockCount;
          return (
            <div
              key={def.id}
              data-resting-block={def.id}
              data-composer-block-icon-only={
                index >= restingBlockDefs.length - iconOnlyBlockCount ? "true" : "false"
              }
              aria-hidden={hidden || undefined}
              inert={hidden || undefined}
              className={cn(
                "flex w-max min-w-max shrink-0 items-center gap-1",
                hidden && "pointer-events-none invisible absolute",
                index >= restingBlockDefs.length - iconOnlyBlockCount &&
                  "[&_[data-composer-control-label]]:pointer-events-none [&_[data-composer-control-label]]:invisible [&_[data-composer-control-label]]:absolute [&_[data-composer-control-label]]:w-max [&_[data-composer-control-label]]:max-w-none [&_[data-composer-control-compact-icon]]:[visibility:inherit] [&_[data-composer-control-compact-icon]]:relative",
              )}
            >
              {def.content}
            </div>
          );
        })}
        <div
          data-resting-controls-overflow
          aria-hidden={hiddenRestingBlockIds.length === 0 || undefined}
          inert={hiddenRestingBlockIds.length === 0 || undefined}
          className={cn(
            "min-w-0 shrink-0",
            hiddenRestingBlockIds.length === 0 && "pointer-events-none invisible absolute",
          )}
        >
          {rolePermission(true, composerControlsHidden || hiddenRestingBlockIds.length === 0) ?? (
            <CompactComposerControlsMenu
              runtimeMode={compatibleRuntimeMode}
              permission={props.permission}
              runtimeModeOptions={compatibleRuntimeModeOptions}
              size={controlSize}
              hidden={composerControlsHidden || hiddenRestingBlockIds.length === 0}
              // Permissions join the overflow only when their normal home is in it.
              showPermissions={overflowShowsPermissions}
              disabled={props.roleLoading}
              onRuntimeModeChange={handleRuntimeModeChange}
            />
          )}
        </div>
      </>
    </>
  );
}
