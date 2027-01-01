import {
  ANTIGRAVITY_DEFAULT_MODEL,
  type KeybindingCommand,
  MODEL_PICKER_JUMP_KEYBINDING_COMMANDS,
  type ProviderInstanceId,
  type EnvironmentId,
  type ProviderDriverKind,
  type ResolvedKeybindingsConfig,
} from "@t3tools/contracts";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, plural, part } from "gt-react";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  Columns2Icon,
  KeyboardIcon,
  SlidersHorizontalIcon,
  XIcon,
} from "lucide-react";
import {
  type ComponentProps,
  createContext,
  memo,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Badge } from "../ui/badge";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { isElementOfAnyWindow } from "~/lib/ownerWindow";
import { cn } from "~/lib/utils";
import { useNativeTitlebarHeight } from "../../lib/windowControlsOverlay";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { ModelPickerContent, resolveModelPickerSelectedModel } from "./ModelPickerContent";
import { focusEffortRow } from "./ComposerModelEffort.logic";
import { modelPickerModelKey } from "./modelPickerKeys";
import { retainedModelWhileProviderLocked } from "./ProviderModelPicker.logic";
import { ChatGptSharingControl } from "./ChatGptSharingControl";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { ModelEsque, getDisplayModelName, getTriggerDisplayModelName } from "./providerIconUtils";
import {
  resolveProviderInstanceInitials,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { ComposerControl, type ComposerControlSize } from "./ComposerControl";
import { takeOpenTarget, useComposerMenuProps } from "./composerEventScope";
import { shortcutLabelForCommand } from "../../keybindings";
import { primaryServerKeybindingsAtom, serverEnvironment } from "../../state/server";
import type { GetProviderNotice } from "../roles/roleProtection.logic";
import { commandLabel } from "../settings/KeybindingsSettings.logic";
import { useAtomCommand } from "../../state/use-atom-command";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** Holds the page still behind the open picker; its lifetime is the popup element's. */
function lockBackgroundScroll(popup: HTMLElement | null) {
  if (!popup) return;
  const ownerDocument = popup.ownerDocument;
  const ownerWindow = ownerDocument.defaultView ?? window;
  const { documentElement, body } = ownerDocument;
  const previousDocumentOverscrollBehavior = documentElement.style.overscrollBehavior;
  const previousBodyOverflow = body.style.overflow;
  const previousBodyPaddingRight = body.style.paddingRight;
  const scrollbarWidth = ownerWindow.innerWidth - documentElement.clientWidth;

  documentElement.style.overscrollBehavior = "contain";
  body.style.overflow = "hidden";
  if (scrollbarWidth > 0) {
    body.style.paddingRight = `${scrollbarWidth}px`;
  }

  const shouldAllowOverlayScroll = (target: EventTarget | null) => {
    return (
      isElementOfAnyWindow(target) &&
      (popup.contains(target) || target.closest("[data-model-picker-option-menu]"))
    );
  };
  const preventBackgroundWheel = (event: WheelEvent) => {
    if (shouldAllowOverlayScroll(event.target)) {
      return;
    }
    event.preventDefault();
  };
  const preventBackgroundTouchMove = (event: TouchEvent) => {
    if (shouldAllowOverlayScroll(event.target)) {
      return;
    }
    event.preventDefault();
  };

  ownerDocument.addEventListener("wheel", preventBackgroundWheel, {
    capture: true,
    passive: false,
  });
  ownerDocument.addEventListener("touchmove", preventBackgroundTouchMove, {
    capture: true,
    passive: false,
  });

  return () => {
    ownerDocument.removeEventListener("wheel", preventBackgroundWheel, { capture: true });
    ownerDocument.removeEventListener("touchmove", preventBackgroundTouchMove, { capture: true });
    documentElement.style.overscrollBehavior = previousDocumentOverscrollBehavior;
    body.style.overflow = previousBodyOverflow;
    body.style.paddingRight = previousBodyPaddingRight;
  };
}

/** How long after a pick, and how near it, another press is part of the same double click. */
const PICK_PRESS_GUARD_MS = 400;
const DOUBLE_CLICK_DISTANCE_PX = 8;

/** What a docked effort column needs from its picker: the model it serves. */
export const DockedPickerContext = createContext<{ modelLabel: string }>({ modelLabel: "" });

export const ProviderModelPicker = memo(function ProviderModelPicker(props: {
  environmentId: EnvironmentId | null;
  workspaceCwd?: string | null;
  activeInstanceId: ProviderInstanceId;
  model: string;
  selectedModels?: ReadonlyArray<{ instanceId: ProviderInstanceId; model: string }>;
  onToggleModel?: (instanceId: ProviderInstanceId, model: string) => void;
  /** Open a new draft's comparison shortcut on the staged second pick. */
  startComparing?: boolean;
  lockedProvider: ProviderDriverKind | null;
  lockedContinuationGroupKey?: string | null;
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  keybindings?: ResolvedKeybindingsConfig;
  modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  activeProviderIconClassName?: string;
  instanceIndicatorBackground?: string;
  size?: ComposerControlSize;
  compact?: boolean;
  isComposerOwned?: boolean;
  disabled?: boolean;
  terminalOpen?: boolean;
  open?: boolean;
  popupAlign?: "start" | "end";
  triggerClassName?: string;
  triggerLabel?: string;
  /** What the trigger shows for `triggerLabel`, which stays its name. */
  triggerContent?: ReactNode;
  triggerAriaLabel?: string;
  onOpenChange?: (open: boolean) => void;
  onOpenProviderSetup?: (instanceId: ProviderInstanceId) => void;
  /** Shows a + under the provider rail; the picker closes before this runs. */
  onAddProvider?: () => void;
  getModelDisabledReason?: (instanceId: ProviderInstanceId, model: string) => string | null;
  /** Says what this use needs from an agent. A blocked one also needs `getModelDisabledReason`. */
  getProviderNotice?: GetProviderNotice;
  onInstanceModelChange: (instanceId: ProviderInstanceId, model: string) => void;
  /** Shown after the model name inside the same trigger, such as the effort level. */
  triggerSuffix?: ReactNode;
  currentEffort?: string | undefined;
  /** Names the suffix for the tooltip and screen readers. */
  triggerDetail?: string | null;
  /** Composer shortcuts this trigger answers besides the picker's own. */
  triggerShortcuts?: string;
  /**
   * Docks an effort column beside the list and a footer under both. The popup then stays open
   * until Escape or an outside press, and picking a model moves focus to its levels.
   */
  effortColumn?: ReactNode;
  /** The model's other options, under the list at full width. */
  options?: ReactNode;
  footer?: ReactNode;
}) {
  const composerFloatingLayerProps = useComposerMenuProps();
  const [uncontrolledIsMenuOpen, setUncontrolledIsMenuOpen] = useState(false);
  const isMenuOpen = props.open ?? uncontrolledIsMenuOpen;
  const registry = useContext(RegistryContext);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const refreshModelCatalog = useEffectEvent(() => {
    const environmentId = props.environmentId;
    if (environmentId === null) return;
    // An older server drops the field and probes every provider.
    const config = registry.get(serverEnvironment.configValueAtom(environmentId));
    if (config?.environment.capabilities.modelCatalogRefresh !== true) return;
    void refreshProviders({ environmentId, input: { modelCatalogOnly: true } });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server for newly released models on every open; a parent, a keybinding or the palette can open the picker, so no one handler sees them all
  useEffect(() => {
    if (isMenuOpen) refreshModelCatalog();
  }, [isMenuOpen]);
  const gt = useGT();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);
  const pendingEffortFocus = useRef<string | null>(null);
  const pickedAt = useRef(Number.NEGATIVE_INFINITY);
  const isStrayPress = useRef(false);
  const lastPress = useRef({ x: 0, y: 0 });
  // Touch opens on the popup itself so the on-screen keyboard stays down until the search is tapped.
  const isCoarsePointer = useMediaQuery({ pointer: "coarse" });
  const titlebarHeight = useNativeTitlebarHeight();
  const size = props.size ?? "sm";
  const docked = props.effortColumn !== undefined;

  const activeEntry =
    props.instanceEntries.find((entry) => entry.instanceId === props.activeInstanceId) ?? null;

  const activeInstanceId = props.activeInstanceId;
  const selectedInstanceOptions = props.modelOptionsByInstance.get(activeInstanceId) ?? [];
  const selectedModel =
    resolveModelPickerSelectedModel({
      driverKind: activeEntry?.driverKind,
      model: props.model,
      options: selectedInstanceOptions,
    }) ??
    retainedModelWhileProviderLocked(activeEntry, props.model) ??
    (activeEntry?.driverKind === "opencode" || activeEntry?.driverKind === "antigravity"
      ? undefined
      : selectedInstanceOptions[0]);
  const triggerTitle = selectedModel
    ? getTriggerDisplayModelName(selectedModel, activeEntry?.driverKind)
    : props.model === ANTIGRAVITY_DEFAULT_MODEL
      ? gt`Choose model`
      : props.model || gt`Choose model`;
  const withUnavailable = (model: string, isUnavailable: boolean | undefined) =>
    isUnavailable ? gt`${{ model }} (Unavailable)` : model;
  const triggerLabel = selectedModel
    ? withUnavailable(getDisplayModelName(selectedModel), selectedModel.isUnavailable)
    : triggerTitle;
  const showInstanceBadge =
    activeEntry !== null && shouldShowInstanceBadge(activeEntry, props.instanceEntries);
  const instanceBadgeText =
    activeEntry !== null && showInstanceBadge
      ? resolveProviderInstanceInitials(activeEntry, props.instanceEntries)
      : undefined;

  const setIsMenuOpen = (open: boolean) => {
    props.onOpenChange?.(open);
    if (props.open === undefined) {
      setUncontrolledIsMenuOpen(open);
    }
  };

  const focusEffort = () => {
    const list = popupRef.current?.querySelector("[data-effort-list]");
    const row =
      list?.querySelector<HTMLElement>('[data-effort-level][aria-checked="true"]:not(:disabled)') ??
      list?.querySelector<HTMLElement>("[data-effort-row]:not(:disabled)");
    if (!row && document.activeElement === document.body) {
      popupRef.current?.focus({ preventScroll: true });
    }
    if (row) focusEffortRow(row);
  };
  const returnToSearch = (event: KeyboardEvent<HTMLElement>) => {
    if (
      !event.currentTarget.contains(event.target as Node) ||
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.shiftKey ||
      event.key !== "ArrowLeft" ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      // An option's segments move between themselves.
      (event.target as Element).closest('[data-slot="toggle-group"]')
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    searchInputRef.current?.focus();
  };
  // A pick can move an option or another model under the pointer, where a second press lands.
  const ignoreStrayPress = (event: MouseEvent<HTMLElement>) => {
    if (event.type === "pointerdown") {
      const last = lastPress.current;
      isStrayPress.current =
        Date.now() - pickedAt.current < PICK_PRESS_GUARD_MS &&
        Math.hypot(event.clientX - last.x, event.clientY - last.y) < DOUBLE_CLICK_DISTANCE_PX;
      lastPress.current = { x: event.clientX, y: event.clientY };
    }
    // A click with no press count comes from the keyboard or assistive technology.
    if (!isStrayPress.current || (event.type === "click" && event.detail === 0)) return;
    event.preventDefault();
    event.stopPropagation();
  };
  const openTarget = (target: "effort" | "permissions") => {
    if (target === "effort") {
      focusEffort();
      return;
    }
    popupRef.current
      ?.querySelector<HTMLButtonElement>("[data-composer-permissions-trigger]")
      ?.click();
  };

  const activeModelKey = modelPickerModelKey(activeInstanceId, selectedModel?.slug ?? props.model);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focus the replacement row before the popover restores focus for a removed button
  useLayoutEffect(() => {
    if (!isMenuOpen) {
      pendingEffortFocus.current = null;
    } else if (pendingEffortFocus.current === activeModelKey && !props.selectedModels) {
      pendingEffortFocus.current = null;
      focusEffort();
    }
  }, [activeModelKey, isMenuOpen, props.selectedModels, focusEffort]);

  const handleInstanceModelChange = (instanceId: ProviderInstanceId, model: string) => {
    if (props.disabled) return;
    if (docked) {
      pickedAt.current = Date.now();
      const key = modelPickerModelKey(instanceId, model);
      if (key === activeModelKey && !props.selectedModels) {
        pendingEffortFocus.current = null;
        focusEffort();
      } else {
        pendingEffortFocus.current = key;
      }
    }
    props.onInstanceModelChange(instanceId, model);
    if (!docked) {
      setIsMenuOpen(false);
    }
  };

  const shortcutLabel = props.keybindings
    ? shortcutLabelForCommand(props.keybindings, "modelPicker.toggle")
    : null;
  const selectedEntries = props.selectedModels?.map((selection) => {
    const entry = props.instanceEntries.find(
      (candidate) => candidate.instanceId === selection.instanceId,
    );
    const model = resolveModelPickerSelectedModel({
      driverKind: entry?.driverKind,
      model: selection.model,
      options: props.modelOptionsByInstance.get(selection.instanceId) ?? [],
    });
    return {
      ...selection,
      slug: model?.slug ?? selection.model,
      entry,
      label: model
        ? withUnavailable(getTriggerDisplayModelName(model, entry?.driverKind), model.isUnavailable)
        : selection.model,
      fullLabel: model
        ? withUnavailable(getDisplayModelName(model), model.isUnavailable)
        : selection.model,
    };
  });
  const multipleLabel = selectedEntries
    ? selectedEntries.length === 0
      ? gt`Choose models`
      : selectedEntries.length > 2
        ? gt`${plural(
            { count: selectedEntries.length - 2 },
            {
              one: part`${{
                models: selectedEntries
                  .slice(0, 2)
                  .map((selection) => selection.label)
                  .join(", "),
              }}, ${{ count: selectedEntries.length - 2 }} more`,
              other: part`${{
                models: selectedEntries
                  .slice(0, 2)
                  .map((selection) => selection.label)
                  .join(", "),
              }}, ${{ count: selectedEntries.length - 2 }} more`,
            },
          )}`
        : selectedEntries.map((selection) => selection.label).join(", ")
    : undefined;
  const allModelNames = selectedEntries
    ? selectedEntries.map((selection) => selection.fullLabel).join(", ") || gt`Choose models`
    : undefined;
  const triggerTooltipContent = [
    props.triggerLabel ?? allModelNames ?? triggerLabel,
    props.triggerDetail,
    shortcutLabel,
  ]
    .filter(Boolean)
    .join(" · ");

  const triggerText = props.triggerContent ?? props.triggerLabel ?? multipleLabel ?? triggerTitle;
  // The composer's row reads as a sentence: agent, model, effort. Compacted rows keep the icon.
  const namesAgent =
    props.isComposerOwned === true &&
    size === "sm" &&
    activeEntry !== null &&
    selectedEntries === undefined &&
    props.triggerLabel === undefined;
  const triggerTextProps = {
    className: cn(
      "min-w-0 flex-1 overflow-hidden truncate",
      namesAgent && "mh-model-label",
      // Long names such as "Fusion (Claude Opus 5.5 Medium + SWE-2 High)" would push the composer.
      props.isComposerOwned && "max-w-56",
    ),
    "data-chat-provider-model-picker-label": "true",
  } as const;

  const renderPicker = (
    overrides: Partial<
      Pick<
        ComponentProps<typeof ModelPickerContent>,
        "split" | "selectedModels" | "onToggleModel" | "onInstanceModelChange"
      >
    > = {},
  ) => (
    <ModelPickerContent
      searchInputRef={searchInputRef}
      environmentId={props.environmentId}
      workspaceCwd={props.workspaceCwd ?? null}
      activeInstanceId={activeInstanceId}
      model={props.model}
      currentEffort={props.currentEffort}
      {...(props.selectedModels !== undefined ? { selectedModels: props.selectedModels } : {})}
      {...(props.onToggleModel
        ? {
            onToggleModel: (instanceId: ProviderInstanceId, model: string) => {
              if (!props.disabled) props.onToggleModel?.(instanceId, model);
            },
          }
        : {})}
      {...(overrides.selectedModels !== undefined
        ? { selectedModels: overrides.selectedModels }
        : {})}
      {...(overrides.onToggleModel ? { onToggleModel: overrides.onToggleModel } : {})}
      lockedProvider={props.lockedProvider}
      lockedContinuationGroupKey={props.lockedContinuationGroupKey ?? null}
      instanceEntries={props.instanceEntries}
      {...(props.keybindings ? { keybindings: props.keybindings } : {})}
      modelOptionsByInstance={props.modelOptionsByInstance}
      terminalOpen={props.terminalOpen ?? false}
      onRequestClose={() => setIsMenuOpen(false)}
      {...(props.onOpenProviderSetup ? { onOpenProviderSetup: props.onOpenProviderSetup } : {})}
      {...(props.onAddProvider
        ? {
            onAddProvider: () => {
              setIsMenuOpen(false);
              props.onAddProvider?.();
            },
          }
        : {})}
      getModelDisabledReason={(instanceId, model) =>
        props.disabled
          ? gt`Model picker is disabled`
          : (props.getModelDisabledReason?.(instanceId, model) ?? null)
      }
      {...(props.getProviderNotice ? { getProviderNotice: props.getProviderNotice } : {})}
      onInstanceModelChange={overrides.onInstanceModelChange ?? handleInstanceModelChange}
      {...(overrides.split ? { split: overrides.split } : {})}
      {...(docked
        ? {
            docked,
            onFocusEffort: focusEffort,
            // Inside the fixed height, so switching to or from a ChatGPT plan never resizes it.
            ...(props.selectedModels === undefined
              ? { listFooter: <ChatGptSharingControl provider={activeEntry?.snapshot ?? null} /> }
              : {}),
          }
        : {})}
    />
  );
  const sheetSelections = selectedEntries?.map((selection) => ({
    instanceId: selection.instanceId,
    model: selection.slug,
    label: selection.label,
    agent: selection.entry?.displayName,
  })) ?? [
    {
      instanceId: activeInstanceId,
      model: selectedModel?.slug ?? props.model,
      label: triggerLabel,
      agent: activeEntry?.displayName,
    },
  ];
  const describeModel = (instanceId: ProviderInstanceId, model: string) => {
    const entry = props.instanceEntries.find((candidate) => candidate.instanceId === instanceId);
    const option = resolveModelPickerSelectedModel({
      driverKind: entry?.driverKind,
      model,
      options: props.modelOptionsByInstance.get(instanceId) ?? [],
    });
    return {
      label: option ? getTriggerDisplayModelName(option, entry?.driverKind) : model,
      agent: entry?.displayName,
    };
  };

  return (
    <Popover
      open={isMenuOpen}
      onOpenChange={(open) => {
        if (props.disabled) {
          setIsMenuOpen(false);
          return;
        }
        setIsMenuOpen(open);
      }}
      onOpenChangeComplete={(open) => {
        const target = takeOpenTarget(triggerRef.current);
        if (open && docked && target) openTarget(target);
      }}
    >
      <PopoverTrigger
        render={
          <ComposerControl
            ref={triggerRef}
            aria-label={[
              props.triggerAriaLabel ?? props.triggerLabel ?? allModelNames ?? triggerLabel,
              props.triggerDetail,
            ]
              .filter(Boolean)
              .join(", ")}
            size={size}
            data-chat-provider-model-picker="true"
            data-composer-shortcut={props.triggerShortcuts}
            onClick={(event) => {
              if (!isMenuOpen || !docked) return;
              const target = takeOpenTarget(triggerRef.current);
              if (!target) return;
              // A shortcut aimed at the open picker moves within it instead of closing it.
              (
                event as typeof event & { preventBaseUIHandler?: () => void }
              ).preventBaseUIHandler?.();
              openTarget(target);
            }}
            className={cn(
              "min-w-0 shrink justify-between whitespace-nowrap",
              props.compact
                ? "max-w-42 shrink-0"
                : !props.isComposerOwned && "max-w-48 sm:max-w-56",
              props.triggerClassName,
            )}
            disabled={props.disabled}
          />
        }
      >
        <span
          className={cn("flex min-w-0 flex-1 items-center", size === "xs" ? "gap-1" : "gap-1.5")}
        >
          {selectedEntries && props.triggerLabel === undefined ? (
            <span
              data-chat-provider-model-picker-icon
              className="flex shrink-0 items-center -space-x-1"
              aria-hidden="true"
            >
              {selectedEntries
                .slice(0, 3)
                .map((selection) =>
                  selection.entry ? (
                    <ProviderInstanceIcon
                      key={`${selection.instanceId}:${selection.model}`}
                      driverKind={selection.entry.driverKind}
                      displayName={selection.entry.displayName}
                      accentColor={selection.entry.accentColor}
                      acpRegistryAgentId={selection.entry.acpRegistryAgentId}
                      acpRegistryIconUrl={selection.entry.acpRegistryIconUrl}
                      className="size-4 rounded-full bg-(--chat-composer-glass-surface,var(--background)) ring-2 ring-(--chat-composer-glass-surface,var(--background))"
                      iconClassName="size-4"
                    />
                  ) : null,
                )}
              {selectedEntries.length > 3 ? (
                <span className="relative z-30 flex size-4 items-center justify-center rounded-full bg-(--chat-composer-glass-surface,var(--background)) text-3xs ring-2 ring-(--chat-composer-glass-surface,var(--background))">
                  +{selectedEntries.length - 3}
                </span>
              ) : null}
            </span>
          ) : activeEntry && props.triggerLabel === undefined ? (
            <span data-chat-provider-model-picker-icon data-keep="" className="contents">
              <ProviderInstanceIcon
                driverKind={activeEntry.driverKind}
                displayName={activeEntry.displayName}
                accentColor={activeEntry.accentColor}
                acpRegistryAgentId={activeEntry.acpRegistryAgentId}
                acpRegistryIconUrl={activeEntry.acpRegistryIconUrl}
                showBadge={showInstanceBadge}
                badgeText={instanceBadgeText}
                className="h-4"
                size="compact"
                // The control's -mx-0.5 on SVGs would let the tab cover more of the logo.
                iconClassName={cn("size-4 mx-0!", props.activeProviderIconClassName)}
                indicatorBackground={props.instanceIndicatorBackground ?? "var(--contrast-input)"}
              />
            </span>
          ) : null}
          {namesAgent ? (
            <span data-chat-provider-model-picker-agent className="mh-model-agent truncate">
              {activeEntry.displayName}
            </span>
          ) : null}
          {props.isComposerOwned ? (
            <span {...triggerTextProps}>{triggerText}</span>
          ) : (
            <SharedTooltipTrigger
              render={<span {...triggerTextProps} />}
              label={triggerTooltipContent}
            >
              {triggerText}
            </SharedTooltipTrigger>
          )}
          {props.triggerSuffix}
          {selectedModel?.isUnavailable && !selectedEntries && props.triggerLabel === undefined ? (
            <Badge variant="outline" size="sm">
              <T context="badge on a model that cannot be selected">Unavailable</T>
            </Badge>
          ) : null}
        </span>
        {namesAgent || !props.isComposerOwned ? (
          <ChevronDownIcon
            aria-hidden="true"
            data-composer-control-chevron
            className="mh-control-chevron"
          />
        ) : null}
      </PopoverTrigger>
      <PopoverPopup
        {...(props.isComposerOwned ? composerFloatingLayerProps : {})}
        aria-label={gt`Choose model`}
        ref={(popup) => {
          popupRef.current = popup;
          const unlock = lockBackgroundScroll(popup);
          return () => {
            popupRef.current = null;
            unlock?.();
          };
        }}
        initialFocus={isCoarsePointer ? popupRef : searchInputRef}
        align={props.popupAlign ?? "start"}
        // Docked, the popup opens above the composer and slides over it when that space is short,
        // so a short window gets its full height (Floating UI sizes to the viewport) instead of a sliver.
        {...(docked
          ? {
              side: "top" as const,
              collisionAvoidance: { side: "shift", align: "shift" } as const,
              collisionPadding: { top: titlebarHeight + 12, bottom: 12, left: 12, right: 12 },
            }
          : {})}
        className="before:hidden"
        padding="none"
        touchBackdrop
      >
        {props.effortColumn ? (
          <DockedPickerContext value={{ modelLabel: triggerTitle }}>
            <div
              className="s2-b09-sheet flex flex-col"
              onPointerDownCapture={ignoreStrayPress}
              onMouseDownCapture={ignoreStrayPress}
              onClickCapture={ignoreStrayPress}
            >
              <DockedPickerSheet
                title={selectedEntries ? gt`Choose models` : gt`Choose model`}
                startComparing={props.startComparing === true && selectedEntries === undefined}
                selections={sheetSelections}
                describeModel={describeModel}
                canCompare={
                  props.onToggleModel !== undefined &&
                  !props.disabled &&
                  selectedModel !== undefined &&
                  !selectedModel.isUnavailable
                }
                onToggleModel={(instanceId, model) => {
                  if (!props.disabled) props.onToggleModel?.(instanceId, model);
                }}
                onUseOne={() => {
                  const [first] = sheetSelections;
                  if (first) handleInstanceModelChange(first.instanceId, first.model);
                }}
                onClose={() => setIsMenuOpen(false)}
                searchInputRef={searchInputRef}
                keybindings={props.keybindings}
                terminalOpen={props.terminalOpen ?? false}
                renderPicker={renderPicker}
                tune={
                  <div
                    data-model-picker-effort
                    className="s2-b09-tune"
                    onKeyDownCapture={returnToSearch}
                  >
                    {props.effortColumn}
                  </div>
                }
                options={
                  <div className="contents" onKeyDownCapture={returnToSearch}>
                    {props.options}
                  </div>
                }
                footer={props.footer}
              />
            </div>
          </DockedPickerContext>
        ) : (
          renderPicker()
        )}
        {props.selectedModels === undefined && !docked ? (
          <ChatGptSharingControl provider={activeEntry?.snapshot ?? null} />
        ) : null}
      </PopoverPopup>
    </Popover>
  );
});

type SheetSelection = { readonly instanceId: ProviderInstanceId; readonly model: string };

const PICKER_SHORTCUT_COMMANDS: ReadonlyArray<KeybindingCommand> = [
  "modelPicker.toggle",
  "composer.effort",
  "modelPicker.previousProvider",
  "modelPicker.nextProvider",
  ...MODEL_PICKER_JUMP_KEYBINDING_COMMANDS,
];

/**
 * The composer's model sheet: the split picker, then the models a comparison runs, then the
 * footer. Comparing stages a model and adds it only on "Use both"; Cancel leaves the draft as it
 * was. It mounts with the popup, so a reopened picker never resumes a half-made comparison.
 */
function DockedPickerSheet(props: {
  title: string;
  selections: ReadonlyArray<SheetSelection & { label: string; agent: string | undefined }>;
  describeModel: (
    instanceId: ProviderInstanceId,
    model: string,
  ) => { label: string; agent: string | undefined };
  /** A new draft whose server can give each model its own worktree. */
  canCompare: boolean;
  startComparing: boolean;
  onToggleModel: (instanceId: ProviderInstanceId, model: string) => void;
  onUseOne: () => void;
  onClose: () => void;
  searchInputRef: RefObject<HTMLInputElement | null>;
  keybindings: ResolvedKeybindingsConfig | undefined;
  terminalOpen: boolean;
  renderPicker: (
    overrides: Partial<
      Pick<
        ComponentProps<typeof ModelPickerContent>,
        "split" | "selectedModels" | "onToggleModel" | "onInstanceModelChange"
      >
    >,
  ) => ReactNode;
  tune: ReactNode;
  options: ReactNode;
  footer: ReactNode;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const serverKeybindings = useAtomValue(primaryServerKeybindingsAtom);
  const keybindings = props.keybindings ?? serverKeybindings;
  const starting = props.canCompare && props.startComparing;
  const [comparing, setComparing] = useState(starting);
  const [candidate, setCandidate] = useState<SheetSelection | null>(null);
  // The shortcut can be used while this sheet is already open.
  const [wasStarting, setWasStarting] = useState(starting);
  if (starting !== wasStarting) {
    setWasStarting(starting);
    if (starting) setComparing(true);
  }
  const [notice, setNotice] = useState<string | null>(null);
  const [page, setPage] = useState<"keys" | null>(null);
  const compareRef = useRef<HTMLButtonElement>(null);
  const keysRef = useRef<HTMLButtonElement>(null);

  const selectedKeys = props.selections.map((selection) =>
    modelPickerModelKey(selection.instanceId, selection.model),
  );
  const candidateKey = candidate
    ? modelPickerModelKey(candidate.instanceId, candidate.model)
    : null;
  const paired = comparing || props.selections.length > 1;
  const total = props.selections.length + 1;

  const stage = (instanceId: ProviderInstanceId, model: string) => {
    const key = modelPickerModelKey(instanceId, model);
    if (selectedKeys.includes(key)) {
      setNotice(gt`Choose a different model for the new worktree.`);
      return;
    }
    setNotice(null);
    setCandidate(candidateKey === key ? null : { instanceId, model });
  };
  const cancelCompare = () => {
    setComparing(false);
    setCandidate(null);
    setNotice(null);
    window.requestAnimationFrame(() => compareRef.current?.focus({ preventScroll: true }));
  };
  const commit = () => {
    if (!candidate || (candidateKey && selectedKeys.includes(candidateKey))) return;
    setCandidate(null);
    setComparing(false);
    setNotice(null);
    props.onToggleModel(candidate.instanceId, candidate.model);
    props.onClose();
  };
  const closePage = () => {
    setPage(null);
    window.requestAnimationFrame(() => keysRef.current?.focus({ preventScroll: true }));
  };
  const focusSearchOnSlash = (event: KeyboardEvent<HTMLDivElement>) => {
    if (
      event.key !== "/" ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.nativeEvent.isComposing ||
      !event.currentTarget.contains(event.target as Node)
    )
      return;
    const target = event.target as HTMLElement;
    if (target.closest("input, textarea, [contenteditable='true']")) return;
    event.preventDefault();
    props.searchInputRef.current?.focus();
  };

  if (page === "keys") {
    const shortcutOptions = {
      platform: navigator.platform,
      context: { terminalFocus: false, terminalOpen: props.terminalOpen, modelPickerOpen: true },
    };
    const shortcuts = PICKER_SHORTCUT_COMMANDS.flatMap((command) => {
      const label = shortcutLabelForCommand(keybindings, command, shortcutOptions);
      return label ? [{ command, label }] : [];
    });
    return (
      <div
        className="s2-b09-subpage"
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          closePage();
        }}
      >
        <div className="s2-b09-subhead">
          <button
            type="button"
            className="s2-b09-iconbtn"
            aria-label={gt`Back`}
            ref={(button) => button?.focus({ preventScroll: true })}
            onClick={closePage}
          >
            <ChevronLeftIcon aria-hidden="true" className="size-4" />
          </button>
          <h2>{gt`Keyboard shortcuts`}</h2>
        </div>
        <dl className="s2-b09-keys">
          {shortcuts.map(({ command, label }) => (
            <div key={command}>
              <dt>{commandLabel(command, messages)}</dt>
              <dd>
                <kbd>{label}</kbd>
              </dd>
            </div>
          ))}
        </dl>
      </div>
    );
  }

  const stagedSelections = [
    ...props.selections.map(({ instanceId, model }) => ({ instanceId, model })),
    ...(candidate ? [candidate] : []),
  ];
  const staged = candidate ? props.describeModel(candidate.instanceId, candidate.model) : null;
  return (
    <div className="s2-b09-body" data-effort-list onKeyDown={focusSearchOnSlash}>
      <h2 className="sr-only">{props.title}</h2>
      {props.renderPicker({
        split: {
          tune: props.tune,
          staging: comparing,
          numbered: paired,
        },
        ...(comparing
          ? { selectedModels: stagedSelections, onInstanceModelChange: stage, onToggleModel: stage }
          : props.canCompare
            ? {
                // Shift-picking starts a comparison too, so every extra worktree needs "Use both".
                onToggleModel: (instanceId: ProviderInstanceId, model: string) => {
                  setComparing(true);
                  stage(instanceId, model);
                },
              }
            : {}),
      })}
      {comparing ? null : props.options}
      {paired ? (
        <div className="s2-b09-pair">
          <ol className="s2-b09-duo">
            {props.selections.map((selection, index) => (
              <li key={`${selection.instanceId}:${selection.model}`}>
                <span className="s2-b09-mark">{index + 1}</span>
                <span className="s2-b09-name">
                  {selection.label}
                  {selection.agent ? <small>{selection.agent}</small> : null}
                </span>
              </li>
            ))}
            {comparing ? (
              <li data-pending={staged ? undefined : true}>
                <span className="s2-b09-mark">{total}</span>
                {staged ? (
                  <span className="s2-b09-name">
                    {staged.label}
                    {staged.agent ? <small>{staged.agent}</small> : null}
                  </span>
                ) : (
                  <span className="s2-b09-soft">
                    {props.selections.length === 1 ? gt`Choose a second model` : gt`Choose models`}
                  </span>
                )}
              </li>
            ) : null}
          </ol>
          <div className="s2-b09-pairline">
            <small>{gt`Each model uses a separate worktree and request. Nothing runs here.`}</small>
            {!comparing && props.selections.length > 1 ? (
              <button type="button" className="s2-b09-textbtn" onClick={props.onUseOne}>
                {gt`Use one`}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      {notice ? (
        <div role="status" className="s2-b09-message">
          {notice}
        </div>
      ) : null}
      <footer className="s2-b09-foot">
        <div className="s2-b09-tools">
          <button
            ref={keysRef}
            type="button"
            className="s2-b09-iconbtn"
            aria-label={gt`Keyboard shortcuts`}
            onClick={() => setPage("keys")}
          >
            <KeyboardIcon aria-hidden="true" className="size-4" />
          </button>
          <button
            type="button"
            className="s2-b09-plain s2-b09-settings"
            aria-label={messages(msg("Providers & models"))}
            onClick={() => {
              props.onClose();
              void navigate({ to: "/settings/providers" });
            }}
          >
            <SlidersHorizontalIcon aria-hidden="true" className="size-3.5" />
            <span>{messages(msg("Providers & models"))}</span>
          </button>
          {props.footer}
        </div>
        <div className="s2-b09-actions">
          {comparing ? (
            <>
              <button type="button" className="s2-b09-plain" onClick={cancelCompare}>
                {gt`Cancel`}
              </button>
              <button
                type="button"
                className="s2-b09-primary"
                disabled={!candidate}
                onClick={commit}
              >
                {total === 2 ? gt`Use both` : gt`Use ${{ count: total }} models`}
              </button>
            </>
          ) : (
            <>
              {props.canCompare ? (
                <button
                  ref={compareRef}
                  type="button"
                  className="s2-b09-compare"
                  aria-label={gt`Compare`}
                  aria-pressed={paired}
                  onClick={() => {
                    setComparing(true);
                    if (!window.matchMedia("(pointer: coarse)").matches) {
                      props.searchInputRef.current?.focus({ preventScroll: true });
                    }
                    setNotice(null);
                  }}
                >
                  <Columns2Icon aria-hidden="true" className="size-3.5" />
                  <span>{gt`Compare`}</span>
                </button>
              ) : null}
              <button
                type="button"
                className="s2-b09-iconbtn"
                aria-label={gt`Close`}
                onClick={props.onClose}
              >
                <XIcon aria-hidden="true" className="size-4" />
              </button>
            </>
          )}
        </div>
      </footer>
    </div>
  );
}
