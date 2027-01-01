import { msg, T, useGT, useLocale, useMessages, plural, part } from "gt-react";
import { isReasoningControl } from "@t3tools/client-runtime/model-traits";
import { providerAccountLabel } from "@t3tools/client-runtime/state/provider-instance-display";
import { useLegendListRef } from "~/hooks/useLegendListRef";
import {
  ANTIGRAVITY_DEFAULT_MODEL,
  type ProviderInstanceId,
  type EnvironmentId,
  type ProviderDriverKind,
  type ResolvedKeybindingsConfig,
  MODEL_PICKER_JUMP_KEYBINDING_COMMANDS,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import {
  formatProviderUpdateRequiredNotice,
  providerUpdateChannelLags,
} from "@t3tools/client-runtime/providerUpdateRequiredModels";
import { groupModelsBySubProvider } from "@t3tools/client-runtime/providerSubProviders";
import { useNavigate } from "@tanstack/react-router";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import {
  memo,
  useState,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
import { ChevronRightIcon, ListFilterIcon, XIcon } from "lucide-react";
import { ModelListRow } from "./ModelListRow";
import { ModelPickerSidebar } from "./ModelPickerSidebar";
import { useProviderWorkspaceSnapshotRefresh } from "./useProviderWorkspaceSnapshotRefresh";
import { getProviderStatusMessage, hasProviderSetup } from "./ProviderStatusBanner";
import {
  modelPickerLegacySectionKey,
  modelPickerModelKey,
  modelPickerSubProviderSectionKey,
  parseModelPickerLegacySectionKey,
  parseModelPickerModelKey,
} from "./modelPickerKeys";
import { rankModelPickerSearch } from "@t3tools/client-runtime/model-search";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxSearchInput,
  ComboboxItem,
  ComboboxListVirtualized,
} from "../ui/combobox";
import type { ModelEsque } from "./providerIconUtils";
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { registerModelPickerContent } from "../../modelPickerVisibility";
import { primaryServerKeybindingsAtom } from "../../state/server";
import {
  modelPickerJumpCommandForIndex,
  modelPickerJumpIndexFromCommand,
  resolveShortcutCommand,
  shortcutLabelForCommand,
} from "../../keybindings";
import {
  useEnvironmentModelPreferences,
  useToggleEnvironmentModelFavorite,
} from "~/hooks/useSettings";
import { announce } from "~/lib/announce";
import { cn } from "~/lib/utils";
import { getVirtualizedScrollFadeClassName } from "../ui/scroll-area";
import { TooltipProvider } from "../ui/tooltip";
import { InlineButton } from "../ui/button";
import { Badge } from "../ui/badge";
import {
  isProviderInstancePickerReady,
  isProviderInstancePickerVisible,
  resolveProviderInstanceInitials,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { providerModelKey, sortProviderModelItems } from "../../modelOrdering";
import { hasRuntimeModelCatalog } from "../../providerModels";
import type { GetProviderNotice } from "../roles/roleProtection.logic";

type ModelPickerItem = {
  slug: string;
  name: string;
  shortName?: string;
  subProvider?: string;
  badge?: "new";
  instanceId: ProviderInstanceId;
  driverKind: ProviderDriverKind;
  instanceDisplayName: string;
  taskHint?: string;
  defaultEffort?: string;
  instanceAccentColor?: string | undefined;
  acpRegistryAgentId?: string | undefined;
  acpRegistryIconUrl?: string | undefined;
  continuationGroupKey?: string | undefined;
  isLegacy?: boolean | undefined;
  isUnavailable?: boolean | undefined;
};

function taskHint(slug: string, gt: ReturnType<typeof useGT>) {
  switch (slug) {
    case "gpt-5.4":
      return gt`Everyday coding and debugging`;
    case "gpt-5.4-mini":
      return gt`Fast edits and small fixes`;
    case "claude-opus-4-6":
      return gt`Architecture and complex plans`;
    case "claude-sonnet-4-6":
      return gt`UI work and code reviews`;
    default:
      return "";
  }
}

export function resolveModelPickerSelectedModel(input: {
  driverKind: ProviderDriverKind | undefined;
  model: string;
  options: ReadonlyArray<ModelEsque>;
}) {
  if (input.driverKind === "antigravity" && input.model === ANTIGRAVITY_DEFAULT_MODEL) {
    const availableModels = input.options.filter(
      (option) => option.slug !== ANTIGRAVITY_DEFAULT_MODEL && !option.isUnavailable,
    );
    return (
      availableModels.find((option) => option.aliases?.includes(ANTIGRAVITY_DEFAULT_MODEL)) ??
      availableModels.find((option) => option.isDefault)
    );
  }
  return input.options.find((option) => option.slug === input.model);
}

function shouldIncludeModelPickerOption(input: {
  readonly entry: ProviderInstanceEntry;
  readonly option: ModelEsque;
  readonly activeInstanceId: ProviderInstanceId;
  readonly activeModel: string;
}): boolean {
  if (input.entry.driverKind === "antigravity" && input.option.slug === ANTIGRAVITY_DEFAULT_MODEL) {
    return false;
  }
  if (isProviderInstancePickerReady(input.entry)) return true;
  return (
    input.entry.enabled &&
    hasRuntimeModelCatalog(input.entry.driverKind) &&
    input.entry.instanceId === input.activeInstanceId &&
    input.option.slug === input.activeModel &&
    input.option.isUnavailable === true
  );
}

function shouldOfferModelPickerSetup(
  entry: ProviderInstanceEntry,
  options: ReadonlyArray<ModelEsque>,
): boolean {
  return (
    entry.enabled &&
    entry.status !== "disabled" &&
    hasProviderSetup(entry.snapshot) &&
    (!isProviderInstancePickerReady(entry) ||
      !entry.installed ||
      entry.snapshot.auth.status === "unauthenticated" ||
      !options.some((option) => !option.isUnavailable))
  );
}

function adjacentModelPickerProvider(input: {
  entries: ReadonlyArray<ProviderInstanceEntry>;
  selectedInstanceId: ProviderInstanceId | "favorites";
  direction: 1 | -1;
  disabledInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
  selectableUnavailableInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
}) {
  const providers: Array<ProviderInstanceId | "favorites"> = [
    "favorites",
    ...input.entries
      .filter(
        (entry) =>
          !input.disabledInstanceIds?.has(entry.instanceId) &&
          (isProviderInstancePickerReady(entry) ||
            input.selectableUnavailableInstanceIds?.has(entry.instanceId)),
      )
      .map((entry) => entry.instanceId),
  ];
  const index = providers.indexOf(input.selectedInstanceId);
  return providers[
    index < 0
      ? input.direction === 1
        ? 0
        : providers.length - 1
      : (index + input.direction + providers.length) % providers.length
  ]!;
}

const EMPTY_MODEL_JUMP_LABELS = new Map<string, string>();
const MODEL_LIST_ESTIMATED_ITEM_SIZE = 32;
// Rendered heights in `--spacing` units. Chrome is the search box and list padding, plus a 1px border.
const ROW_UNITS = 8;
const ROW_SEPARATOR_UNITS = 0.5;
const LIST_CHROME_UNITS = 15.5;
/** Room for a two-line provider notice, so it never squeezes a short list. */
const PROVIDER_NOTICE_UNITS = 14;

function ModelListSeparator() {
  return <div className="h-0.5" />;
}

function modelJumpLabelsByKey(
  modelKeys: ReadonlyArray<string>,
  keybindings: ResolvedKeybindingsConfig,
  terminalOpen: boolean,
): ReadonlyMap<string, string> {
  const shortcutLabelOptions = {
    platform: navigator.platform,
    context: { terminalFocus: false, terminalOpen, modelPickerOpen: true },
  };
  const mapping = new Map<string, string>();
  for (const [index, modelKey] of modelKeys.entries()) {
    const command = modelPickerJumpCommandForIndex(index);
    const label = command && shortcutLabelForCommand(keybindings, command, shortcutLabelOptions);
    if (label) {
      mapping.set(modelKey, label);
    }
  }
  return mapping.size > 0 ? mapping : EMPTY_MODEL_JUMP_LABELS;
}

function ModelPickerProviderNotices({
  providerNotice,
  setupEntries,
  updateRequiredNotices,
  emptyLabel,
  onRequestClose,
  onOpenProviderSetup,
}: {
  /** What the open provider can hold for the role or chat being set up. */
  providerNotice: string | null;
  setupEntries: ReadonlyArray<ProviderInstanceEntry>;
  emptyLabel: string;
  updateRequiredNotices: ReadonlyArray<{
    instanceId: ProviderInstanceId;
    notice: string;
    canUpdateInSettings: boolean;
  }>;
  onRequestClose: (() => void) | undefined;
  onOpenProviderSetup: ((instanceId: ProviderInstanceId) => void) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  return (
    <>
      {setupEntries.length > 0 ? (
        <div className="max-h-44 shrink-0 overflow-y-auto border-t border-border/70 p-2">
          {setupEntries.map((entry) => (
            <div key={entry.instanceId} className="px-1 py-1.5 text-xs leading-snug">
              <p className="line-clamp-3 text-muted-foreground">
                {getProviderStatusMessage(
                  { ...entry.snapshot, displayName: entry.displayName },
                  messages,
                )}
              </p>
              <InlineButton
                className="mt-1"
                onClick={() => {
                  onRequestClose?.();
                  onOpenProviderSetup?.(entry.instanceId);
                }}
              >
                {setupEntries.length > 1
                  ? gt`Set up ${{ provider: entry.displayName }}`
                  : gt`Open provider setup`}
              </InlineButton>
            </div>
          ))}
        </div>
      ) : (
        <ComboboxEmpty className="empty:h-0">{emptyLabel}</ComboboxEmpty>
      )}
      {providerNotice ? (
        <p className="shrink-0 border-t border-border/70 px-3 py-2 text-xs leading-snug text-muted-foreground">
          {providerNotice}
        </p>
      ) : null}
      {updateRequiredNotices.map(({ instanceId, notice, canUpdateInSettings }) => (
        <p
          key={instanceId}
          className="shrink-0 border-t border-border/70 px-3 py-2 text-xs leading-snug text-muted-foreground"
        >
          {notice}
          {canUpdateInSettings ? (
            <>
              {" "}
              <InlineButton
                onClick={() => {
                  onRequestClose?.();
                  void navigate({ to: "/settings/providers" });
                }}
              >
                <T>Providers &amp; models</T>
              </InlineButton>
            </>
          ) : null}
        </p>
      ))}
    </>
  );
}

function ModelPickerList({
  detailed,
  listRef,
  itemKeys,
  extraData,
  renderItem,
}: {
  detailed: boolean;
  listRef: RefObject<LegendListRef | null>;
  itemKeys: ReadonlyArray<string>;
  extraData: unknown;
  renderItem: (props: { item: string; index: number }) => ReactNode;
}) {
  const gt = useGT();
  const [showTopScrollFade, setShowTopScrollFade] = useState(false);
  const [showBottomScrollFade, setShowBottomScrollFade] = useState(false);
  const updateScrollFades = () => {
    const metrics = listRef.current?.getState();
    if (!metrics) return;
    setShowTopScrollFade(!metrics.isAtStart);
    setShowBottomScrollFade(!metrics.isAtEnd);
  };
  const scrollRef = useLegendListRef(listRef, updateScrollFades);

  return (
    <div
      className={cn(
        "relative min-h-0 overflow-hidden pr-px",
        itemKeys.length > 0 ? "flex-1 s2-b09-list" : "h-0",
      )}
    >
      <ComboboxListVirtualized aria-label={gt`Models`}>
        <LegendList<string>
          ref={scrollRef}
          data={itemKeys}
          extraData={extraData}
          keyExtractor={(modelKey) => modelKey}
          renderItem={renderItem}
          estimatedItemSize={detailed ? 56 : MODEL_LIST_ESTIMATED_ITEM_SIZE}
          drawDistance={480}
          recycleItems
          contentContainerClassName="pl-2 pr-px"
          ItemSeparatorComponent={ModelListSeparator}
          onLayout={updateScrollFades}
          onScroll={updateScrollFades}
          onReady={updateScrollFades}
          className={cn(
            "scrollbar-gutter-stable h-full overflow-x-hidden overscroll-y-contain py-1.5 [&::-webkit-scrollbar-track]:my-2",
            getVirtualizedScrollFadeClassName({
              top: showTopScrollFade,
              bottom: showBottomScrollFade,
            }),
          )}
        />
      </ComboboxListVirtualized>
    </div>
  );
}

// Capture gives picker shortcuts priority over the composer.
function WindowKeyDownListener({ onKeyDown }: { onKeyDown: (event: KeyboardEvent) => void }) {
  const view = useOwnerWindow();
  const handleKeyDown = useEffectEvent(onKeyDown);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes a capture-phase window keydown listener for the picker's lifetime
  useEffect(() => {
    const listener = (event: KeyboardEvent) => handleKeyDown(event);
    view.addEventListener("keydown", listener, true);
    return () => {
      view.removeEventListener("keydown", listener, true);
    };
  }, [view]);
  return null;
}

export const ModelPickerContent = memo(function ModelPickerContent(props: {
  environmentId: EnvironmentId | null;
  /** Keeps the open provider tab's catalog fresh for this directory. */
  workspaceCwd?: string | null;
  activeInstanceId: ProviderInstanceId;
  model: string;
  selectedModels?: ReadonlyArray<{ instanceId: ProviderInstanceId; model: string }>;
  onToggleModel?: (instanceId: ProviderInstanceId, model: string) => void;
  lockedProvider: ProviderDriverKind | null;
  lockedContinuationGroupKey?: string | null;
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  keybindings?: ResolvedKeybindingsConfig;
  modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  terminalOpen: boolean;
  onRequestClose?: () => void;
  onOpenProviderSetup?: (instanceId: ProviderInstanceId) => void;
  getModelDisabledReason?: (instanceId: ProviderInstanceId, model: string) => string | null;
  /** Says what this use needs from an agent. A blocked one also needs `getModelDisabledReason`. */
  getProviderNotice?: GetProviderNotice;
  onInstanceModelChange: (instanceId: ProviderInstanceId, model: string) => void;
  /** The owning popup moves focus here when it opens (its `initialFocus`). */
  searchInputRef: RefObject<HTMLInputElement | null>;
  /** The composer owns the model controls below the list. */
  docked?: boolean;
  currentEffort?: string | null | undefined;
  favoriteDraft?: {
    favorites: ReturnType<typeof useEnvironmentModelPreferences>["favorites"];
    toggle: (instanceId: ProviderInstanceId, model: string) => void;
  };
  effortForModel?: (instanceId: ProviderInstanceId, model: string) => string | undefined;
  /** Right at the end of the search text moves into the popup's effort column. */
  onFocusEffort?: () => void;
  /** Closes the list column, inside the popup's fixed height. */
  listFooter?: ReactNode;
  onAddProvider?: () => void;
  /** The composer shows the active model's options alongside every account and search. */
  split?: {
    tune?: ReactNode;
    /** Comparing: picks are staged, so the open account stays put and the options hide. */
    staging?: boolean;
    /** Marks each selected row with its order, the worktree it runs in. */
    numbered?: boolean;
  };
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useLocale();
  const {
    searchInputRef,
    keybindings: providedKeybindings,
    modelOptionsByInstance,
    instanceEntries,
    getModelDisabledReason,
    getProviderNotice,
    onInstanceModelChange,
    onToggleModel,
    onRequestClose,
    onOpenProviderSetup,
  } = props;
  const [searchQuery, setSearchQuery] = useState("");
  const modelListRef = useRef<LegendListRef | null>(null);
  const pickerContentRef = useRef<HTMLDivElement>(null);
  const view = useOwnerWindow();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes this picker's mount to global keydown handlers
  useLayoutEffect(() => registerModelPickerContent(view.document), [view]);
  const highlightedModelKeyRef = useRef<string | null>(null);
  const preferences = useEnvironmentModelPreferences(props.environmentId);
  const favorites = props.favoriteDraft?.favorites ?? preferences.favorites;
  const activeEntry = props.instanceEntries.find(
    (entry) => entry.instanceId === props.activeInstanceId,
  );
  const activeModel = resolveModelPickerSelectedModel({
    driverKind: activeEntry?.driverKind,
    model: props.model,
    options: modelOptionsByInstance.get(props.activeInstanceId) ?? [],
  });
  const activeModelSlug =
    activeModel?.slug ?? (props.model === ANTIGRAVITY_DEFAULT_MODEL ? "" : props.model);
  const activeModelKey = activeModelSlug
    ? modelPickerModelKey(props.activeInstanceId, activeModelSlug)
    : null;
  const selectedModelKeys = props.selectedModels?.map((selection) => {
    const entry = instanceEntries.find((entry) => entry.instanceId === selection.instanceId);
    const model = resolveModelPickerSelectedModel({
      driverKind: entry?.driverKind,
      model: selection.model,
      options: modelOptionsByInstance.get(selection.instanceId) ?? [],
    });
    return modelPickerModelKey(selection.instanceId, model?.slug ?? selection.model);
  });
  const selectedModelKeySet = new Set(
    selectedModelKeys ?? (activeModelKey ? [activeModelKey] : []),
  );
  const activeInstanceHasSelectableUnavailableModel =
    activeEntry !== undefined &&
    (modelOptionsByInstance.get(props.activeInstanceId) ?? []).some((option) =>
      shouldIncludeModelPickerOption({
        entry: activeEntry,
        option,
        activeInstanceId: props.activeInstanceId,
        activeModel: activeModelSlug,
      }),
    ) &&
    !isProviderInstancePickerReady(activeEntry);
  const activeInstanceNeedsSetup =
    onOpenProviderSetup !== undefined &&
    activeEntry !== undefined &&
    shouldOfferModelPickerSetup(
      activeEntry,
      modelOptionsByInstance.get(props.activeInstanceId) ?? [],
    );
  const [filterProviders, setFilterProviders] = useState(false);
  const split = props.split;
  const lockedProvider = props.lockedProvider;
  const lockedContinuationGroupKey = props.lockedContinuationGroupKey;
  const matchesLockedProvider = (
    entry: Pick<ProviderInstanceEntry, "driverKind" | "continuationGroupKey">,
  ): boolean => {
    if (lockedProvider === null) return true;
    if (entry.driverKind !== lockedProvider) return false;
    if (!lockedContinuationGroupKey) return true;
    return entry.continuationGroupKey === lockedContinuationGroupKey;
  };
  const combined =
    props.docked &&
    !split &&
    !filterProviders &&
    !activeInstanceNeedsSetup &&
    !activeInstanceHasSelectableUnavailableModel;
  const [selectedInstanceId, setSelectedInstanceId] = useState<ProviderInstanceId | "favorites">(
    () => {
      // Browse a replacement account without changing the draft's target.
      if (!activeEntry) {
        return (
          instanceEntries.find(
            (entry) => matchesLockedProvider(entry) && isProviderInstancePickerReady(entry),
          )?.instanceId ?? "favorites"
        );
      }
      if (
        props.lockedProvider !== null ||
        activeInstanceHasSelectableUnavailableModel ||
        activeInstanceNeedsSetup ||
        (props.split &&
          isProviderInstancePickerVisible(activeEntry) &&
          !favorites.some(
            (item) => item.provider === props.activeInstanceId && item.model === activeModelSlug,
          ))
      ) {
        return props.activeInstanceId;
      }
      const hasPickableFavorite = favorites.some((favorite) => {
        const entry = instanceEntries.find((entry) => entry.instanceId === favorite.provider);
        return (
          entry !== undefined &&
          (modelOptionsByInstance.get(favorite.provider) ?? []).some(
            (option) =>
              option.slug === favorite.model &&
              shouldIncludeModelPickerOption({
                entry,
                option,
                activeInstanceId: props.activeInstanceId,
                activeModel: activeModelSlug,
              }),
          )
        );
      });
      return hasPickableFavorite ? "favorites" : props.activeInstanceId;
    },
  );
  const { scanning: workspaceModelsScanning } = useProviderWorkspaceSnapshotRefresh({
    environmentId: props.environmentId,
    gitCwd: props.workspaceCwd ?? null,
    instanceId: selectedInstanceId === "favorites" ? undefined : selectedInstanceId,
  });
  const favoritesSet = new Set(favorites.map((fav) => providerModelKey(fav.provider, fav.model)));
  // Starring in a draft should leave the row under the pointer until the next role opens.
  const [draftOrder] = useState(() => (props.favoriteDraft ? favoritesSet : undefined));
  const [expandedLegacyInstances, setExpandedLegacyInstances] = useState(
    () =>
      new Set<ProviderInstanceId>(
        activeModel?.isLegacy &&
          !favoritesSet.has(providerModelKey(props.activeInstanceId, activeModelSlug))
          ? [props.activeInstanceId]
          : [],
      ),
  );
  // The thread's backend opens expanded, so its models show without a click.
  const [expandedSubProviderKeys, setExpandedSubProviderKeys] = useState(
    () =>
      new Set<string>(
        activeModel?.subProvider
          ? [modelPickerSubProviderSectionKey(props.activeInstanceId, activeModel.subProvider)]
          : [],
      ),
  );
  const serverKeybindings = useAtomValue(primaryServerKeybindingsAtom);
  const keybindings = providedKeybindings ?? serverKeybindings;
  const [searchHeight, setSearchHeight] = useState(0);
  const toggleFavorite = useToggleEnvironmentModelFavorite(props.environmentId);

  const focusSearchInput = () => {
    searchInputRef.current?.focus({ preventScroll: true });
  };

  const handleSelectInstance = (instanceId: ProviderInstanceId | "favorites") => {
    setSearchQuery("");
    if (props.docked) setFilterProviders(true);
    setSelectedInstanceId(instanceId);
    // Focusing the search on touch raises the on-screen keyboard on every provider tap.
    if (view.matchMedia("(pointer: coarse)").matches) return;
    view.requestAnimationFrame(() => {
      focusSearchInput();
    });
  };

  const toggleLegacySection = (instanceId: ProviderInstanceId) => {
    setExpandedLegacyInstances((expanded) => {
      const next = new Set(expanded);
      if (next.has(instanceId)) {
        next.delete(instanceId);
      } else {
        next.add(instanceId);
      }
      return next;
    });
  };

  const toggleSubProviderSection = (key: string) => {
    setExpandedSubProviderKeys((expanded) => {
      const next = new Set(expanded);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  };

  const modelJumpShortcutContext = {
    terminalFocus: false,
    terminalOpen: props.terminalOpen,
    modelPickerOpen: true,
  } as const;
  const canOpenProviderSetup = onOpenProviderSetup !== undefined;

  const entryByInstanceId = new Map(instanceEntries.map((entry) => [entry.instanceId, entry]));

  const selectableUnavailableInstanceIds = (() => {
    const instanceIds = new Set<ProviderInstanceId>();
    if (activeInstanceHasSelectableUnavailableModel) {
      instanceIds.add(props.activeInstanceId);
    }
    if (canOpenProviderSetup) {
      for (const entry of instanceEntries) {
        if (
          shouldOfferModelPickerSetup(entry, modelOptionsByInstance.get(entry.instanceId) ?? [])
        ) {
          instanceIds.add(entry.instanceId);
        }
      }
    }
    return instanceIds.size > 0 ? instanceIds : undefined;
  })();

  const flatModels = (() => {
    const out: ModelPickerItem[] = [];
    const seenKeys = new Set<string>();
    for (const [instanceId, models] of modelOptionsByInstance) {
      const entry = entryByInstanceId.get(instanceId);
      if (!entry) {
        continue;
      }
      const catalog = props.docked
        ? new Map(entry.snapshot.models.map((model) => [model.slug, model]))
        : null;
      for (const model of models) {
        const key = modelPickerModelKey(instanceId, model.slug);
        if (
          seenKeys.has(key) ||
          !shouldIncludeModelPickerOption({
            entry,
            option: model,
            activeInstanceId: props.activeInstanceId,
            activeModel: activeModelSlug,
          })
        ) {
          continue;
        }
        seenKeys.add(key);
        const reasoning = catalog
          ?.get(model.slug)
          ?.capabilities?.optionDescriptors?.find(isReasoningControl);
        const defaultEffort =
          reasoning?.type === "select"
            ? (reasoning.options.find((choice) => choice.id === reasoning.currentValue)?.label ??
              reasoning.options.find((choice) => choice.isDefault)?.label)
            : undefined;
        out.push({
          slug: model.slug,
          name: model.name,
          ...(props.docked ? { taskHint: taskHint(model.slug, gt) } : {}),
          ...(defaultEffort ? { defaultEffort } : {}),
          ...(model.shortName ? { shortName: model.shortName } : {}),
          ...(model.subProvider ? { subProvider: model.subProvider } : {}),
          ...(model.badge ? { badge: model.badge } : {}),
          ...(model.isLegacy ? { isLegacy: true } : {}),
          ...(model.isUnavailable ? { isUnavailable: true } : {}),
          instanceId,
          driverKind: entry.driverKind,
          instanceDisplayName: entry.displayName,
          ...(entry.accentColor ? { instanceAccentColor: entry.accentColor } : {}),
          ...(entry.acpRegistryAgentId ? { acpRegistryAgentId: entry.acpRegistryAgentId } : {}),
          ...(entry.acpRegistryIconUrl ? { acpRegistryIconUrl: entry.acpRegistryIconUrl } : {}),
          ...(entry.continuationGroupKey
            ? { continuationGroupKey: entry.continuationGroupKey }
            : {}),
        });
      }
    }
    return out;
  })();

  const subProvidersByInstance = new Map(
    instanceEntries.flatMap((entry) =>
      entry.snapshot.subProviders?.length
        ? [[entry.instanceId, entry.snapshot.subProviders] as const]
        : [],
    ),
  );
  const isLocked = lockedProvider !== null;
  const isSearching = searchQuery.trim().length > 0;
  // Fit the tallest tab so switching tabs never resizes the popup and moves the rail under the cursor.
  const tallestTabUnits = (() => {
    const unitsByTab = new Map<ProviderInstanceId | "favorites", number>();
    const addRow = (tab: ProviderInstanceId | "favorites") => {
      const previous = unitsByTab.get(tab);
      unitsByTab.set(
        tab,
        previous === undefined ? ROW_UNITS : previous + ROW_SEPARATOR_UNITS + ROW_UNITS,
      );
    };
    const tabsWithLegacyRow = new Set<ProviderInstanceId>();
    for (const model of flatModels) {
      if (!matchesLockedProvider(model)) continue;
      const isFavorite = favoritesSet.has(providerModelKey(model.instanceId, model.slug));
      if (isFavorite) addRow("favorites");
      if (model.isLegacy && !isFavorite) {
        tabsWithLegacyRow.add(model.instanceId);
      } else {
        addRow(model.instanceId);
      }
    }
    for (const instanceId of tabsWithLegacyRow) addRow(instanceId);
    for (const [instanceId, subProviders] of subProvidersByInstance) {
      for (const _subProvider of subProviders) addRow(instanceId);
    }
    return Math.max(0, ...unitsByTab.values());
  })();
  const lockedDisabledInstanceIds = (() => {
    if (!isLocked) {
      return undefined;
    }
    const disabled = new Set<ProviderInstanceId>();
    for (const entry of instanceEntries) {
      if (!matchesLockedProvider(entry)) {
        disabled.add(entry.instanceId);
      }
    }
    return disabled;
  })();
  const sidebarInstanceEntries = (() => {
    const enabledEntries = instanceEntries.filter(isProviderInstancePickerVisible);
    if (!isLocked) {
      return enabledEntries;
    }
    const available: ProviderInstanceEntry[] = [];
    const disabled: ProviderInstanceEntry[] = [];
    for (const entry of enabledEntries) {
      if (matchesLockedProvider(entry)) {
        available.push(entry);
      } else {
        disabled.push(entry);
      }
    }
    return [...available, ...disabled];
  })();
  const showSidebar = !combined && !isSearching && sidebarInstanceEntries.length > 0;
  const instanceOrder = instanceEntries.map((entry) => entry.instanceId);

  const accounts = new Map(
    sidebarInstanceEntries.map((entry) => [
      entry.instanceId,
      providerAccountLabel(entry, sidebarInstanceEntries, messages),
    ]),
  );
  const filteredModels = (() => {
    let result = flatModels;

    if (searchQuery.trim()) {
      const candidates =
        lockedProvider !== null ? result.filter((m) => matchesLockedProvider(m)) : result;
      return rankModelPickerSearch(candidates, searchQuery, (model) => ({
        name: model.name,
        slug: model.slug,
        ...(model.shortName ? { shortName: model.shortName } : {}),
        ...(model.subProvider ? { subProvider: model.subProvider } : {}),
        driverKind: model.driverKind,
        providerDisplayName: [
          model.instanceDisplayName,
          accounts.get(model.instanceId)?.name,
          model.taskHint,
        ]
          .filter(Boolean)
          .join(" "),
        isFavorite: favoritesSet.has(providerModelKey(model.instanceId, model.slug)),
      }));
    }

    if (combined) {
      return sortProviderModelItems(
        result.filter(
          (item) =>
            matchesLockedProvider(item) &&
            (!item.isLegacy ||
              favoritesSet.has(providerModelKey(item.instanceId, item.slug)) ||
              modelPickerModelKey(item.instanceId, item.slug) === activeModelKey),
        ),
        { favoriteModelKeys: draftOrder ?? favoritesSet, groupFavorites: true, instanceOrder },
      );
    }
    if (lockedProvider !== null) {
      result = result.filter((m) => matchesLockedProvider(m));
      if (selectedInstanceId === "favorites") {
        result = result.filter((m) => favoritesSet.has(providerModelKey(m.instanceId, m.slug)));
      } else {
        result = result.filter((m) => m.instanceId === selectedInstanceId);
      }
    } else if (selectedInstanceId === "favorites") {
      result = result.filter((m) => favoritesSet.has(providerModelKey(m.instanceId, m.slug)));
    } else {
      result = result.filter((m) => m.instanceId === selectedInstanceId);
    }

    return sortProviderModelItems(result, {
      favoriteModelKeys: favoritesSet,
      groupFavorites: selectedInstanceId !== "favorites",
      instanceOrder: selectedInstanceId === "favorites" ? instanceOrder : [],
    });
  })();

  const legacySection = (() => {
    if (combined || isSearching || selectedInstanceId === "favorites") {
      return null;
    }
    const currentModels: ModelPickerItem[] = [];
    const legacyModels: ModelPickerItem[] = [];
    for (const model of filteredModels) {
      const isLegacy =
        model.isLegacy && !favoritesSet.has(providerModelKey(model.instanceId, model.slug));
      (isLegacy ? legacyModels : currentModels).push(model);
    }
    if (legacyModels.length === 0) {
      return null;
    }
    return {
      key: modelPickerLegacySectionKey(selectedInstanceId),
      currentModels,
      legacyModels,
      isExpanded: expandedLegacyInstances.has(selectedInstanceId),
    };
  })();

  // A provider whose models run on several backends, such as fx, lists each
  // backend as a collapsible heading. Search and Favorites stay flat.
  const subProviderSections = (() => {
    const subProviders =
      combined || isSearching || selectedInstanceId === "favorites"
        ? undefined
        : subProvidersByInstance.get(selectedInstanceId);
    if (!subProviders || selectedInstanceId === "favorites") return null;
    const { ungrouped, groups } = groupModelsBySubProvider(
      filteredModels,
      subProviders,
      (model) => model.subProvider,
    );
    return {
      ungrouped,
      sections: groups.map(({ subProvider, models }) => {
        const key = modelPickerSubProviderSectionKey(selectedInstanceId, subProvider.name);
        return {
          key,
          name: subProvider.name,
          unavailableReason: subProvider.unavailableReason,
          models,
          isExpanded: expandedSubProviderKeys.has(key),
        };
      }),
    };
  })();
  const subProviderSectionByKey = new Map(
    subProviderSections?.sections.map((section) => [section.key, section] as const),
  );

  const visibleModels = (() => {
    if (subProviderSections) {
      return [
        ...subProviderSections.ungrouped,
        ...subProviderSections.sections.flatMap((section) =>
          section.isExpanded ? section.models : [],
        ),
      ];
    }
    if (!legacySection) {
      return filteredModels;
    }
    return [
      ...legacySection.currentModels,
      ...(legacySection.isExpanded ? legacySection.legacyModels : []),
    ];
  })();

  const selectedEntry =
    selectedInstanceId === "favorites" ? undefined : entryByInstanceId.get(selectedInstanceId);
  const providerSetupEntries =
    !isSearching && canOpenProviderSetup
      ? instanceEntries.filter(
          (entry) =>
            matchesLockedProvider(entry) &&
            shouldOfferModelPickerSetup(
              entry,
              modelOptionsByInstance.get(entry.instanceId) ?? [],
            ) &&
            (selectedEntry
              ? entry.instanceId === selectedEntry.instanceId
              : filteredModels.length === 0),
        )
      : [];

  const selectedProviderNotice =
    selectedEntry && !isSearching && isProviderInstancePickerReady(selectedEntry)
      ? (getProviderNotice?.(selectedEntry.instanceId) ?? null)
      : null;
  const hasProviderNotice = sidebarInstanceEntries.some(
    (entry) => getProviderNotice?.(entry.instanceId) != null,
  );

  const updateRequiredNotices = instanceEntries.flatMap((entry) => {
    const shown = isSearching
      ? matchesLockedProvider(entry)
      : entry.instanceId === selectedEntry?.instanceId;
    const notice = shown
      ? formatProviderUpdateRequiredNotice(entry.snapshot, searchQuery, messages, locale)
      : null;
    return notice
      ? [
          {
            instanceId: entry.instanceId,
            notice,
            canUpdateInSettings: !providerUpdateChannelLags(entry.snapshot, searchQuery),
          },
        ]
      : [];
  });

  const modelJumpModelKeys = visibleModels
    .filter((model) => !getModelDisabledReason?.(model.instanceId, model.slug))
    .slice(0, MODEL_PICKER_JUMP_KEYBINDING_COMMANDS.length)
    .map((model) => modelPickerModelKey(model.instanceId, model.slug));
  const allItemKeys = ((): string[] => [
    ...flatModels.map((model) => modelPickerModelKey(model.instanceId, model.slug)),
    ...new Set(
      flatModels
        .filter((model) => model.isLegacy)
        .map((model) => modelPickerLegacySectionKey(model.instanceId)),
    ),
    ...[...subProvidersByInstance].flatMap(([instanceId, subProviders]) =>
      subProviders.map((subProvider) =>
        modelPickerSubProviderSectionKey(instanceId, subProvider.name),
      ),
    ),
  ])();
  const filteredItemKeys = ((): string[] => {
    const keyOf = (model: ModelPickerItem) => modelPickerModelKey(model.instanceId, model.slug);
    if (subProviderSections) {
      return [
        ...subProviderSections.ungrouped.map(keyOf),
        ...subProviderSections.sections.flatMap((section) => [
          section.key,
          ...(section.isExpanded ? section.models.map(keyOf) : []),
        ]),
      ];
    }
    const modelKeys = visibleModels.map(keyOf);
    // The toggle trails the list, so expanding it reveals older models above it.
    return legacySection ? [...modelKeys, legacySection.key] : modelKeys;
  })();
  const filteredModelByKey = ((): ReadonlyMap<string, ModelPickerItem> =>
    new Map(
      visibleModels.map(
        (model) => [modelPickerModelKey(model.instanceId, model.slug), model] as const,
      ),
    ))();

  const handleModelSelect = (
    modelSlug: string,
    instanceId: ProviderInstanceId,
    additive = false,
  ): string | null => {
    // A refreshed catalog can reuse a removed row's ID as another model's name or alias.
    const model = filteredModelByKey.get(modelPickerModelKey(instanceId, modelSlug));
    if (!model || model.isUnavailable || getModelDisabledReason?.(instanceId, modelSlug)) {
      return null;
    }
    if (additive && onToggleModel) {
      onToggleModel(instanceId, modelSlug);
    } else {
      onInstanceModelChange(instanceId, modelSlug);
      if (split && !split.staging && searchQuery) setSelectedInstanceId(instanceId);
    }
    return modelSlug;
  };

  const modelJumpLabelByKey = modelJumpLabelsByKey(
    modelJumpModelKeys,
    keybindings,
    props.terminalOpen,
  );
  const badgedInstanceIds = new Set(
    instanceEntries
      .filter((entry) => shouldShowInstanceBadge(entry, instanceEntries))
      .map((entry) => entry.instanceId),
  );
  const selectionOrder = new Map(
    (selectedModelKeys ?? (activeModelKey ? [activeModelKey] : [])).map(
      (key, index) => [key, index + 1] as const,
    ),
  );
  const listsSeveralAccounts = isSearching || selectedInstanceId === "favorites";
  const badgeTextByInstanceId = new Map(
    instanceEntries
      .filter((entry) => badgedInstanceIds.has(entry.instanceId))
      .map(
        (entry) =>
          [entry.instanceId, resolveProviderInstanceInitials(entry, instanceEntries)] as const,
      ),
  );
  const modelListExtraData = {
    listsSeveralAccounts,
    numbered: split?.numbered,
    currentEffort: props.currentEffort,
    badgedInstanceIds,
    badgeTextByInstanceId,
    favoritesSet,
    modelJumpLabelByKey,
    activeModelKey,
    selectedModelKeySet,
  };

  const onWindowKeyDown = (event: globalThis.KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.repeat ||
      event.isComposing ||
      event.keyCode === 229 ||
      isCommandPaletteOpen(view)
    ) {
      return;
    }

    if (
      event.key === "Escape" &&
      searchQuery &&
      event.target instanceof Node &&
      (pickerContentRef.current?.closest(".s2-b09-sheet") ?? pickerContentRef.current)?.contains(
        event.target,
      )
    ) {
      event.preventDefault();
      event.stopPropagation();
      setSearchQuery("");
      focusSearchInput();
      return;
    }
    const command = resolveShortcutCommand(event, keybindings, {
      platform: navigator.platform,
      context: modelJumpShortcutContext,
    });
    if (command === "modelPicker.previousProvider" || command === "modelPicker.nextProvider") {
      event.preventDefault();
      event.stopPropagation();
      const next = adjacentModelPickerProvider({
        entries: sidebarInstanceEntries,
        selectedInstanceId,
        direction: command === "modelPicker.nextProvider" ? 1 : -1,
        disabledInstanceIds: lockedDisabledInstanceIds,
        selectableUnavailableInstanceIds,
      });
      handleSelectInstance(next);
      announce(
        next === "favorites"
          ? gt`Favorites`
          : (accounts.get(next)?.name ?? entryByInstanceId.get(next)?.displayName ?? next),
        "model-picker",
      );
      return;
    }
    const jumpIndex = modelPickerJumpIndexFromCommand(command ?? "");
    if (jumpIndex === null) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();

    const targetModelKey = modelJumpModelKeys[jumpIndex];
    if (!targetModelKey) {
      return;
    }
    const model = parseModelPickerModelKey(targetModelKey);
    if (!model) {
      return;
    }
    const selectedSlug = handleModelSelect(model.slug, model.instanceId);
    if (selectedSlug === null) return;
    const name = flatModels.find(
      (item) => item.slug === selectedSlug && item.instanceId === model.instanceId,
    )?.name;
    announce(gt`Model: ${{ name: name ?? selectedSlug }}`, "model-picker");
  };

  const searchField = (
    <ComboboxSearchInput
      ref={searchInputRef}
      aria-label={props.docked ? gt`Search by model, account or task` : gt`Search models...`}
      placeholder={props.docked ? gt`Search by model or task` : gt`Search models...`}
      value={searchQuery}
      onChange={(e) => {
        if (!isSearching) setSearchHeight(pickerContentRef.current?.offsetHeight ?? 0);
        setSearchQuery(e.target.value);
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) {
          (e as typeof e & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
          e.stopPropagation();
          return;
        }
        if (
          showSidebar &&
          !e.altKey &&
          !e.ctrlKey &&
          !e.metaKey &&
          ((e.key === "ArrowLeft" && !e.shiftKey && searchQuery.length === 0) ||
            (e.key === "Tab" && e.shiftKey && !split))
        ) {
          const sidebar = e.currentTarget
            .closest("[data-model-picker-content]")
            ?.querySelector("[data-model-picker-sidebar]");
          const button =
            sidebar?.querySelector<HTMLButtonElement>(
              'button[aria-pressed="true"]:not(:disabled)',
            ) ?? sidebar?.querySelector<HTMLButtonElement>("button:not(:disabled)");
          if (button) {
            e.preventDefault();
            e.stopPropagation();
            button.focus();
            return;
          }
        }
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onRequestClose?.();
          return;
        }
        if (
          props.onFocusEffort &&
          // Comparison candidates do not have an effort column until committed.
          !split?.staging &&
          e.key === "ArrowRight" &&
          !e.altKey &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.shiftKey &&
          e.currentTarget.selectionStart === searchQuery.length
        ) {
          e.preventDefault();
          e.stopPropagation();
          props.onFocusEffort();
          return;
        }
        if (e.key === "Enter" && highlightedModelKeyRef.current) {
          (e as typeof e & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
          e.preventDefault();
          e.stopPropagation();
          const legacyInstanceId = parseModelPickerLegacySectionKey(highlightedModelKeyRef.current);
          if (legacyInstanceId) {
            toggleLegacySection(legacyInstanceId);
            return;
          }
          if (subProviderSectionByKey.has(highlightedModelKeyRef.current)) {
            toggleSubProviderSection(highlightedModelKeyRef.current);
            return;
          }
          const model = parseModelPickerModelKey(highlightedModelKeyRef.current);
          if (model) {
            handleModelSelect(model.slug, model.instanceId, e.shiftKey);
          }
          return;
        }
        e.stopPropagation();
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
    />
  );
  const clearSearchButton =
    props.docked && searchQuery ? (
      <button
        type="button"
        aria-label={gt`Clear search`}
        onClick={() => {
          setSearchQuery("");
          focusSearchInput();
        }}
      >
        <XIcon size={15} aria-hidden="true" />
      </button>
    ) : null;
  const modelList = (
    <ModelPickerList
      detailed={!!props.docked && !split}
      listRef={modelListRef}
      itemKeys={filteredItemKeys}
      extraData={modelListExtraData}
      renderItem={({ item: modelKey, index }) => {
        if (legacySection?.key === modelKey) {
          return (
            <ComboboxItem
              hideIndicator
              index={index}
              value={modelKey}
              aria-expanded={legacySection.isExpanded}
              className="group w-full cursor-pointer"
            >
              <span className="text-sm leading-snug text-muted-foreground group-hover:text-foreground group-data-highlighted:text-foreground">
                {legacySection.isExpanded
                  ? gt({ context: "collapses the list of older models" })`Show less`
                  : gt({ context: "expands the list of older models" })`Show more`}
              </span>
            </ComboboxItem>
          );
        }
        const subProviderSection = subProviderSectionByKey.get(modelKey);
        if (subProviderSection) {
          const unavailable = subProviderSection.unavailableReason !== undefined;
          return (
            <ComboboxItem
              hideIndicator
              index={index}
              value={modelKey}
              disabled={unavailable}
              aria-expanded={unavailable ? undefined : subProviderSection.isExpanded}
              className="group w-full cursor-pointer"
            >
              <div className="min-w-0 flex-1 text-left">
                <div className="flex min-w-0 items-center gap-2">
                  <div className="min-w-0 truncate text-sm font-normal leading-snug">
                    {subProviderSection.name}
                  </div>
                  {unavailable ? (
                    <Badge variant="outline" size="sm">
                      {gt({ context: "backend cannot be used right now" })`Unavailable`}
                    </Badge>
                  ) : null}
                </div>
                <div className="mt-1 text-xs font-normal leading-snug text-muted-foreground">
                  {subProviderSection.unavailableReason ??
                    gt`${plural(
                      { count: subProviderSection.models.length },
                      {
                        one: part`${{ count: subProviderSection.models.length }} model`,
                        other: part`${{ count: subProviderSection.models.length }} models`,
                      },
                    )}`}
                </div>
              </div>
              {unavailable ? null : (
                <ChevronRightIcon
                  className={cn(
                    "size-4 shrink-0 transition-transform",
                    subProviderSection.isExpanded && "rotate-90",
                  )}
                />
              )}
            </ComboboxItem>
          );
        }
        const model = filteredModelByKey.get(modelKey);
        if (!model) {
          return null;
        }
        const disabledReason = getModelDisabledReason?.(model.instanceId, model.slug) ?? null;
        return (
          <ModelListRow
            key={modelKey}
            index={index}
            slug={model.slug}
            name={model.name}
            subProvider={model.subProvider}
            instanceId={model.instanceId}
            driverKind={model.driverKind}
            providerDisplayName={model.instanceDisplayName}
            detailed={props.docked && !split}
            taskHint={model.taskHint}
            effort={
              props.effortForModel
                ? props.effortForModel(model.instanceId, model.slug)
                : modelKey === activeModelKey
                  ? (props.currentEffort ?? model.defaultEffort)
                  : model.defaultEffort
            }
            providerAccentColor={model.instanceAccentColor}
            acpRegistryAgentId={model.acpRegistryAgentId}
            acpRegistryIconUrl={model.acpRegistryIconUrl}
            isFavorite={favoritesSet.has(providerModelKey(model.instanceId, model.slug))}
            isSelected={
              selectedModelKeys !== undefined
                ? selectedModelKeySet.has(modelKey)
                : modelKey === activeModelKey
            }
            favoriteStarOnHover={selectedInstanceId === "favorites" && !isSearching}
            showInstanceBadge={badgedInstanceIds.has(model.instanceId)}
            providerBadgeText={badgeTextByInstanceId.get(model.instanceId)}
            showNewBadge={model.badge === "new"}
            unavailable={
              model.isUnavailable === true ||
              getProviderNotice?.(model.instanceId)?.blocked === true
            }
            jumpLabel={modelJumpLabelByKey.get(modelKey) ?? null}
            disabledReason={disabledReason}
            onToggleFavorite={props.favoriteDraft?.toggle ?? toggleFavorite}
            {...(split
              ? {
                  split: true,
                  showProviderIcon: listsSeveralAccounts,
                  detail: listsSeveralAccounts
                    ? (accounts.get(model.instanceId)?.name ?? model.instanceDisplayName)
                    : model.subProvider,
                  selectionNumber: split.numbered ? selectionOrder.get(modelKey) : undefined,
                }
              : {})}
          />
        );
      }}
    />
  );
  const providerNotices = (
    <ModelPickerProviderNotices
      providerNotice={selectedProviderNotice?.message ?? null}
      setupEntries={providerSetupEntries}
      updateRequiredNotices={updateRequiredNotices}
      emptyLabel={
        !combined && selectedInstanceId === "favorites" && !isSearching
          ? gt`No favorites yet`
          : workspaceModelsScanning
            ? gt`Searching project models...`
            : gt`No models found`
      }
      onRequestClose={onRequestClose}
      onOpenProviderSetup={onOpenProviderSetup}
    />
  );
  const sidebar = (
    <ModelPickerSidebar
      selectedInstanceId={selectedInstanceId}
      onSelectInstance={handleSelectInstance}
      onFocusSearch={focusSearchInput}
      instanceEntries={sidebarInstanceEntries}
      badgeTextByInstanceId={badgeTextByInstanceId}
      showFavorites
      {...(getProviderNotice ? { getProviderNotice } : {})}
      {...(split ? { accounts } : {})}
      {...(props.onAddProvider ? { onAddProvider: props.onAddProvider } : {})}
      {...(selectableUnavailableInstanceIds ? { selectableUnavailableInstanceIds } : {})}
      {...(lockedDisabledInstanceIds
        ? {
            disabledInstanceIds: lockedDisabledInstanceIds,
            getDisabledInstanceTooltip: (provider: string) =>
              gt`${{ provider }} is unavailable in this thread. Start a new thread to switch providers.`,
          }
        : {})}
    />
  );
  const paneEntry = isSearching ? undefined : selectedEntry;
  const paneAccount = paneEntry ? accounts.get(paneEntry.instanceId) : undefined;
  const paneHeading =
    !paneEntry || !paneAccount ? (
      <div className="s2-b09-between">
        <b>{isSearching ? gt`Search results` : gt`Favorites`}</b>
        <span>{filteredModels.length}</span>
      </div>
    ) : (
      <div className="s2-b09-acctline">
        {onOpenProviderSetup ? (
          <button
            type="button"
            className="s2-b09-identity"
            aria-label={`${paneAccount.name}, ${gt`Provider settings`}`}
            onClick={() => {
              onRequestClose?.();
              onOpenProviderSetup(paneEntry.instanceId);
            }}
          >
            <span>{paneAccount.name}</span>
            <ChevronRightIcon aria-hidden="true" className="size-3" />
          </button>
        ) : (
          <span className="s2-b09-identity">{paneAccount.name}</span>
        )}
        {paneAccount.plan ? <span className="s2-b09-plan">{paneAccount.plan}</span> : null}
      </div>
    );

  return (
    // One provider, so moving between provider icons does not repeat the hover delay.
    <TooltipProvider>
      <WindowKeyDownListener onKeyDown={onWindowKeyDown} />
      <div
        ref={pickerContentRef}
        className={
          split
            ? "s2-b09-picker"
            : cn(
                "relative flex w-screen max-w-90 flex-row overflow-hidden",
                props.docked ? "w-full max-w-none" : "max-h-86.5",
              )
        }
        style={
          split
            ? undefined
            : props.docked
              ? { height: `${4.25 + 3.625 * Math.min(4, Math.max(1, filteredItemKeys.length))}rem` }
              : isSearching
                ? { height: searchHeight }
                : {
                    minHeight: `min(calc(var(--spacing) * ${tallestTabUnits + LIST_CHROME_UNITS + (hasProviderNotice ? PROVIDER_NOTICE_UNITS : 0)} + 1px), calc(var(--spacing) * 86.5))`,
                  }
        }
        data-model-picker-content="true"
      >
        {!split && showSidebar ? sidebar : null}

        <Combobox<string, boolean>
          inline
          items={allItemKeys}
          filteredItems={filteredItemKeys}
          filter={null}
          autoHighlight
          open
          virtualized
          multiple={onToggleModel !== undefined}
          value={onToggleModel ? [...selectedModelKeySet] : activeModelKey}
          onItemHighlighted={(modelKey, eventDetails) => {
            highlightedModelKeyRef.current = typeof modelKey === "string" ? modelKey : null;
            if (eventDetails.reason === "keyboard" && eventDetails.index >= 0) {
              void modelListRef.current?.scrollIndexIntoView?.({
                index: eventDetails.index,
                animated: false,
              });
            }
          }}
          onValueChange={(value, details) => {
            const modelKey = Array.isArray(value)
              ? (value.find((key) => !selectedModelKeySet.has(key)) ??
                [...selectedModelKeySet].find((key) => !value.includes(key)))
              : value;
            if (typeof modelKey !== "string") {
              return;
            }
            const legacyInstanceId = parseModelPickerLegacySectionKey(modelKey);
            if (legacyInstanceId) {
              toggleLegacySection(legacyInstanceId);
              return;
            }
            if (subProviderSectionByKey.has(modelKey)) {
              toggleSubProviderSection(modelKey);
              return;
            }
            const model = parseModelPickerModelKey(modelKey);
            if (model) {
              handleModelSelect(
                model.slug,
                model.instanceId,
                "shiftKey" in details.event && details.event.shiftKey === true,
              );
            }
          }}
        >
          {split ? (
            <div className="s2-b09-split">
              {showSidebar ? sidebar : null}
              <div className="s2-b09-pane">
                <div className="s2-b09-search">
                  {searchField}
                  {clearSearchButton}
                </div>
                {paneHeading}
                {modelList}
                {providerNotices}
                {props.listFooter}
              </div>
              {!split.staging ? split.tune : null}
            </div>
          ) : (
            <div
              className={cn(
                "flex min-h-0 flex-1 flex-col overflow-hidden bg-muted/40",
                showSidebar && "border-l border-border/70",
                props.docked && "cq-model-list",
              )}
            >
              <div className={props.docked ? "cq-model-search" : "contents"}>
                {searchField}
                {clearSearchButton}
                {props.docked &&
                  sidebarInstanceEntries.length > 0 &&
                  !isSearching &&
                  !activeInstanceNeedsSetup &&
                  !activeInstanceHasSelectableUnavailableModel && (
                    <button
                      type="button"
                      aria-label={messages(msg("Providers"))}
                      aria-pressed={filterProviders}
                      onClick={() => setFilterProviders(!filterProviders)}
                    >
                      <ListFilterIcon size={16} aria-hidden="true" />
                    </button>
                  )}
              </div>

              {modelList}
              {providerNotices}
              {props.listFooter}
            </div>
          )}
        </Combobox>
      </div>
    </TooltipProvider>
  );
});
