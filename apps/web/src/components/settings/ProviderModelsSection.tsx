import {
  ArrowDownIcon,
  ArrowUpIcon,
  InfoIcon,
  LockIcon,
  PencilIcon,
  PlusIcon,
  RotateCcwIcon,
  StarIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import { msg, T, useGT, useMessages, Var, plural, part as gtPart } from "gt-react";
import { memo, useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import type {
  ProviderDriverKind,
  ProviderInstanceId,
  ServerProviderModel,
} from "@t3tools/contracts";
import { isReasoningControl } from "@t3tools/client-runtime/model-traits";
import { type CustomModelDefinition, normalizeCustomModelSlug } from "@t3tools/shared/model";
import { foldSearchText } from "@t3tools/shared/path";

import { useStableCallback } from "../../hooks/useStableCallback";
import type { MessageResolver } from "../../i18n/messages";
import { cn } from "../../lib/utils";
import { sortModelsForProviderInstance } from "../../modelOrdering";
import { MAX_CUSTOM_MODEL_LENGTH } from "../../modelSelection";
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
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { CustomModelEditor } from "./CustomModelEditor";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const FILTER_THRESHOLD = 4;

const PROVIDER_ALIAS_SLUGS = new Set(["default", "auto"]);

const NEW_CUSTOM_MODEL: CustomModelDefinition = { slug: "", name: "", capabilities: null };

function hasReasoningControl(model: ServerProviderModel): boolean {
  return (model.capabilities?.optionDescriptors ?? []).some(isReasoningControl);
}

// Reasoning is the norm, so only its absence is labeled, and only when other models have it.
// Custom and null capabilities are fallbacks or user-written, not discovered, so they prove nothing.
// Alias slugs ("default", Cursor's "auto") defer to the provider's own model choice, so reasoning is unknown.
function describeModelCapabilities(
  model: ServerProviderModel,
  flagMissingReasoning: boolean,
  resolve: MessageResolver,
): string[] {
  const descriptors = model.capabilities?.optionDescriptors ?? [];
  const labels: string[] = [];
  const hasFastMode = descriptors.some(
    (descriptor) =>
      descriptor.id === "fastMode" ||
      (descriptor.id === "serviceTier" &&
        descriptor.type === "select" &&
        descriptor.options.some((option) => option.id === "fast" || option.label === "Fast")),
  );
  if (hasFastMode) labels.push(resolve(msg("Fast mode")));
  if (
    flagMissingReasoning &&
    !model.isCustom &&
    model.capabilities &&
    !PROVIDER_ALIAS_SLUGS.has(model.slug) &&
    !hasReasoningControl(model)
  ) {
    labels.push(resolve(msg("No reasoning")));
  }
  return labels;
}

function groupModelsForDisplay<T extends { readonly slug: string; readonly isCustom: boolean }>(
  models: ReadonlyArray<T>,
  options: {
    readonly favoriteModels: ReadonlySet<string>;
    readonly hiddenModels: ReadonlySet<string>;
    readonly modelOrder: ReadonlyArray<string>;
  },
): T[] {
  const ordered = sortModelsForProviderInstance(models, {
    favoriteModels: options.favoriteModels,
    groupFavorites: true,
    modelOrder: options.modelOrder,
  });
  const isHidden = (model: T) => !model.isCustom && options.hiddenModels.has(model.slug);
  return [
    ...ordered.filter((model) => options.favoriteModels.has(model.slug)),
    ...ordered.filter((model) => !options.favoriteModels.has(model.slug) && !isHidden(model)),
    ...ordered.filter((model) => !options.favoriteModels.has(model.slug) && isHidden(model)),
  ];
}

function nextHiddenModelsForBulkToggle(
  models: ReadonlyArray<Pick<ServerProviderModel, "slug" | "isCustom">>,
  hiddenModels: ReadonlyArray<string>,
): string[] {
  const builtInSlugs = models.filter((model) => !model.isCustom).map((model) => model.slug);
  const builtInSlugSet = new Set(builtInSlugs);
  const allBuiltInModelsHidden = builtInSlugs.every((slug) => hiddenModels.includes(slug));

  if (allBuiltInModelsHidden) {
    return hiddenModels.filter((slug) => !builtInSlugSet.has(slug));
  }

  return [...new Set([...hiddenModels, ...builtInSlugs])];
}

type Editor = { readonly mode: "add" } | { readonly mode: "edit"; readonly slug: string };
type Confirm =
  | { readonly kind: "remove"; readonly slug: string; readonly name: string }
  | { readonly kind: "reset" };

interface ProviderModelsSectionProps {
  readonly instanceId: ProviderInstanceId;
  readonly driverKind: ProviderDriverKind | null;
  readonly models: ReadonlyArray<ServerProviderModel>;
  readonly customModels: ReadonlyArray<CustomModelDefinition>;
  readonly canManageCustomModels: boolean;
  readonly canWritePreferences?: boolean;
  readonly hiddenModels: ReadonlyArray<string>;
  readonly favoriteModels: ReadonlyArray<string>;
  readonly modelOrder: ReadonlyArray<string>;
  /** Resolves true once the custom models are saved. */
  readonly onChange: (next: ReadonlyArray<CustomModelDefinition>) => Promise<boolean>;
  readonly onHiddenModelsChange: (
    next: ReadonlyArray<string>,
    affectedModels: ReadonlyArray<string>,
  ) => void;
  readonly onFavoriteModelsChange: (next: ReadonlyArray<string>) => void;
  readonly onToggleFavorite: (model: string) => void;
  readonly onModelOrderChange: (next: ReadonlyArray<string>) => void;
}

/** One provider instance's picker catalog: favorites, order, visibility and custom models. */
export function ProviderModelsSection({
  instanceId,
  driverKind,
  models,
  customModels,
  canManageCustomModels,
  canWritePreferences = true,
  hiddenModels,
  favoriteModels,
  modelOrder,
  onChange,
  onHiddenModelsChange,
  onFavoriteModelsChange,
  onToggleFavorite,
  onModelOrderChange,
}: ProviderModelsSectionProps) {
  const gt = useGT();
  const [filter, setFilter] = useState("");
  const [editor, setEditor] = useState<Editor | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [editorFailed, setEditorFailed] = useState(false);
  const [removeFailure, setRemoveFailure] = useState<{ slug: string; name: string } | null>(null);
  const [inspecting, setInspecting] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const attemptRef = useRef(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollToSlugRef = useRef<string | null>(null);
  // Focus waits for the list to change when an action moves or removes rows, since React moving a
  // focused node drops its focus.
  const pendingFocusRef = useRef<{
    readonly keys: ReadonlyArray<string>;
    readonly until: string | null;
  } | null>(null);
  // A row toggled on its own keeps its placement until a bulk toggle or remount regroups the list.
  const [heldPlacements, setHeldPlacements] = useState<ReadonlyMap<string, boolean>>(
    () => new Map(),
  );
  const hiddenModelSet = new Set(hiddenModels);
  const favoriteModelSet = new Set(favoriteModels);
  const reportedSlugs = new Set(models.map((model) => model.slug));
  // A favorite the provider no longer reports (disabled, signed out, model removed)
  // still needs a row, or its star could never be cleared.
  const unreportedFavoriteModels = favoriteModels.flatMap((slug): ServerProviderModel[] =>
    reportedSlugs.has(slug) ? [] : [{ slug, name: slug, isCustom: false, capabilities: null }],
  );
  const listedModels = [...models, ...unreportedFavoriteModels];
  const placedHiddenSet = new Set(
    listedModels
      .filter((model) => heldPlacements.get(model.slug) ?? hiddenModelSet.has(model.slug))
      .map((model) => model.slug),
  );
  const displayModels = groupModelsForDisplay(listedModels, {
    favoriteModels: favoriteModelSet,
    hiddenModels: placedHiddenSet,
    modelOrder,
  });
  const favoriteCount = displayModels.filter((model) => favoriteModelSet.has(model.slug)).length;
  const hiddenCount = displayModels.filter(
    (model) => !model.isCustom && hiddenModelSet.has(model.slug),
  ).length;
  const flagMissingReasoning = models.some(hasReasoningControl);
  const groupOf = (model: (typeof displayModels)[number]) =>
    favoriteModelSet.has(model.slug)
      ? "favorite"
      : !model.isCustom && placedHiddenSet.has(model.slug)
        ? "hidden"
        : "visible";
  const listSignature = displayModels
    .map((model) => `${model.slug}:${groupOf(model)}:${hiddenModelSet.has(model.slug)}`)
    .join("\n");
  const focusAfter = (keys: ReadonlyArray<string>, waitForListChange = false) => {
    pendingFocusRef.current = { keys, until: waitForListChange ? listSignature : null };
  };
  const normalizedFilter = foldSearchText(filter.trim());
  const showFilter = models.length > FILTER_THRESHOLD || normalizedFilter.length > 0;
  const isFiltering = normalizedFilter.length > 0;
  const visibleModels = isFiltering
    ? displayModels.filter(
        (model) =>
          foldSearchText(model.name).includes(normalizedFilter) ||
          foldSearchText(model.slug).includes(normalizedFilter),
      )
    : displayModels;

  // Rows move between groups and the editor swaps with the list, so focus and scroll targets are
  // found only once the commit that renders them lands.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves DOM focus and scroll to rows a later commit renders
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const pending = pendingFocusRef.current;
    if (pending && pending.until !== listSignature) {
      const targets = [...root.querySelectorAll<HTMLElement>("[data-focus-key]")];
      const target = pending.keys
        .map((key) => targets.find((element) => element.dataset.focusKey === key))
        .find((element) => element && !(element as HTMLButtonElement).disabled);
      if (target) {
        pendingFocusRef.current = null;
        target.focus();
      }
    }
    const slug = scrollToSlugRef.current;
    if (slug === null) return;
    const row = root.querySelector<HTMLElement>(`[data-model-slug="${CSS.escape(slug)}"]`);
    if (!row) return;
    scrollToSlugRef.current = null;
    row.scrollIntoView({ block: "nearest" });
  });

  const builtInModels = models.filter((model) => !model.isCustom);
  const allBuiltInModelsHidden =
    builtInModels.length > 0 && builtInModels.every((model) => hiddenModels.includes(model.slug));
  const canAddCustomModels = driverKind !== "antigravity" && canManageCustomModels;
  const focusKey = (part: string, slug: string) => `b06-${part}-${instanceId}-${slug}`;

  const findSlugProblem = (normalized: string): string | null => {
    if (!normalized) return gt`Enter the ID of the model to add.`;
    if (models.some((model) => !model.isCustom && model.slug === normalized)) {
      return gt`This provider already offers that model.`;
    }
    if (normalized.length > MAX_CUSTOM_MODEL_LENGTH) {
      return gt`Shorten the model ID to ${{ max: MAX_CUSTOM_MODEL_LENGTH }} characters or fewer.`;
    }
    if (customModels.some((entry) => entry.slug === normalized)) {
      return gt`You already added that model.`;
    }
    return null;
  };

  const closeEditor = (focus: ReadonlyArray<string>) => {
    attemptRef.current += 1;
    focusAfter(focus);
    setIsSaving(false);
    setEditorFailed(false);
    setEditor(null);
  };

  const saveCustomModels = async (
    next: ReadonlyArray<CustomModelDefinition>,
    onSaved: () => void,
  ) => {
    const attempt = ++attemptRef.current;
    setIsSaving(true);
    setEditorFailed(false);
    const saved = await onChange(next);
    // Cancel and further typing bump the attempt, so a late result cannot close a newer draft.
    if (attempt !== attemptRef.current) return;
    setIsSaving(false);
    if (!saved) {
      setEditorFailed(true);
      return;
    }
    onSaved();
  };

  const handleAdd = (definition: CustomModelDefinition) => {
    if (!canAddCustomModels || isSaving) return;
    const slug = normalizeCustomModelSlug(definition.slug);
    if (!slug || findSlugProblem(slug)) return;
    void saveCustomModels([...customModels, { ...definition, slug }], () => {
      scrollToSlugRef.current = slug;
      setFilter("");
      setAnnouncement(gt`${{ name: definition.name }} added to the model picker.`);
      closeEditor([focusKey("edit", slug), "b06-add"]);
    });
  };

  const handleSaveEdit = (next: CustomModelDefinition) => {
    if (!canManageCustomModels || isSaving) return;
    void saveCustomModels(
      customModels.map((entry) => (entry.slug === next.slug ? next : entry)),
      () => closeEditor([focusKey("edit", next.slug), "b06-add"]),
    );
  };

  const handleRemove = async (slug: string, name: string) => {
    if (!canManageCustomModels) return;
    setRemoveFailure(null);
    const nextOrder = modelOrder.filter((model) => model !== slug);
    const nextFavorites = favoriteModels.filter((model) => model !== slug);
    const saved = await onChange(customModels.filter((entry) => entry.slug !== slug));
    if (!saved) {
      focusAfter(["b06-retry"]);
      setRemoveFailure({ slug, name });
      return;
    }
    focusAfter(["b06-add", "b06-filter"]);
    if (nextOrder.length !== modelOrder.length) onModelOrderChange(nextOrder);
    if (nextFavorites.length !== favoriteModels.length) onFavoriteModelsChange(nextFavorites);
    setAnnouncement(gt`${{ name }} removed. Other providers are unchanged.`);
  };

  const handleReset = () => {
    if (!canWritePreferences) return;
    setHeldPlacements(new Map());
    if (hiddenModels.length > 0) onHiddenModelsChange([], hiddenModels);
    if (modelOrder.length > 0) onModelOrderChange([]);
    if (favoriteModels.length > 0) onFavoriteModelsChange([]);
    focusAfter(["b06-reset", "b06-add"], true);
    setAnnouncement(gt`Model list reset. Custom models are unchanged.`);
  };

  const setHidden = (slug: string, hidden: boolean) => {
    if (!canWritePreferences || hidden === hiddenModelSet.has(slug)) return;
    const name = displayModels.find((model) => model.slug === slug)?.name ?? slug;
    focusAfter([focusKey("show", slug)], true);
    setHeldPlacements((current) =>
      current.has(slug) ? current : new Map(current).set(slug, hiddenModelSet.has(slug)),
    );
    onHiddenModelsChange(
      hidden ? [...hiddenModels, slug] : hiddenModels.filter((model) => model !== slug),
      [slug],
    );
    setAnnouncement(
      hidden
        ? gt`${{ name }} is hidden from the model picker.`
        : gt`${{ name }} is back in the model picker.`,
    );
  };

  const handleToggleFavorite = (slug: string) => {
    if (!canWritePreferences) return;
    const name = displayModels.find((model) => model.slug === slug)?.name ?? slug;
    // An unreported favorite's row goes away once unstarred.
    focusAfter([focusKey("star", slug), "b06-add", "b06-filter"], true);
    onToggleFavorite(slug);
    setAnnouncement(
      favoriteModelSet.has(slug)
        ? gt`${{ name }} removed from favorites.`
        : gt`${{ name }} added to favorites. The selected model hasn't changed.`,
    );
  };

  const handleMove = (slug: string, direction: -1 | 1) => {
    if (!canWritePreferences || isFiltering) return;
    const index = displayModels.findIndex((model) => model.slug === slug);
    const nextIndex = index + direction;
    if (index < 0 || nextIndex < 0 || nextIndex >= displayModels.length) return;
    const group = groupOf(displayModels[index]!);
    if (group !== groupOf(displayModels[nextIndex]!)) return;
    const next = displayModels.map((model) => model.slug);
    [next[index], next[nextIndex]] = [next[nextIndex]!, next[index]!];
    const groupSlugs = displayModels.filter((model) => groupOf(model) === group);
    const position = groupSlugs.findIndex((model) => model.slug === slug) + direction + 1;
    const same = focusKey(direction < 0 ? "up" : "down", slug);
    const other = focusKey(direction < 0 ? "down" : "up", slug);
    // At the group's edge the pressed arrow disables, so focus moves to the other one.
    focusAfter([same, other], true);
    onModelOrderChange(next);
    setAnnouncement(
      gt`${{ name: displayModels[index]!.name }} moved to ${{ position }} of ${{ size: groupSlugs.length }}.`,
    );
  };

  const handleOpen = useStableCallback((slug: string) => {
    const model = displayModels.find((candidate) => candidate.slug === slug);
    if (!model) return;
    if (!model.isCustom) {
      setInspecting(slug);
      return;
    }
    if (!canManageCustomModels) return;
    attemptRef.current += 1;
    setEditorFailed(false);
    setRemoveFailure(null);
    setIsSaving(false);
    setEditor({ mode: "edit", slug });
  });
  const rowHandlers = {
    onToggleFavorite: useStableCallback(handleToggleFavorite),
    onMove: useStableCallback(handleMove),
    onSetHidden: useStableCallback(setHidden),
    onOpen: handleOpen,
    onRemove: useStableCallback((slug: string, name: string) =>
      setConfirm({ kind: "remove", slug, name }),
    ),
  };

  const editingEntry =
    editor?.mode === "edit" ? customModels.find((entry) => entry.slug === editor.slug) : undefined;
  const inspectedModel =
    inspecting === null ? undefined : displayModels.find((model) => model.slug === inspecting);
  const counts = [
    gt`${plural(
      { count: models.length },
      {
        one: gtPart`${{ count: models.length }} model`,
        other: gtPart`${{ count: models.length }} models`,
      },
    )}`,
    ...(favoriteCount > 0
      ? [
          gt`${plural(
            { count: favoriteCount },
            {
              one: gtPart`${{ count: favoriteCount }} favorite`,
              other: gtPart`${{ count: favoriteCount }} favorites`,
            },
          )}`,
        ]
      : []),
    ...(hiddenCount > 0
      ? [
          gt`${plural(
            { count: hiddenCount },
            {
              other: gtPart`${{ count: hiddenCount }} hidden`,
            },
          )}`,
        ]
      : []),
  ];

  return (
    <div ref={rootRef} className="s2-b06" data-stage2="B06">
      <p className="sr-only" role="status">
        {announcement}
      </p>
      {editor !== null && (editor.mode === "add" || editingEntry) ? (
        <CustomModelEditor
          key={editor.mode === "add" ? `${instanceId}:add` : `${instanceId}:${editor.slug}:edit`}
          instanceId={instanceId}
          driverKind={driverKind}
          mode={editor.mode}
          entry={editingEntry ?? NEW_CUSTOM_MODEL}
          builtInModels={builtInModels}
          saving={isSaving}
          failed={editorFailed}
          findSlugProblem={findSlugProblem}
          onSave={editor.mode === "add" ? handleAdd : handleSaveEdit}
          onDraftChange={() => {
            attemptRef.current += 1;
            setIsSaving(false);
          }}
          onCancel={() =>
            closeEditor(
              editor.mode === "add" ? ["b06-add"] : [focusKey("edit", editor.slug), "b06-add"],
            )
          }
        />
      ) : null}
      {(editor === null || isSaving || (editor.mode === "edit" && !editingEntry)) && (
        <>
          <div className="s2-b06-bar">
            <p>{isSaving ? gt`Saving…` : models.length > 0 ? counts.join(", ") : null}</p>
            {canAddCustomModels ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-focus-key="b06-add"
                onClick={() => {
                  attemptRef.current += 1;
                  setEditorFailed(false);
                  setRemoveFailure(null);
                  setIsSaving(false);
                  setEditor({ mode: "add" });
                }}
              >
                <PlusIcon className="size-3" />
                <T>Add custom model</T>
              </Button>
            ) : null}
          </div>

          {!canWritePreferences ? (
            <p className="s2-b06-note">
              <LockIcon className="size-3.5" aria-hidden />
              {gt`This connection can view these models, not change them.`}
            </p>
          ) : null}

          {removeFailure ? (
            <div role="alert" className="s2-b06-message" data-tone="bad">
              <TriangleAlertIcon className="size-3.5" aria-hidden />
              <span>
                {gt`${{ name: removeFailure.name }} wasn't removed. It's still in the list.`}
              </span>
              <Button
                size="xs"
                variant="outline"
                disabled={!canManageCustomModels}
                data-focus-key="b06-retry"
                onClick={() => void handleRemove(removeFailure.slug, removeFailure.name)}
              >
                <T>Try again</T>
              </Button>
            </div>
          ) : null}

          {showFilter ? (
            <Input
              type="text"
              role="searchbox"
              dir="auto"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key !== "Escape" ||
                  event.nativeEvent.isComposing ||
                  event.keyCode === 229
                )
                  return;
                if (!filter && !event.repeat) return;
                event.stopPropagation();
                setFilter("");
              }}
              placeholder={gt`Filter models`}
              size="sm"
              spellCheck={false}
              autoComplete="off"
              aria-label={gt`Filter models`}
              data-focus-key="b06-filter"
            />
          ) : null}
          {isFiltering ? (
            <p className="s2-b06-hint">
              {gt`Showing ${{ shown: visibleModels.length }} of ${{ total: displayModels.length }}. Clear the filter to change the order.`}
            </p>
          ) : null}

          <ul className="s2-b06-catalog" aria-label={gt`Models`}>
            {visibleModels.length === 0 ? (
              <li className="s2-b06-empty">
                {isFiltering
                  ? gt`No model matches. Clear the filter to see all of them.`
                  : gt`This provider has not reported its models yet.`}
              </li>
            ) : null}
            {visibleModels.map((model) => {
              const group = groupOf(model);
              const index = displayModels.indexOf(model);
              const previousModel = displayModels[index - 1];
              const nextModel = displayModels[index + 1];
              const orderable = !isFiltering && group !== "hidden";
              return (
                <ProviderModelRow
                  key={`${instanceId}:${model.slug}`}
                  model={model}
                  instanceId={instanceId}
                  isHidden={!model.isCustom && hiddenModelSet.has(model.slug)}
                  isFavorite={group === "favorite"}
                  canMoveUp={
                    orderable && previousModel !== undefined && groupOf(previousModel) === group
                  }
                  canMoveDown={orderable && nextModel !== undefined && groupOf(nextModel) === group}
                  flagMissingReasoning={flagMissingReasoning}
                  canWritePreferences={canWritePreferences}
                  canManageCustomModels={canManageCustomModels}
                  {...rowHandlers}
                />
              );
            })}
          </ul>

          <div className="s2-b06-foot">
            <p>{gt`Stars, order and visibility apply to this provider only.`}</p>
            <span>
              {builtInModels.length > 0 ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  disabled={!canWritePreferences}
                  onClick={() => {
                    setHeldPlacements(new Map());
                    onHiddenModelsChange(
                      nextHiddenModelsForBulkToggle(models, hiddenModels),
                      builtInModels.map((model) => model.slug),
                    );
                  }}
                >
                  {allBuiltInModelsHidden ? gt`Show all` : gt`Hide all`}
                </Button>
              ) : null}
              <Button
                type="button"
                size="xs"
                variant="ghost-muted"
                disabled={!canWritePreferences}
                data-focus-key="b06-reset"
                onClick={() => setConfirm({ kind: "reset" })}
              >
                <RotateCcwIcon className="size-3" />
                {gt`Reset list`}
              </Button>
            </span>
          </div>
        </>
      )}

      <Dialog
        open={inspectedModel !== undefined}
        onOpenChange={(open) => {
          if (!open) setInspecting(null);
        }}
      >
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>{inspectedModel?.name}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            {inspectedModel ? <ModelDetails model={inspectedModel} /> : null}
          </DialogPanel>
          <DialogFooter variant="bare">
            <Button onClick={() => setInspecting(null)}>
              <T>Done</T>
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      <AlertDialog
        open={confirm !== null}
        onOpenChange={(open) => {
          if (!open) setConfirm(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm?.kind === "remove" ? (
                <T>
                  Remove <Var>{confirm.name}</Var>?
                </T>
              ) : (
                gt`Reset the model list?`
              )}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.kind === "remove"
                ? gt`It leaves the model picker for this provider. Conversations that used it keep their history.`
                : gt`Every hidden model returns, favorites are cleared and the provider's order comes back. Custom models stay.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant={confirm?.kind === "remove" ? "destructive" : "default"}
              onClick={() => {
                const current = confirm;
                setConfirm(null);
                if (current?.kind === "remove") void handleRemove(current.slug, current.name);
                else if (current?.kind === "reset") handleReset();
              }}
            >
              {confirm?.kind === "remove" ? gt`Remove custom model` : gt`Reset list`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}

function ModelDetails({ model }: { readonly model: ServerProviderModel }) {
  const gt = useGT();
  const descriptors = model.capabilities?.optionDescriptors ?? [];
  const reasoning = descriptors.find(
    (descriptor) => descriptor.type === "select" && isReasoningControl(descriptor),
  );
  const others = descriptors.filter((descriptor) => descriptor !== reasoning);
  return (
    <dl className="s2-b06-details">
      <div>
        <dt>
          <T>Model ID</T>
        </dt>
        <dd>
          <code>{model.slug}</code>
        </dd>
      </div>
      <div>
        <dt>{gt({ context: "model option name" })`Reasoning`}</dt>
        <dd>
          {reasoning?.type === "select"
            ? reasoning.options.map((option) => option.label || option.id).join(", ")
            : gt({ context: "no options" })`None`}
        </dd>
      </div>
      <div>
        <dt>
          <T>Options in the composer</T>
        </dt>
        <dd>
          {others.length > 0
            ? others.map((descriptor) => descriptor.label).join(", ")
            : gt({ context: "no options" })`None`}
        </dd>
      </div>
    </dl>
  );
}

function IconAction({
  label,
  hint,
  children,
  ...button
}: {
  readonly label: string;
  readonly hint: ReactNode;
  readonly children: ReactElement;
  readonly disabled?: boolean;
  readonly onClick: () => void;
  readonly "aria-pressed"?: boolean;
  readonly "aria-haspopup"?: "dialog";
  readonly "data-focus-key"?: string;
}) {
  return (
    <SharedTooltipTrigger
      render={<Button size="icon-xs" variant="ghost-muted" aria-label={label} {...button} />}
      label={hint}
    >
      {children}
    </SharedTooltipTrigger>
  );
}

const ProviderModelRow = memo(function ProviderModelRow({
  model,
  instanceId,
  isHidden,
  isFavorite,
  canMoveUp,
  canMoveDown,
  flagMissingReasoning,
  canWritePreferences,
  canManageCustomModels,
  onToggleFavorite,
  onMove,
  onSetHidden,
  onOpen,
  onRemove,
}: {
  readonly model: ServerProviderModel;
  readonly instanceId: ProviderInstanceId;
  readonly isHidden: boolean;
  readonly isFavorite: boolean;
  readonly canMoveUp: boolean;
  readonly canMoveDown: boolean;
  readonly flagMissingReasoning: boolean;
  readonly canWritePreferences: boolean;
  readonly canManageCustomModels: boolean;
  readonly onToggleFavorite: (slug: string) => void;
  readonly onMove: (slug: string, direction: -1 | 1) => void;
  readonly onSetHidden: (slug: string, hidden: boolean) => void;
  readonly onOpen: (slug: string) => void;
  readonly onRemove: (slug: string, name: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const key = (part: string) => `b06-${part}-${instanceId}-${model.slug}`;
  const details = [
    ...(isHidden ? [gt`Hidden from picker`] : []),
    ...(model.isCustom ? [gt({ context: "a model the person added" })`Custom`] : []),
    ...describeModelCapabilities(model, flagMissingReasoning, m),
  ];
  const pickerTooltip = model.isCustom
    ? gt`Custom models are always shown in the picker`
    : isHidden
      ? gt`Hidden from picker`
      : gt`Shown in picker`;

  return (
    <li
      data-model-slug={model.slug}
      data-hidden={isHidden ? "" : undefined}
      className="s2-b06-item"
    >
      <span className="s2-b06-name">
        <span>
          <button
            type="button"
            className="s2-b06-title"
            dir="auto"
            aria-haspopup={model.isCustom ? undefined : "dialog"}
            disabled={model.isCustom && !canManageCustomModels}
            onClick={() => onOpen(model.slug)}
          >
            {model.name}
          </button>
          {model.name !== model.slug ? <code>{model.slug}</code> : null}
        </span>
        {details.length > 0 ? <small>{details.join(" · ")}</small> : null}
      </span>
      <span className="s2-b06-tools">
        <IconAction
          label={
            isFavorite
              ? gt`Remove ${{ name: model.name }} from favorites`
              : gt`Add ${{ name: model.name }} to favorites`
          }
          hint={isFavorite ? gt`Remove from favorites` : gt`Add to favorites`}
          aria-pressed={isFavorite}
          disabled={!canWritePreferences}
          data-focus-key={key("star")}
          onClick={() => onToggleFavorite(model.slug)}
        >
          <StarIcon className={cn("size-3.5", isFavorite && "fill-current text-warning")} />
        </IconAction>
        <IconAction
          label={gt`Move ${{ name: model.name }} up`}
          hint={<T>Move up</T>}
          disabled={!canWritePreferences || !canMoveUp}
          data-focus-key={key("up")}
          onClick={() => onMove(model.slug, -1)}
        >
          <ArrowUpIcon className="size-3.5" />
        </IconAction>
        <IconAction
          label={gt`Move ${{ name: model.name }} down`}
          hint={<T>Move down</T>}
          disabled={!canWritePreferences || !canMoveDown}
          data-focus-key={key("down")}
          onClick={() => onMove(model.slug, 1)}
        >
          <ArrowDownIcon className="size-3.5" />
        </IconAction>
        {model.isCustom ? (
          <>
            <IconAction
              label={gt`Edit ${{ name: model.slug }}`}
              hint={<T>Edit name and options</T>}
              disabled={!canManageCustomModels}
              data-focus-key={key("edit")}
              onClick={() => onOpen(model.slug)}
            >
              <PencilIcon className="size-3.5" />
            </IconAction>
            <IconAction
              label={gt`Remove ${{ name: model.slug }}`}
              hint={<T>Remove custom model</T>}
              disabled={!canManageCustomModels}
              data-focus-key={key("remove")}
              onClick={() => onRemove(model.slug, model.name)}
            >
              <Trash2Icon className="size-3.5" />
            </IconAction>
          </>
        ) : (
          <IconAction
            label={gt`Details for ${{ name: model.name }}`}
            hint={gt({ context: "a model's ID and options" })`Details`}
            aria-haspopup="dialog"
            data-focus-key={key("edit")}
            onClick={() => onOpen(model.slug)}
          >
            <InfoIcon className="size-3.5" />
          </IconAction>
        )}
        {/* Disabled switches receive no pointer events; wrap the tooltip trigger. */}
        <SharedTooltipTrigger
          render={<span className="flex shrink-0 items-center" />}
          label={pickerTooltip}
        >
          <Switch
            size="sm"
            checked={!isHidden}
            disabled={!canWritePreferences || model.isCustom}
            onCheckedChange={(checked) => onSetHidden(model.slug, !checked)}
            aria-label={gt`Show ${{ name: model.name }} in the model picker`}
            data-focus-key={key("show")}
          />
        </SharedTooltipTrigger>
      </span>
    </li>
  );
});
