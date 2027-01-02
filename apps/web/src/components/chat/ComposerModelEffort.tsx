import {
  buildTraitsTriggerDisplay,
  fitsInlineChoices,
  getDescriptorStringValue,
  groupProviderOptions,
  isReasoningControl,
  selectableProviderOptionChoices,
  serviceTierSpeed,
} from "@t3tools/client-runtime/model-traits";
import type { ProviderOptionDescriptor, RuntimeMode } from "@t3tools/contracts";
import type { EffortDisplay } from "@t3tools/contracts/settings";
import { getProviderOptionCurrentLabel } from "@t3tools/shared/model";
import { msg, T, useGT, useMessages, mSource } from "gt-react";
import { ChevronDownIcon, ChevronUpIcon, WorkflowIcon, ZapIcon } from "lucide-react";
import {
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  use,
  useId,
  useRef,
  useState,
} from "react";

import type { MessageResolver } from "~/i18n/messages";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuTrigger,
} from "../ui/menu";
import { Switch } from "../ui/switch";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import type { ComposerControlSize } from "./ComposerControl";
import {
  ComposerPermissionsSection,
  type ComposerPermissionDetails,
  type RuntimeModeOption,
} from "./ComposerFooterControls";
import { composerFloatingLayerProps, focusCheckedPermission } from "./composerEventScope";
import { focusEffortRow, levelScrollDelta } from "./ComposerModelEffort.logic";
import { EffortGlyph, FastBolt, resolveEffortGlyph } from "./EffortGlyph";
import { DockedPickerContext } from "./ProviderModelPicker";
import {
  getTraitsSectionVisibility,
  type TraitsSelectionInput,
  ULTRATHINK_IN_BODY_NOTE,
  useTraitsSelection,
} from "./TraitsPicker";
import "./composerModelEffort.css";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

type SelectDescriptor = Extract<ProviderOptionDescriptor, { type: "select" }>;
type BooleanDescriptor = Extract<ProviderOptionDescriptor, { type: "boolean" }>;

/** Service tiers, Claude's Fast mode, and Ultracode sit in the footer, not the column. */
function splitSpeed(
  selects: ReadonlyArray<SelectDescriptor>,
  toggles: ReadonlyArray<BooleanDescriptor>,
) {
  const speedSelect = selects.find((descriptor) => descriptor.id === "serviceTier") ?? null;
  const fastToggle = toggles.find((descriptor) => descriptor.id === "fastMode") ?? null;
  const ultracodeToggle = toggles.find((descriptor) => descriptor.id === "ultracode") ?? null;
  return {
    speedSelect,
    fastToggle,
    ultracodeToggle,
    columnSelects: selects.filter((descriptor) => descriptor !== speedSelect),
    columnToggles: toggles.filter(
      (descriptor) => descriptor !== fastToggle && descriptor !== ultracodeToggle,
    ),
  };
}

/** The reasoning control the column lists as levels, wherever the agent put it. */
function effortDescriptor(
  selects: ReadonlyArray<SelectDescriptor>,
  toggles: ReadonlyArray<BooleanDescriptor>,
) {
  const { columnSelects, columnToggles } = splitSpeed(selects, toggles);
  return [...columnSelects, ...columnToggles].find(isReasoningControl) ?? null;
}

/**
 * What the model trigger shows after the model name: the effort word (or bars, per the
 * Appearance setting), a bolt for Fast, a workflow icon for Ultracode, and other traits such as a
 * context window.
 */
export function describeComposerEffort(
  traits: TraitsSelectionInput | null,
  effortDisplay: EffortDisplay,
  size: ComposerControlSize,
  resolve: MessageResolver = mSource,
): { suffix: ReactNode; detail: string | null; effortLabel?: string } {
  if (!traits) return { suffix: null, detail: null };
  const visibility = getTraitsSectionVisibility({ ...traits, resolve });
  if (!visibility.hasAnyControls) return { suffix: null, detail: null };
  const modelSelection =
    traits.instanceId && traits.model
      ? { instanceId: traits.instanceId, model: traits.model, options: traits.modelOptions ?? [] }
      : null;
  const primary = visibility.primarySelectDescriptor;
  const display = buildTraitsTriggerDisplay(
    {
      descriptors: visibility.descriptors,
      primarySelectDescriptorId: primary?.id ?? null,
      ultrathinkPromptControlled: visibility.ultrathinkPromptControlled,
      modelSelection,
      reportedModelSelection: traits.reportedModelSelection,
    },
    resolve,
  );
  // The same reasoning control the column lists, wherever the agent put it among its options.
  const reasoning = effortDescriptor(visibility.selectDescriptors, visibility.booleanDescriptors);
  const ultrathink = visibility.ultrathinkPromptControlled && reasoning === primary;
  const glyph =
    reasoning?.type === "select"
      ? resolveEffortGlyph(
          reasoning,
          ultrathink
            ? "ultrathink"
            : getDescriptorStringValue(reasoning, modelSelection, traits.reportedModelSelection),
        )
      : null;
  // Workflow levels such as Ultracode always show their name; the setting names every level.
  const word = glyph
    ? (glyph.special ?? (effortDisplay === "label" ? glyph.label : null))
    : !reasoning
      ? null
      : reasoning.type === "boolean"
        ? reasoning.currentValue === true
          ? resolve(msg`${{ option: reasoning.label }} On`)
          : resolve(msg`${{ option: reasoning.label }} Off`)
        : ultrathink
          ? "Ultrathink"
          : (getProviderOptionCurrentLabel(
              reasoning,
              modelSelection,
              traits.reportedModelSelection,
            ) ?? (reasoning.id === "thinking" ? reasoning.label : null));
  // Agent options such as modes live in the picker; the trigger adds only the context window.
  const contextWindow =
    visibility.contextWindowDescriptor &&
    getProviderOptionCurrentLabel(
      visibility.contextWindowDescriptor,
      modelSelection,
      traits.reportedModelSelection,
    );
  if (!word && !glyph && !display.speedIcon && !display.ultracode && !contextWindow)
    return { suffix: null, detail: display.label };
  return {
    detail: display.label,
    ...(glyph ? { effortLabel: glyph.label } : {}),
    suffix: (
      <span
        data-composer-model-traits=""
        className={cn(
          // One clipped line: a trait without room wraps out of sight whole, so none is cut through
          // or runs under the next control.
          "flex h-6 min-w-0 flex-wrap items-center gap-1.5 overflow-clip text-muted-foreground group-hover/model-trigger:text-foreground group-data-pressed/model-trigger:text-foreground group-data-popup-open/model-trigger:text-foreground",
          // A word space after the model name: the regular trigger's gap is wider than one.
          size === "sm" && "-ms-0.5",
          // Bars cannot shorten like a word, so an empty first item lets them wrap too.
          glyph && !glyph.special && "before:-ms-1.5 before:h-full",
        )}
      >
        {word && glyph && !glyph.special && (
          <span className="cq-effort-meter" aria-hidden>
            <EffortGlyph count={glyph.count} filled={glyph.filled} size={size} />
          </span>
        )}
        {word ? (
          <span data-composer-control-label className="max-w-24 truncate">
            {word}
          </span>
        ) : glyph ? (
          <EffortGlyph count={glyph.count} filled={glyph.filled} size={size} />
        ) : null}
        {display.speedIcon ? <FastBolt ultra={display.speedIcon === "ultrafast"} /> : null}
        {display.ultracode ? (
          <WorkflowIcon aria-hidden="true" data-composer-control-icon className="size-3" />
        ) : null}
        {contextWindow ? (
          <span
            // A label, so icon-only footers drop it; compacted rows drop it before the model.
            data-composer-control-label
            data-composer-secondary-trait
            className="max-w-24 truncate text-xs"
          >
            {contextWindow}
          </span>
        ) : null}
      </span>
    ),
  };
}

const COLUMN_LABEL = "px-2 pt-1.5 pb-1 font-medium text-muted-foreground text-xs";

/**
 * Scrolls the level row, and nothing around it, so a chosen level past an edge comes into view.
 * `scrollIntoView` could also scroll the popup while it opens, or the page behind it.
 */
function revealLevel(level: HTMLElement | null) {
  const row = level?.parentElement;
  if (!level || !row || row.scrollWidth <= row.clientWidth) return;
  const inset = Number.parseFloat(getComputedStyle(row).scrollPaddingInlineStart) || 0;
  row.scrollLeft += levelScrollDelta(
    row.getBoundingClientRect(),
    level.getBoundingClientRect(),
    inset,
  );
}

/** The levels share one row, which scrolls instead of wrapping when they cannot all fit. */
function LevelRow(props: { label: string; describedBy?: string | undefined; children: ReactNode }) {
  return (
    <div data-effort-track>
      <div role="radiogroup" aria-label={props.label} aria-describedby={props.describedBy}>
        {props.children}
      </div>
    </div>
  );
}

function LevelChoice(props: {
  label: string;
  /** Shown on hover; the row is too tight to print it beside the label. */
  description?: string | undefined;
  selected: boolean;
  /** The row's one tab stop: the selected level, else the first when none shows as selected. */
  tabStop: boolean;
  isDefault?: boolean | undefined;
  disabled?: boolean;
  onPick: () => void;
}) {
  const gt = useGT();
  const levelProps = {
    type: "button",
    role: "radio",
    "aria-checked": props.selected,
    disabled: props.disabled,
    "data-effort-row": true,
    // Focus lands on a level after a model pick, and a typed letter finds one by its label.
    "data-effort-level": props.label,
    // The arrow keys move between levels.
    tabIndex: props.tabStop ? 0 : -1,
    // Whether it was picked here or by a shortcut, the chosen level never stays past an edge.
    ref: props.selected ? revealLevel : undefined,
    onClick: props.onPick,
  } as const;
  const content = (
    <>
      <span>{props.label}</span>
      {props.isDefault ? (
        <span className="sr-only">{gt({ context: "marks the default option" })`Default`}</span>
      ) : null}
    </>
  );
  if (!props.description) return <button {...levelProps}>{content}</button>;
  return (
    <SharedTooltipTrigger
      render={<button {...levelProps} />}
      label={props.description}
      className="max-w-56"
    >
      {content}
    </SharedTooltipTrigger>
  );
}

function moveBetweenRows(event: KeyboardEvent<HTMLElement>) {
  const horizontal = event.key === "ArrowLeft" || event.key === "ArrowRight";
  const arrow = horizontal || event.key === "ArrowDown" || event.key === "ArrowUp";
  if (
    !arrow &&
    (event.key.length !== 1 ||
      event.key.trim() === "" ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.nativeEvent.isComposing)
  )
    return;
  // An option's menu is a React child here, but it moves through its own items.
  if (!event.currentTarget.contains(event.target as Node)) return;
  // The levels and the options sit in different parts of the sheet but walk as one list.
  const list = event.currentTarget.closest("[data-effort-list]") ?? event.currentTarget;
  const rows = Array.from(list.querySelectorAll<HTMLElement>("[data-effort-row]:not(:disabled)"));
  const index = rows.findIndex((row) => row.contains(list.ownerDocument.activeElement));
  if (horizontal && !rows[index]?.hasAttribute("data-effort-level")) return;
  const forward = event.key === "ArrowDown" || event.key === "ArrowRight";
  if (horizontal && !rows[index + (forward ? 1 : -1)]?.hasAttribute("data-effort-level")) return;
  const next = arrow
    ? rows[Math.min(rows.length - 1, Math.max(0, index + (forward ? 1 : -1)))]
    : [...rows.slice(index + 1), ...rows.slice(0, index + 1)].find((row) =>
        row.dataset.effortLevel?.toLowerCase().startsWith(event.key.toLowerCase()),
      );
  if (!next) return;
  event.preventDefault();
  event.stopPropagation();
  focusEffortRow(next);
}

function EffortLevels(props: { traits: TraitsSelectionInput }) {
  const traits = useTraitsSelection(props.traits);
  const effort = effortDescriptor(traits.selectDescriptors, traits.booleanDescriptors);
  if (traits.modelIsUnavailable) {
    return (
      <>
        {traits.descriptors.map((descriptor) => {
          const value = traits.currentLabel(descriptor);
          return value ? (
            <div key={descriptor.id}>
              <div className={COLUMN_LABEL}>{descriptor.label}</div>
              <div className="px-2 pb-1.5 text-muted-foreground/80 text-xs">{value}</div>
            </div>
          ) : null;
        })}
      </>
    );
  }
  if (!effort) return <NoEffortRow />;
  const locked = effort.id === traits.primarySelectDescriptor?.id && traits.ultrathinkInBodyText;
  return <EffortRows descriptor={effort} traits={traits} locked={locked} />;
}

type TraitsSelection = ReturnType<typeof useTraitsSelection>;

function EffortRows(props: {
  descriptor: ProviderOptionDescriptor;
  traits: TraitsSelection;
  locked: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const lockNoteId = useId();
  const { descriptor, traits } = props;
  if (descriptor.type === "boolean") {
    const on = descriptor.currentValue === true;
    return (
      <LevelRow label={descriptor.label}>
        {([true, false] as const).map((value) => (
          <LevelChoice
            key={String(value)}
            label={
              value ? gt({ context: "option state" })`On` : gt({ context: "option state" })`Off`
            }
            selected={on === value}
            tabStop={on === value}
            onPick={() => traits.changeBoolean(descriptor.id, value)}
          />
        ))}
      </LevelRow>
    );
  }
  const { locked } = props;
  const value = traits.selectValue(descriptor);
  const choices = selectableProviderOptionChoices(descriptor);
  const standard = choices.find((option) => option.isDefault);
  // An "Ultrathink:" prefix selects a level the row does not offer.
  const shown = choices.some((option) => option.id === value);
  return (
    <>
      {standard && !locked ? (
        <button
          type="button"
          className="cq-effort-default"
          disabled={value === standard.id}
          onClick={() => traits.changeSelect(descriptor, standard.id)}
        >
          {gt({ context: "marks the default option" })`Default`}
          {value !== standard.id && <> · {standard.label}</>}
        </button>
      ) : null}
      {locked ? (
        <p id={lockNoteId} className="cq-effort-lock pb-1.5 text-muted-foreground/80 text-xs">
          {messages(ULTRATHINK_IN_BODY_NOTE)}
        </p>
      ) : null}
      <LevelRow label={descriptor.label} describedBy={locked ? lockNoteId : undefined}>
        {choices.map((option, index) => (
          <LevelChoice
            key={option.id}
            label={option.label}
            selected={option.id === value}
            tabStop={shown ? option.id === value : index === 0}
            description={option.description}
            isDefault={option.isDefault}
            disabled={locked}
            onPick={() => traits.changeSelect(descriptor, option.id)}
          />
        ))}
      </LevelRow>
    </>
  );
}

const OPTION_ROW =
  "flex min-h-7 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-start text-foreground text-xs outline-none hover:bg-foreground/[0.07] focus-visible:bg-foreground/[0.07] pointer-coarse:min-h-10";

/** One select, such as an agent's session mode: its name and current choice, with the rest in a menu. */
function OptionMenuRow(props: {
  descriptor: SelectDescriptor;
  traits: TraitsSelection;
  tabStop: boolean;
}) {
  const gt = useGT();
  const descriptionId = useId();
  const { descriptor, traits } = props;
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const choices = selectableProviderOptionChoices(descriptor);
  const value = traits.selectValue(descriptor);
  const current = choices.find((choice) => choice.id === value)?.label ?? "";
  const summary = `${descriptor.label}: ${current}`;
  const [cutSummary, setCutSummary] = useState<string | null>(null);
  const measureCut = (valueSpan: HTMLElement | null) => {
    const label = valueSpan?.previousElementSibling;
    if (!valueSpan || !label) return;
    const parts = [label, valueSpan];
    return observeResize(parts, () => {
      const isCut = parts.some((part) => part.scrollWidth > part.clientWidth);
      setCutSummary(isCut ? summary : null);
    });
  };
  return (
    <Menu
      open={open}
      // A modal menu would cover the picker, so the next click there would only close it.
      modal={false}
      onOpenChange={setOpen}
      onOpenChangeComplete={(isOpen) => {
        if (!isOpen) return;
        const checked = popupRef.current?.querySelector<HTMLElement>(
          '[role="menuitemradio"][aria-checked="true"]',
        );
        checked?.focus({ preventScroll: true });
        checked?.scrollIntoView({ block: "nearest" });
      }}
    >
      {/* No hover opening: an opened menu takes focus, which would steal typing from search. */}
      <SharedTooltipTrigger
        label={summary}
        className="max-w-64"
        disabled={cutSummary !== summary || open}
        render={
          <MenuTrigger
            render={
              <button
                ref={triggerRef}
                type="button"
                data-effort-row
                tabIndex={props.tabStop ? 0 : -1}
                aria-label={summary}
                className={cn(OPTION_ROW, "data-popup-open:bg-foreground/[0.07]")}
                onKeyDown={(event) => {
                  if (event.key !== "ArrowRight") return;
                  event.preventDefault();
                  event.stopPropagation();
                  setOpen(true);
                }}
              />
            }
          />
        }
      >
        <OptionLabel>{descriptor.label}</OptionLabel>
        {/* A long choice gives way first, but keeps close to half the row (most letters are under 1ch). */}
        <span
          ref={measureCut}
          dir="auto"
          className="ms-auto shrink-[100] truncate text-end text-muted-foreground"
          style={{ minWidth: `min(45%, ${current.length * 0.75}ch)` }}
        >
          {current}
        </span>
        <ChevronDownIcon
          aria-hidden="true"
          className="-me-1 size-3.5 shrink-0 text-muted-foreground"
        />
      </SharedTooltipTrigger>
      <MenuPopup
        ref={popupRef}
        side="bottom"
        align="end"
        className="max-w-72"
        data-model-picker-option-menu
        {...composerFloatingLayerProps}
        onBlur={(event) => {
          // Base UI skips focus-out dismissal when a shortcut moves focus programmatically.
          // Check the positioner, not the popup, so Tab through its focus guards still works.
          const container = event.currentTarget.parentElement ?? event.currentTarget;
          if (
            event.relatedTarget instanceof Node &&
            !container.contains(event.relatedTarget) &&
            !triggerRef.current?.contains(event.relatedTarget)
          ) {
            setOpen(false);
          }
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft") return;
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
        }}
      >
        {descriptor.description ? (
          <p
            id={descriptionId}
            dir="auto"
            className="px-2 pt-1 pb-1.5 text-pretty text-muted-foreground text-xs"
          >
            {descriptor.description}
          </p>
        ) : null}
        <MenuRadioGroup
          aria-label={descriptor.label}
          aria-describedby={descriptor.description ? descriptionId : undefined}
          value={value}
          onValueChange={(next: string) => {
            if (next !== value) traits.changeSelect(descriptor, next);
          }}
        >
          {choices.map((choice) => (
            <MenuRadioItem key={choice.id} value={choice.id} closeOnClick>
              <span className="flex items-center gap-3">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span dir="auto" className="truncate">
                    {choice.label}
                  </span>
                  {choice.description ? (
                    <span dir="auto" className="line-clamp-2 text-muted-foreground text-xs">
                      {choice.description}
                    </span>
                  ) : null}
                </span>
                {choice.isDefault ? (
                  <span className="text-muted-foreground/70 text-xs">
                    {gt({ context: "marks the default option" })`Default`}
                  </span>
                ) : null}
                <MenuRadioItemIndicator />
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

function OptionLabel(props: { description?: string | undefined; children: string }) {
  const label = (
    <span dir="auto" className="min-w-0 truncate">
      {props.children}
    </span>
  );
  if (!props.description) return label;
  return (
    <SharedTooltipTrigger render={label} label={props.description} className="max-w-64">
      {props.children}
    </SharedTooltipTrigger>
  );
}

/** Two or three short choices show side by side, so picking one takes a single press. */
function OptionSegmentsRow(props: {
  descriptor: SelectDescriptor;
  traits: TraitsSelection;
  tabStop: boolean;
}) {
  const { descriptor, traits } = props;
  const value = traits.selectValue(descriptor);
  const choices = selectableProviderOptionChoices(descriptor);
  const shown = choices.some((choice) => choice.id === value);
  return (
    <div data-effort-row className={cn(OPTION_ROW, "cursor-default pe-1 hover:bg-transparent")}>
      <OptionLabel description={descriptor.description}>{descriptor.label}</OptionLabel>
      <div className="ms-auto shrink-0">
        <ToggleGroup
          size="segmented-sm"
          aria-label={descriptor.label}
          aria-description={descriptor.description}
          value={[value]}
          onValueChange={([next]) => {
            // Pressing the chosen segment again reports no value; the choice stays.
            if (next !== undefined && next !== value) traits.changeSelect(descriptor, next);
          }}
        >
          {choices.map((choice, index) => {
            const item = (
              <ToggleGroupItem
                key={choice.id}
                value={choice.id}
                tabIndex={props.tabStop && (shown ? choice.id === value : index === 0) ? 0 : -1}
              >
                {choice.label}
              </ToggleGroupItem>
            );
            return choice.description ? (
              <SharedTooltipTrigger
                key={choice.id}
                render={item}
                label={choice.description}
                className="max-w-64"
              >
                {choice.label}
              </SharedTooltipTrigger>
            ) : (
              item
            );
          })}
        </ToggleGroup>
      </div>
    </div>
  );
}

/** A two-state option toggles in place; a menu would add a click for nothing. */
function OptionSwitchRow(props: {
  descriptor: BooleanDescriptor;
  traits: TraitsSelection;
  tabStop: boolean;
}) {
  const { descriptor, traits } = props;
  return (
    <label className={cn(OPTION_ROW, "has-focus-visible:bg-foreground/[0.07]")}>
      <OptionLabel description={descriptor.description}>{descriptor.label}</OptionLabel>
      <span className="ms-auto flex shrink-0">
        <Switch
          size="sm"
          checked={descriptor.currentValue === true}
          onCheckedChange={(next) => traits.changeBoolean(descriptor.id, next)}
          aria-label={descriptor.label}
          aria-description={descriptor.description}
          data-effort-row
          tabIndex={props.tabStop ? 0 : -1}
        />
      </span>
    </label>
  );
}

function OptionRow(props: {
  descriptor: ProviderOptionDescriptor;
  traits: TraitsSelection;
  /** The first row holds the section's one tab stop; the arrow keys reach the others. */
  tabStop: boolean;
}) {
  const { descriptor, ...row } = props;
  if (descriptor.type === "boolean") return <OptionSwitchRow descriptor={descriptor} {...row} />;
  return fitsInlineChoices(descriptor) ? (
    <OptionSegmentsRow descriptor={descriptor} {...row} />
  ) : (
    <OptionMenuRow descriptor={descriptor} {...row} />
  );
}

function OptionGroups(props: { traits: TraitsSelectionInput }) {
  const gt = useGT();
  const sectionId = useId();
  const traits = useTraitsSelection(props.traits);
  const { speedSelect, fastToggle, ultracodeToggle } = splitSpeed(
    traits.selectDescriptors,
    traits.booleanDescriptors,
  );
  const elsewhere = [
    speedSelect,
    fastToggle,
    ultracodeToggle,
    effortDescriptor(traits.selectDescriptors, traits.booleanDescriptors),
  ];
  const groups = groupProviderOptions(
    traits.descriptors.filter((descriptor) => !elsewhere.includes(descriptor)),
  );
  const first = groups[0]?.options[0];
  if (traits.modelIsUnavailable || !first) return null;
  const named = groups.filter(({ group }) => group !== null).length;
  return (
    <div
      role="group"
      aria-label={gt({ context: "heading for model options" })`Options`}
      className="grid min-h-10 shrink scroll-py-1.5 content-start gap-x-3 gap-y-1 overflow-y-auto overscroll-contain border-(--s2-b09-hair) border-t bg-(--s2-b09-page) px-1.5 py-1.5 [scrollbar-width:thin] @min-[30.5rem]/s2-b09:grid-cols-2"
      // Capture, so Up and Down on an option row move rows instead of opening its menu.
      onKeyDownCapture={moveBetweenRows}
    >
      {groups.map(({ group, options }, index) => {
        // Two named groups share the width; any other set of rows splits it itself.
        const wide = group === null || named === 1;
        const headingId = `${sectionId}-${index}`;
        return (
          <div
            key={group ?? ""}
            {...(group === null ? {} : { role: "group", "aria-labelledby": headingId })}
            className={cn("min-w-0", wide && "col-span-full")}
          >
            {group === null ? null : (
              <h3
                id={headingId}
                dir="auto"
                className="px-2 pt-1 pb-0.5 font-medium text-muted-foreground text-xs"
              >
                {group}
              </h3>
            )}
            <div
              className={cn(
                "gap-x-3 *:break-inside-avoid",
                // Columns, not a grid: Up and Down walk the rows in document order.
                wide && options.length > 1 && "@min-[30.5rem]/s2-b09:columns-2",
              )}
            >
              {options.map((descriptor) => (
                <OptionRow
                  key={descriptor.id}
                  descriptor={descriptor}
                  traits={traits}
                  tabStop={descriptor === first}
                />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Every option besides reasoning and the footer's own, one line each across the picker's width. */
export function ComposerOptionsSection(props: { traits: TraitsSelectionInput | null }) {
  return props.traits ? <OptionGroups traits={props.traits} /> : null;
}

function NoEffortRow() {
  return (
    <div className="cq-effort-none flex h-8 items-center px-2 text-muted-foreground text-sm">
      <T>No effort levels</T>
    </div>
  );
}

/** The active model's selectable reasoning levels. */
export function ComposerEffortColumn(props: { traits: TraitsSelectionInput | null }) {
  const gt = useGT();
  const messages = useMessages();
  const picker = use(DockedPickerContext);
  const visibility = props.traits
    ? getTraitsSectionVisibility({ ...props.traits, resolve: messages })
    : null;
  const effort =
    visibility && effortDescriptor(visibility.selectDescriptors, visibility.booleanDescriptors);
  const heading = effort?.label ?? gt({ context: "heading for reasoning effort levels" })`Effort`;
  return (
    <>
      <div className="cq-effort-label">
        {visibility?.modelIsUnavailable ? null : <strong>{picker.modelLabel}</strong>}
        {effort?.description ? (
          <SharedTooltipTrigger
            render={<span dir="auto" />}
            label={effort.description}
            className="max-w-64"
          >
            {heading}
          </SharedTooltipTrigger>
        ) : (
          <span dir="auto">{heading}</span>
        )}
      </div>
      <div onKeyDownCapture={moveBetweenRows}>
        {props.traits ? <EffortLevels traits={props.traits} /> : <NoEffortRow />}
      </div>
    </>
  );
}

/** The footer's quiet buttons: speed, Ultracode and permissions each name their state. */
const FOOTER_BUTTON =
  "flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2 text-muted-foreground text-xs outline-none hover:bg-foreground/[0.09] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-popup-open:bg-foreground/[0.09] data-popup-open:text-foreground aria-pressed:text-foreground forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-dashed forced-colors:focus-visible:-outline-offset-2 forced-colors:aria-pressed:outline-2 forced-colors:aria-pressed:outline-solid forced-colors:aria-pressed:-outline-offset-2";

function FooterMenuPopup({
  triggerRef,
  onClose,
  ...props
}: ComponentProps<typeof MenuPopup> & {
  triggerRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  return (
    <MenuPopup
      side="top"
      data-model-picker-option-menu
      {...composerFloatingLayerProps}
      {...props}
      onBlur={(event) => {
        // Base UI skips focus-out dismissal when focus returns to the pre-open trigger.
        if (
          event.relatedTarget instanceof Node &&
          !event.currentTarget.contains(event.relatedTarget) &&
          !triggerRef.current?.contains(event.relatedTarget)
        ) {
          onClose();
        }
      }}
      onKeyDown={(event) => {
        const modified = event.shiftKey || event.altKey || event.ctrlKey || event.metaKey;
        if (event.key !== "Tab" || modified) return;
        // Tab past the last footer item hits the popover's guard and focuses its trigger.
        event.preventDefault();
        onClose();
        triggerRef.current?.focus();
      }}
    />
  );
}

/** Speed changes per model and rarely, so the footer names it and opens the choices above. */
function SpeedControl(props: { traits: TraitsSelectionInput }) {
  const gt = useGT();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const traits = useTraitsSelection(props.traits);
  const { speedSelect, fastToggle } = splitSpeed(
    traits.selectDescriptors,
    traits.booleanDescriptors,
  );
  if (traits.modelIsUnavailable || (!speedSelect && !fastToggle)) return null;
  const choices: ReadonlyArray<{
    id: string;
    label: string;
    speed: "fast" | "ultrafast" | null;
    description?: string | undefined;
  }> = speedSelect
    ? selectableProviderOptionChoices(speedSelect).map((option) => ({
        id: option.id,
        label: option.label,
        speed: serviceTierSpeed(option),
        description: option.description,
      }))
    : [
        {
          id: "standard",
          label: gt({ context: "response speed" })`Standard`,
          speed: null,
        },
        { id: "fast", label: gt({ context: "response speed" })`Fast`, speed: "fast" },
      ];
  const value = speedSelect
    ? traits.selectValue(speedSelect)
    : fastToggle?.currentValue === true
      ? "fast"
      : "standard";
  const current = choices.find((choice) => choice.id === value) ?? choices[0];
  const name = speedSelect?.label ?? fastToggle?.label ?? "";
  const pick = (next: string) => {
    if (next === value) return;
    if (speedSelect) traits.changeSelect(speedSelect, next);
    else if (fastToggle) traits.changeBoolean(fastToggle.id, next === "fast");
  };
  return (
    <Menu open={menuOpen} onOpenChange={setMenuOpen}>
      <MenuTrigger
        render={
          <button
            ref={triggerRef}
            type="button"
            data-composer-speed-trigger
            aria-label={`${name}: ${current?.label ?? ""}`}
            className={FOOTER_BUTTON}
          />
        }
      >
        {current?.speed ? (
          <FastBolt ultra={current.speed === "ultrafast"} />
        ) : (
          <ZapIcon aria-hidden="true" className="size-3.5" />
        )}
        {current?.label}
        <ChevronUpIcon aria-hidden="true" className="size-3" />
      </MenuTrigger>
      <FooterMenuPopup
        triggerRef={triggerRef}
        onClose={() => setMenuOpen(false)}
        align="start"
        className="max-w-64"
      >
        <MenuRadioGroup aria-label={name} value={value} onValueChange={pick}>
          {choices.map((choice) => (
            <MenuRadioItem key={choice.id} value={choice.id} closeOnClick>
              <span className="flex items-center gap-3">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span dir="auto" className="truncate">
                    {choice.label}
                  </span>
                  {choice.description ? (
                    <span dir="auto" className="line-clamp-2 text-muted-foreground text-xs">
                      {choice.description}
                    </span>
                  ) : null}
                </span>
                <MenuRadioItemIndicator />
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </FooterMenuPopup>
    </Menu>
  );
}

function UltracodeControl(props: { traits: TraitsSelectionInput }) {
  const traits = useTraitsSelection(props.traits);
  const { ultracodeToggle } = splitSpeed(traits.selectDescriptors, traits.booleanDescriptors);
  if (traits.modelIsUnavailable || !ultracodeToggle) return null;
  const on = ultracodeToggle.currentValue === true;
  return (
    <button
      type="button"
      aria-pressed={on}
      className={FOOTER_BUTTON}
      onClick={() => traits.changeBoolean(ultracodeToggle.id, !on)}
    >
      <WorkflowIcon aria-hidden="true" className="size-3" />
      {ultracodeToggle.label}
    </button>
  );
}

/** Permissions change rarely, so the footer names the mode and nests the choice in a menu. */
function PermissionsMenu(props: {
  permission?: ComposerPermissionDetails | undefined;
  runtimeMode: RuntimeMode;
  options: ReadonlyArray<RuntimeModeOption>;
  onChange: (mode: RuntimeMode) => void;
}) {
  const gt = useGT();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const current = props.options.find((option) => option.mode === props.runtimeMode);
  if (!current) return null;
  const CurrentIcon = current.icon;
  return (
    <Menu
      open={menuOpen}
      onOpenChange={setMenuOpen}
      onOpenChangeComplete={(open) => {
        if (open) focusCheckedPermission(triggerRef.current);
      }}
    >
      <MenuTrigger
        render={
          <button
            ref={triggerRef}
            type="button"
            data-composer-permissions-trigger
            aria-label={gt`Permissions: ${{ mode: current.label }}`}
            className={FOOTER_BUTTON}
          />
        }
      >
        <CurrentIcon aria-hidden="true" className="size-3.5" />
        {current.label}
        <ChevronUpIcon aria-hidden="true" className="size-3" />
      </MenuTrigger>
      <FooterMenuPopup triggerRef={triggerRef} onClose={() => setMenuOpen(false)} align="end">
        <ComposerPermissionsSection
          permission={props.permission}
          runtimeMode={props.runtimeMode}
          runtimeModeOptions={props.options}
          onRuntimeModeChange={props.onChange}
        />
      </FooterMenuPopup>
    </Menu>
  );
}

/** The model picker's footer controls: speed, Ultracode and permissions, each one menu deep. */
export function ComposerPickerFooter(props: {
  traits: TraitsSelectionInput | null;
  permission?: ComposerPermissionDetails | undefined;
  runtimeMode: RuntimeMode;
  runtimeModeOptions: ReadonlyArray<RuntimeModeOption>;
  onRuntimeModeChange: (mode: RuntimeMode) => void;
}) {
  return (
    <div className="cq-model-footer flex flex-wrap items-center gap-2 border-t border-border/70 bg-muted/40 px-3 py-2">
      {props.traits ? <SpeedControl traits={props.traits} /> : null}
      {props.traits ? <UltracodeControl traits={props.traits} /> : null}
      <PermissionsMenu
        permission={props.permission}
        runtimeMode={props.runtimeMode}
        options={props.runtimeModeOptions}
        onChange={props.onRuntimeModeChange}
      />
    </div>
  );
}
