import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { type MessageResolver } from "~/i18n/messages";
import { useEnvironmentScope } from "../../state/session";
import { useEnvironmentsWithScope, readEnvironmentScope } from "../../state/session";
import {
  CheckIcon,
  ChevronDownIcon,
  CompassIcon,
  EllipsisIcon,
  FileCodeIcon,
  FileJsonIcon,
  FolderIcon,
  GaugeIcon,
  KeyboardIcon,
  type LucideIcon,
  MessagesSquareIcon,
  MinusIcon,
  PaletteIcon,
  PanelsTopLeftIcon,
  PlusIcon,
  RotateCcwIcon,
  SearchIcon,
  SquarePenIcon,
  SquareTerminalIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useLocation } from "@tanstack/react-router";
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useDeferredValue,
  useId,
  useReducer,
  useRef,
  useState,
} from "react";
import { T, useGT, useLocale, useMessages, plural, part } from "gt-react";
import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  type KeybindingCommand,
  type KeybindingWhenNode,
  type ServerUpsertKeybindingInput,
} from "@t3tools/contracts";
import {
  compileResolvedKeybindingRule,
  isMacPlatform,
  parseKeybindingWhenExpression,
} from "@t3tools/shared/keybindings";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";

import { isElectron } from "../../env";
import { useOpenInPreferredEditor } from "../../editorPreferences";
import { useClientSettings } from "../../hooks/useSettings";
import { formatShortcutLabel } from "../../keybindings";
import { isEditableFocused } from "../../lib/editableFocus";
import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { ProjectFavicon } from "../ProjectFavicon";
import { useSettingsScope } from "./SettingsScopeContext";
import { Button } from "../ui/button";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../ui/combobox";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Kbd } from "../ui/kbd";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Skeleton } from "../ui/skeleton";
import { Toggle } from "../ui/toggle";
import { toastManager } from "../ui/toast";
import {
  KeyCaps,
  OtherProjectsLine,
  ShortcutEditor,
  ShortcutHints,
  ShortcutSavedCard,
  ShortcutScopeChoice,
  ShortcutScopeLabel,
  type ShortcutDraft,
} from "./KeybindingsEditor";
import {
  canWriteScope,
  clashingRows,
  findShortcutRow,
  initialShortcutDraft,
  initialShortcutScope,
  isProjectRow,
  isSameShortcutTarget,
  planShortcutAdd,
  scopeShortcutRows,
  shortcutDraftModel,
  shortcutRemovePlan,
  shortcutResetPlan,
  shortcutSavePlan,
  shortcutTargetOf,
  shortcutUnassignPlan,
  writesProjectRule,
  type ShortcutChange,
  type ShortcutContext,
  type ShortcutScope,
  type ShortcutStep,
  type ShortcutTarget,
} from "./KeybindingsEditor.logic";
import {
  buildKeybindingRows,
  shortcutList,
  type ShortcutFilter,
  buildKeybindingCommandOptions,
  buildWhenVariableOptions,
  commandLabel,
  commandMatchesQuery,
  DEFAULT_WHEN_VARIABLE,
  isShortcutDraft,
  keybindingConflictLabels,
  keybindingFromKeyboardEvent,
  keybindingSourceLabel,
  keyDraftLabel,
  parseWhenExpressionDraft,
  groupKeybindingRows,
  isBareEscape,
  type KeybindingCommandOption,
  type KeybindingRow,
  type WhenVariableOption,
  unknownWhenVariables,
  whenAstToExpression,
  whenNodeRemoveLabel,
  whenSummary,
  whenVariableLabel,
} from "./KeybindingsSettings.logic";
import { SettingsPageContainer, SettingsSearchTarget, SettingsSection } from "./settingsLayout";
import { keybindingSearchAnchorId, useSearchableSetting } from "./settingsSearch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useAtomCommand } from "../../state/use-atom-command";
import { useShortcutScope } from "./useShortcutScope";
import { updateShortcutDock, type ShortcutDockEntry } from "./shortcutDockStore";

function ShortcutSearch({
  query,
  onChange,
  inputRef,
}: {
  query: string;
  onChange: (next: string) => void;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  const gt = useGT();
  return (
    <InputGroup>
      <InputGroupAddon>
        <SearchIcon aria-hidden className="size-3.5" />
      </InputGroupAddon>
      {/* Native search inputs clear on Escape even during IME composition. */}
      <InputGroupInput
        ref={inputRef}
        type="text"
        role="searchbox"
        enterKeyHint="search"
        value={query}
        onChange={(event) => onChange(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (!isBareEscape(event) || event.nativeEvent.isComposing || event.keyCode === 229)
            return;
          event.preventDefault();
          if (query.length > 0 || event.repeat) {
            event.stopPropagation();
            onChange("");
          } else event.currentTarget.blur();
        }}
        placeholder={gt`Search commands or keys`}
        aria-label={gt`Search shortcuts`}
      />
    </InputGroup>
  );
}

type BooleanOperator = "and" | "or";

function flattenWhenChildren(
  node: KeybindingWhenNode,
  operator: BooleanOperator,
): KeybindingWhenNode[] {
  if (node.type !== operator) return [node];
  return [
    ...flattenWhenChildren(node.left, operator),
    ...flattenWhenChildren(node.right, operator),
  ];
}

function buildWhenExpressionGroup(
  children: readonly KeybindingWhenNode[],
  operator: BooleanOperator,
): KeybindingWhenNode | undefined {
  const first = children[0];
  if (!first) return undefined;
  return children.slice(1).reduce<KeybindingWhenNode>(
    (left, right) => ({
      type: operator,
      left,
      right,
    }),
    first,
  );
}

function conditionParts(node: KeybindingWhenNode): { identifier: string; negated: boolean } | null {
  if (node.type === "identifier") return { identifier: node.name, negated: false };
  if (node.type === "not" && node.node.type === "identifier") {
    return { identifier: node.node.name, negated: true };
  }
  return null;
}

function setConditionIdentifier(node: KeybindingWhenNode, identifier: string): KeybindingWhenNode {
  const parts = conditionParts(node);
  if (!parts) return node;
  const next: KeybindingWhenNode = { type: "identifier", name: identifier };
  return parts.negated ? { type: "not", node: next } : next;
}

function setConditionNegated(node: KeybindingWhenNode, negated: boolean): KeybindingWhenNode {
  const parts = conditionParts(node);
  if (!parts) return negated ? { type: "not", node } : node;
  const identifier: KeybindingWhenNode = { type: "identifier", name: parts.identifier };
  return negated ? { type: "not", node: identifier } : identifier;
}

function defaultWhenCondition(): KeybindingWhenNode {
  return { type: "identifier", name: DEFAULT_WHEN_VARIABLE };
}

function defaultWhenGroup(operator: BooleanOperator = "and"): KeybindingWhenNode {
  return {
    type: operator,
    left: defaultWhenCondition(),
    right: { type: "not", node: defaultWhenCondition() },
  };
}

function conflictMessage(
  labels: ReadonlyArray<string>,
  locale: string,
  gt: ReturnType<typeof useGT>,
): string {
  return gt`Already used by ${{ commands: new Intl.ListFormat(locale, { type: "conjunction" }).format(labels) }}.`;
}

function WhenVariableSelect({
  value,
  variables,
  onChange,
}: {
  value: string;
  variables: ReadonlyArray<WhenVariableOption>;
  onChange: (value: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const options = variables.includes(value) ? variables : [value, ...variables];

  return (
    <Select value={value} onValueChange={(nextValue) => nextValue && onChange(nextValue)}>
      <SelectTrigger size="compact" className="min-w-0 flex-1" aria-label={gt`Condition`}>
        <SelectValue>
          <span className="mh-set-tools-condition">
            {whenVariableLabel(value, m)}
            <code>{value}</code>
          </span>
        </SelectValue>
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false} matchTriggerWidth={false} className="max-h-72">
        {options.map((option) => (
          <SelectItem key={option} value={option} className="w-full">
            <span className="mh-set-tools-condition">
              {whenVariableLabel(option, m)}
              <code>{option}</code>
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function WhenExpressionRemoveButton({
  label,
  className,
  onRemove,
}: {
  label: string;
  className?: string | undefined;
  onRemove: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        delay={200}
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className={cn("size-7", className)}
            aria-label={label}
            onClick={onRemove}
          />
        }
      >
        <MinusIcon aria-hidden className="size-3.5" />
      </TooltipTrigger>
      <TooltipPopup side="top">{label}</TooltipPopup>
    </Tooltip>
  );
}

function WhenExpressionNodeEditor({
  node,
  variables,
  depth = 0,
  onChange,
  onRemove,
}: {
  node: KeybindingWhenNode;
  variables: ReadonlyArray<WhenVariableOption>;
  depth?: number;
  onChange: (node: KeybindingWhenNode) => void;
  onRemove?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const condition = conditionParts(node);

  if (condition) {
    return (
      <div className="flex items-center gap-2">
        <Toggle
          pressed={condition.negated}
          onPressedChange={(pressed) => onChange(setConditionNegated(node, pressed))}
          aria-label={gt`Negate ${{ condition: condition.identifier }}`}
          variant="outline"
          size="compact"
          className="min-w-10"
        >
          {gt({ context: "logical negation toggle" })`Not`}
        </Toggle>
        <WhenVariableSelect
          value={condition.identifier}
          variables={variables}
          onChange={(value) => onChange(setConditionIdentifier(node, value))}
        />
        {onRemove ? (
          <WhenExpressionRemoveButton
            label={whenNodeRemoveLabel(node, depth, m)}
            onRemove={onRemove}
          />
        ) : null}
      </div>
    );
  }

  if (node.type === "not") {
    return (
      <div className="grid gap-2">
        <div className="flex items-center gap-2">
          <Toggle
            pressed
            onPressedChange={(pressed) => onChange(pressed ? node : node.node)}
            aria-label={gt`Negate group`}
            variant="outline"
            size="compact"
            className="min-w-10"
          >
            {gt({ context: "logical negation toggle" })`Not`}
          </Toggle>
          {onRemove ? (
            <WhenExpressionRemoveButton
              label={whenNodeRemoveLabel(node, depth, m)}
              className="ms-auto"
              onRemove={onRemove}
            />
          ) : null}
        </div>
        <div className="mh-set-tools-nest">
          <WhenExpressionNodeEditor
            node={node.node}
            variables={variables}
            depth={depth + 1}
            onChange={(next) => onChange({ type: "not", node: next })}
          />
        </div>
      </div>
    );
  }

  const operator: BooleanOperator = node.type === "or" ? "or" : "and";
  const children = flattenWhenChildren(node, operator);
  const childKeyCounts = new Map<string, number>();
  const childEntries = children.map((child) => {
    const baseKey = `${child.type}-${whenAstToExpression(child)}`;
    const count = childKeyCounts.get(baseKey) ?? 0;
    childKeyCounts.set(baseKey, count + 1);
    return { child, key: count === 0 ? baseKey : `${baseKey}-${count}` };
  });

  const updateChild = (target: KeybindingWhenNode, next: KeybindingWhenNode) => {
    let didUpdate = false;
    const nextChildren = children.map((child) => {
      if (!didUpdate && child === target) {
        didUpdate = true;
        return next;
      }
      return child;
    });
    const nextNode = buildWhenExpressionGroup(nextChildren, operator);
    if (nextNode) onChange(nextNode);
  };

  const removeChild = (target: KeybindingWhenNode) => {
    let didRemove = false;
    const nextChildren = children.filter((child) => {
      if (!didRemove && child === target) {
        didRemove = true;
        return false;
      }
      return true;
    });
    const nextNode = buildWhenExpressionGroup(nextChildren, operator);
    if (nextNode) {
      onChange(nextNode);
    } else {
      onChange(defaultWhenCondition());
    }
  };

  const setOperator = (nextOperator: BooleanOperator) => {
    if (nextOperator === operator) return;
    const nextNode = buildWhenExpressionGroup(children, nextOperator);
    if (nextNode) onChange(nextNode);
  };

  const addCondition = () => {
    const nextNode = buildWhenExpressionGroup([...children, defaultWhenCondition()], operator);
    if (nextNode) onChange(nextNode);
  };

  const addGroup = () => {
    const nestedOperator: BooleanOperator = operator === "and" ? "or" : "and";
    const group: KeybindingWhenNode = {
      type: nestedOperator,
      left: defaultWhenCondition(),
      right: { type: "not", node: defaultWhenCondition() },
    };
    const nextNode = buildWhenExpressionGroup([...children, group], operator);
    if (nextNode) onChange(nextNode);
  };

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={operator} onValueChange={(value) => setOperator(value as BooleanOperator)}>
          <SelectTrigger size="compact" className="w-32" aria-label={gt`How conditions combine`}>
            <SelectValue>{operator === "and" ? gt`All of these` : gt`Any of these`}</SelectValue>
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false} matchTriggerWidth={false}>
            <SelectItem value="and">
              <T>All of these</T>
            </SelectItem>
            <SelectItem value="or">
              <T>Any of these</T>
            </SelectItem>
          </SelectContent>
        </Select>
        {onRemove ? (
          <WhenExpressionRemoveButton
            label={whenNodeRemoveLabel(node, depth, m)}
            className="ms-auto"
            onRemove={onRemove}
          />
        ) : null}
      </div>
      <div className="mh-set-tools-nest">
        {childEntries.map(({ child, key }) => (
          <WhenExpressionNodeEditor
            key={key}
            node={child}
            variables={variables}
            depth={depth + 1}
            onChange={(next) => updateChild(child, next)}
            onRemove={() => removeChild(child)}
          />
        ))}
        <WhenAddButtons onAddCondition={addCondition} onAddGroup={addGroup} />
      </div>
    </div>
  );
}

function WhenAddButtons({
  onAddCondition,
  onAddGroup,
}: {
  onAddCondition: () => void;
  onAddGroup: () => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      <Button type="button" variant="ghost-muted" size="compact" onClick={onAddCondition}>
        <PlusIcon />
        <T>Add condition</T>
      </Button>
      <Button type="button" variant="ghost-muted" size="compact" onClick={onAddGroup}>
        <PlusIcon />
        <T>Add group</T>
      </Button>
    </div>
  );
}

function WhenExpressionBuilder({
  value,
  variables,
  onChange,
  onValidityChange,
}: {
  value: KeybindingWhenNode | undefined;
  variables: ReadonlyArray<WhenVariableOption>;
  onChange: (value: KeybindingWhenNode | undefined) => void;
  onValidityChange?: (valid: boolean) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const expression = whenAstToExpression(value);
  const [expressionDraft, setExpressionDraft] = useState(expression);
  const parseResult = parseWhenExpressionDraft(expressionDraft, m);
  const parseError = parseResult.ok ? null : parseResult.message;
  const unknownIdentifiers = parseResult.ok ? unknownWhenVariables(parseResult.value) : [];

  const updateExpressionDraft = (nextExpression: string) => {
    setExpressionDraft(nextExpression);
    const nextResult = parseWhenExpressionDraft(nextExpression, m);
    onValidityChange?.(nextResult.ok);
    if (nextResult.ok) {
      onChange(nextResult.value);
    }
  };

  const updateExpressionValue = (nextValue: KeybindingWhenNode | undefined) => {
    setExpressionDraft(whenAstToExpression(nextValue));
    onValidityChange?.(true);
    onChange(nextValue);
  };

  const addRootCondition = () => {
    if (!value) {
      updateExpressionValue(defaultWhenCondition());
      return;
    }
    updateExpressionValue({ type: "and", left: value, right: defaultWhenCondition() });
  };

  const addRootGroup = () => {
    const group = defaultWhenGroup("or");
    if (!value) {
      updateExpressionValue(group);
      return;
    }
    updateExpressionValue({ type: "and", left: value, right: group });
  };

  return (
    <div className="mh-set-tools-when-editor">
      <div>
        <h3>
          <T>When it applies</T>
        </h3>
        <p className="mh-set-tools-help">
          <T>Always, unless you add conditions.</T>
        </p>
      </div>

      <div inert={parseError !== null} className="mh-set-tools-when-nodes">
        {value ? (
          <WhenExpressionNodeEditor
            node={value}
            variables={variables}
            onChange={updateExpressionValue}
            onRemove={() => updateExpressionValue(undefined)}
          />
        ) : null}
        {value?.type === "and" ? null : (
          <WhenAddButtons onAddCondition={addRootCondition} onAddGroup={addRootGroup} />
        )}
      </div>

      <div className="mh-set-tools-field">
        <label className="mh-set-tools-label" htmlFor={`${id}-expression`}>
          <T>As an expression</T>
        </label>
        <Input
          id={`${id}-expression`}
          value={expressionDraft}
          onChange={(event) => updateExpressionDraft(event.currentTarget.value)}
          placeholder={gt`Always`}
          aria-invalid={parseError !== null || undefined}
          aria-describedby={
            parseError !== null || unknownIdentifiers.length > 0 ? `${id}-note` : undefined
          }
          size="compact"
          font="mono"
        />
        {parseError !== null ? (
          <p id={`${id}-note`} className="mh-set-tools-error">
            {parseError}
          </p>
        ) : unknownIdentifiers.length > 0 ? (
          <p id={`${id}-note`} className="mh-set-tools-warn">
            {gt`codeQomposer does not know ${{ conditions: unknownIdentifiers.join(", ") }}. You can save it, but the shortcut may never run.`}
          </p>
        ) : null}
      </div>
    </div>
  );
}

type KeybindingRowDraftState = {
  keyDraft: string;
  whenDraft: KeybindingWhenNode | undefined;
  isRecording: boolean;
  isWhenDraftValid: boolean;
};

function keybindingRowDraftReducer(
  state: KeybindingRowDraftState,
  patch: Partial<KeybindingRowDraftState>,
): KeybindingRowDraftState {
  return { ...state, ...patch };
}

function WhenClauseControl({
  editLabel,
  variant = "quiet",
  value,
  variables,
  onChange,
  onValidityChange,
}: {
  editLabel: string;
  /** `field` is a form control; `quiet` reads as words until it is pointed at. */
  variant?: "quiet" | "field";
  value: KeybindingWhenNode | undefined;
  variables: ReadonlyArray<WhenVariableOption>;
  onChange: (value: KeybindingWhenNode | undefined) => void;
  onValidityChange: (valid: boolean) => void;
}) {
  const [openCount, setOpenCount] = useState(0);
  const handleOpenChange = (open: boolean) => {
    if (open) setOpenCount((count) => count + 1);
    else onValidityChange(true);
  };

  return (
    <Popover onOpenChange={handleOpenChange}>
      <PopoverTrigger
        aria-label={editLabel}
        render={<button type="button" className="mh-set-tools-when" data-variant={variant} />}
      >
        <WhenWords value={value} />
        <ChevronDownIcon aria-hidden />
      </PopoverTrigger>
      <PopoverContent align={variant === "field" ? "start" : "end"} sideOffset={6}>
        <WhenExpressionBuilder
          key={openCount}
          value={value}
          variables={variables}
          onChange={onChange}
          onValidityChange={onValidityChange}
        />
      </PopoverContent>
    </Popover>
  );
}

function WhenWords({ value }: { value: KeybindingWhenNode | undefined }) {
  const m = useMessages();
  const summary = whenSummary(value, m);
  return summary === null ? (
    <code>{whenAstToExpression(value)}</code>
  ) : (
    <span className="mh-set-tools-words">{summary}</span>
  );
}

interface ShortcutRowActions {
  readonly resetLabel?: string | undefined;
  readonly reset?: (() => void) | undefined;
  readonly unassign?: (() => void) | undefined;
  readonly remove?: (() => void) | undefined;
}

function ShortcutRowMenu({
  command,
  actions,
}: {
  command: KeybindingCommand;
  actions: ShortcutRowActions;
}) {
  const gt = useGT();
  const m = useMessages();
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-sm"
            aria-label={gt`Actions for ${{ command: commandLabel(command, m) }}`}
          />
        }
      >
        <EllipsisIcon className="size-3.5" />
      </MenuTrigger>
      <MenuPopup align="end">
        {actions.reset ? <MenuItem onClick={actions.reset}>{actions.resetLabel}</MenuItem> : null}
        {actions.unassign ? (
          <MenuItem variant="destructive" onClick={actions.unassign}>
            {gt({ context: "verb, removes the key from a keyboard shortcut" })`Unassign`}
          </MenuItem>
        ) : null}
        {actions.remove ? (
          <MenuItem variant="destructive" onClick={actions.remove}>
            {gt({ context: "verb, removes a keybinding" })`Remove`}
          </MenuItem>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

function ShortcutSource({ row }: { row: KeybindingRow }) {
  const label = keybindingSourceLabel(row, useMessages());
  return label === null ? null : <span className="mh-set-quiet">{label}</span>;
}

function ShortcutNote({
  id,
  invalid,
  conflict,
}: {
  id: string;
  invalid: boolean;
  conflict: string | null;
}): ReactNode {
  if (invalid) {
    return (
      <p id={id} className="mh-set-tools-error">
        <T>Press the keys you want, such as Ctrl and K together.</T>
      </p>
    );
  }
  if (conflict === null) return null;
  return (
    <p id={id} className="mh-set-tools-warn">
      <TriangleAlertIcon aria-hidden />
      {conflict}
    </p>
  );
}

function useNewKeybindingDraft({
  allRows,
  onSave,
}: {
  allRows: ReadonlyArray<KeybindingRow>;
  onSave: (input: ServerUpsertKeybindingInput) => void;
}) {
  const m = useMessages();
  const [commandDraft, setCommandDraft] = useState<KeybindingCommand | "">("");
  const [draft, setDraft] = useReducer(keybindingRowDraftReducer, {
    keyDraft: "",
    whenDraft: undefined,
    isRecording: false,
    isWhenDraftValid: true,
  });
  const { keyDraft, whenDraft, isRecording, isWhenDraftValid } = draft;
  const whenDraftExpression = whenAstToExpression(whenDraft);
  const conflictLabels = keybindingConflictLabels(
    allRows,
    {
      rowId: "new",
      key: keyDraft,
      when: whenDraftExpression,
    },
    navigator.platform,
    m,
  );
  const isKeyValid = isShortcutDraft(keyDraft);
  const canSave = Boolean(commandDraft) && isKeyValid && isWhenDraftValid;

  const save = () => {
    if (!commandDraft) return;
    onSave({
      command: commandDraft,
      key: keyDraft,
      ...(whenDraftExpression.trim().length > 0 ? { when: whenDraftExpression } : {}),
    });
  };

  const captureKeybinding = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Tab" && !event.metaKey && !event.altKey && !event.ctrlKey) return;
    event.preventDefault();
    // An unhandled Escape closes the settings page.
    if (event.key === "Escape") event.stopPropagation();
    if (isBareEscape(event)) {
      setDraft({ keyDraft: "", isRecording: false });
      event.currentTarget.blur();
      return;
    }
    const next = keybindingFromKeyboardEvent(event.nativeEvent, navigator.platform, {
      layoutCharacter: true,
    });
    if (!next) return;
    setDraft({ keyDraft: next, isRecording: false });
  };

  return {
    commandDraft,
    setCommandDraft,
    keyDraft,
    whenDraft,
    whenDraftExpression,
    isRecording,
    isKeyValid,
    conflictLabels,
    canSave,
    setDraft,
    save,
    captureKeybinding,
  };
}

type NewKeybindingDraft = ReturnType<typeof useNewKeybindingDraft>;

function NewShortcutCommand({
  id,
  draft,
  commandOptions,
  allRows,
}: {
  id: string;
  draft: NewKeybindingDraft;
  commandOptions: ReadonlyArray<KeybindingCommandOption>;
  allRows: ReadonlyArray<KeybindingRow>;
}) {
  const gt = useGT();
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const items = commandOptions.filter((command) => commandMatchesQuery(command, query, m));
  const shortcutsByCommand = new Map<
    KeybindingCommand,
    Array<{ id: string; label: string; when: string }>
  >();
  for (const row of allRows) {
    for (const label of row.previewLabels) {
      const shortcuts = shortcutsByCommand.get(row.command) ?? [];
      shortcuts.push({
        id: `${row.id}:${label}`,
        label,
        when: row.when ? (whenSummary(row.binding.whenAst, m) ?? row.when) : "",
      });
      shortcutsByCommand.set(row.command, shortcuts);
    }
  }
  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setQuery("");
  };
  return (
    <Combobox
      items={items}
      filteredItems={items}
      filter={null}
      autoHighlight
      open={open}
      onOpenChange={handleOpenChange}
      value={draft.commandDraft || null}
      onValueChange={(command) => {
        if (command) draft.setCommandDraft(command as KeybindingCommand);
        handleOpenChange(false);
      }}
    >
      <ComboboxTrigger
        id={id}
        autoFocus
        render={<Button variant="outline" size="sm" />}
        className="w-full justify-between"
      >
        <span className="min-w-0 flex-1 truncate text-left">
          {draft.commandDraft ? commandLabel(draft.commandDraft, m) : gt`Choose a command`}
        </span>
        <ChevronDownIcon aria-hidden className="size-3.5 shrink-0" />
      </ComboboxTrigger>
      <ComboboxPopup align="start" side="bottom" className="w-96">
        <ComboboxSearchInput
          aria-label={gt`Search commands`}
          placeholder={gt`Search commands`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <ComboboxEmpty>
          <T>No commands found.</T>
        </ComboboxEmpty>
        <ComboboxList className="max-h-72">
          {items.map((command, index) => (
            <ComboboxItem key={command} index={index} value={command}>
              <div className="flex min-w-0 flex-1 items-center justify-between gap-3">
                <span className="min-w-0 truncate">{commandLabel(command, m)}</span>
                {shortcutsByCommand.has(command) ? (
                  <span className="flex shrink-0 flex-col items-end gap-1">
                    {shortcutsByCommand.get(command)?.map((shortcut) => (
                      <Kbd key={shortcut.id} title={shortcut.when || undefined}>
                        {shortcut.label}
                      </Kbd>
                    ))}
                  </span>
                ) : null}
              </div>
            </ComboboxItem>
          ))}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}

/** A shortcut that does not exist yet: which command, which keys, and when. */
function NewShortcut({
  commandOptions,
  allRows,
  variables,
  isSaving,
  onSave,
  onCancel,
}: {
  commandOptions: ReadonlyArray<KeybindingCommandOption>;
  allRows: ReadonlyArray<KeybindingRow>;
  variables: ReadonlyArray<WhenVariableOption>;
  isSaving: boolean;
  onSave: (input: ServerUpsertKeybindingInput) => void;
  onCancel: () => void;
}) {
  const draft = useNewKeybindingDraft({ allRows, onSave });
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const id = useId();
  const invalidKey = draft.keyDraft.trim().length > 0 && !draft.isRecording && !draft.isKeyValid;
  const conflict =
    draft.conflictLabels.length > 0 ? conflictMessage(draft.conflictLabels, locale, gt) : null;

  return (
    <SettingsSection title={gt`New shortcut`}>
      <div className="mh-set-tools-new">
        <div className="mh-set-tools-field">
          <label className="mh-set-tools-label" htmlFor={`${id}-command`}>
            <T>Command</T>
          </label>
          <NewShortcutCommand
            id={`${id}-command`}
            draft={draft}
            commandOptions={commandOptions}
            allRows={allRows}
          />
        </div>
        <div className="mh-set-tools-field">
          <label className="mh-set-tools-label" htmlFor={`${id}-keys`}>
            <T>Keys</T>
          </label>
          <Input
            id={`${id}-keys`}
            data-keybinding-capture=""
            aria-invalid={invalidKey || undefined}
            aria-describedby={invalidKey || conflict !== null ? `${id}-note` : undefined}
            value={draft.isRecording ? "" : keyDraftLabel(draft.keyDraft)}
            placeholder={draft.isRecording ? gt`Press shortcut` : gt`Unassigned`}
            size="sm"
            onFocus={() => draft.setDraft({ isRecording: true })}
            onBlur={() => draft.setDraft({ isRecording: false })}
            onChange={(event) => draft.setDraft({ keyDraft: event.currentTarget.value })}
            onKeyDown={draft.captureKeybinding}
          />
        </div>
        <details data-shortcut-advanced="">
          <summary>
            <strong>
              <T>Advanced</T>
            </strong>{" "}
            <span>
              {gt`All projects`} · {whenSummary(draft.whenDraft, m) ?? draft.whenDraftExpression}
            </span>
          </summary>
          <div className="mh-set-tools-field">
            <span className="mh-set-tools-label">
              <T>When it applies</T>
            </span>
            <WhenClauseControl
              variant="field"
              editLabel={gt`Edit when the new shortcut applies: ${{ condition: whenSummary(draft.whenDraft, m) ?? whenAstToExpression(draft.whenDraft) }}`}
              value={draft.whenDraft}
              variables={variables}
              onChange={(whenDraft) => draft.setDraft({ whenDraft })}
              onValidityChange={(isWhenDraftValid) => draft.setDraft({ isWhenDraftValid })}
            />
          </div>
        </details>
        <div className="mh-set-tools-new-foot">
          <ShortcutNote id={`${id}-note`} invalid={invalidKey} conflict={conflict} />
          <div>
            <Button size="sm" variant="ghost-muted" disabled={isSaving} onClick={onCancel}>
              <T>Cancel</T>
            </Button>
            <Button
              size="sm"
              disabled={isSaving || !draft.canSave || conflict !== null}
              onClick={draft.save}
            >
              {isSaving ? gt`Saving` : gt({ context: "verb" })`Save`}
            </Button>
          </div>
        </div>
      </div>
    </SettingsSection>
  );
}

function keybindingAnchorIds(rows: ReturnType<typeof buildKeybindingRows>) {
  const ids = new Map<string, string>();
  const seen = new Set<KeybindingCommand>();
  for (const row of rows) {
    if (seen.has(row.command)) continue;
    seen.add(row.command);
    ids.set(row.id, keybindingSearchAnchorId(row.command));
  }
  return ids;
}

const GROUP_ICONS: Readonly<Record<string, LucideIcon>> = {
  navigation: CompassIcon,
  threads: MessagesSquareIcon,
  composer: SquarePenIcon,
  terminal: SquareTerminalIcon,
  preview: PanelsTopLeftIcon,
  appearance: PaletteIcon,
  usage: GaugeIcon,
  scripts: FileCodeIcon,
};

type SaveProject = ReturnType<typeof useShortcutScope>["saveProject"];

/** A change made here, kept so it can be taken back. */
export interface ShortcutRecord {
  readonly command: KeybindingCommand;
  readonly change: ShortcutChange;
  readonly scope: ShortcutScope;
  /** The project a project-only change went to. */
  readonly project: string | null;
  /** Writes to that project, whichever project the page shows later. */
  readonly saveProject: SaveProject;
}

function shortcutRecord(
  context: ShortcutContext,
  saveProject: SaveProject,
  command: KeybindingCommand,
  change: ShortcutChange,
): ShortcutRecord {
  return {
    command,
    change,
    scope: change.steps.every((step) => step.kind === "project") ? "project" : "all",
    project: context.projectLabel,
    saveProject,
  };
}

function parseWhen(expression: string): KeybindingWhenNode | undefined {
  return expression.trim().length > 0
    ? (parseKeybindingWhenExpression(expression) ?? undefined)
    : undefined;
}

function startingDraft(
  context: ShortcutContext,
  row: KeybindingRow | null,
  command: KeybindingCommand,
): ShortcutDraft {
  const initial = initialShortcutDraft(row);
  return {
    key: initial.key,
    when: parseWhen(initial.when),
    isWhenValid: true,
    scope: initialShortcutScope(context, command),
    project: context.projectKey,
  };
}

/** The keys a saved or restored shortcut leaves in the editor; an unassigned one has none. */
function draftKeysOf(target: ShortcutTarget | null, when: KeybindingWhenNode | undefined) {
  return target === null || target.when === "false"
    ? { key: "", when }
    : { key: target.key, when: parseWhen(target.when) };
}

/** A row for keys the list does not show yet, such as a change the server has not sent back. */
function rowForTarget(target: ShortcutTarget, resolve: MessageResolver): KeybindingRow | null {
  const rule = compileResolvedKeybindingRule({
    command: target.command,
    key: target.key,
    ...(target.when.length > 0 ? { when: target.when } : {}),
  });
  return rule === null
    ? null
    : (buildKeybindingRows([rule], navigator.platform, undefined, resolve)[0] ?? null);
}

function sharedKeys(context: ShortcutContext, command: KeybindingCommand) {
  return (
    context.globalRows.find((row) => row.command === command && !row.isUnassigned)?.binding
      .shortcut ?? null
  );
}

function isUndoKey(event: KeyboardEvent): boolean {
  const mac = isMacPlatform(navigator.platform);
  return (
    event.key.toLowerCase() === "z" &&
    !event.altKey &&
    !event.shiftKey &&
    (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
  );
}

/** Writes a change's steps in order, and stops at the first that fails, which says why itself. */
function useShortcutWrites() {
  const gt = useGT();
  const m = useMessages();
  const { environment, connectedEnvironments } = useSettingsScope();
  const writableIds = useEnvironmentsWithScope(connectedEnvironments, AuthSettingsWriteScope);
  const upsertKeybinding = useAtomCommand(serverEnvironment.upsertKeybinding, {
    reportFailure: false,
  });
  const removeKeybinding = useAtomCommand(serverEnvironment.removeKeybinding, {
    reportFailure: false,
  });
  const [busy, setBusy] = useState(false);

  const notSaved = () => {
    toastManager.add({
      type: "error",
      title: gt`The shortcut was not saved`,
      description: gt`Check the connection and save it again.`,
    });
    return false;
  };

  const writeEverywhere = async (step: Exclude<ShortcutStep, { kind: "project" }>) => {
    if (
      !environment ||
      !connectedEnvironments.every((target) =>
        readEnvironmentScope(target.environmentId, AuthSettingsWriteScope),
      )
    ) {
      return false;
    }
    const results = await Promise.all(
      connectedEnvironments.map((target) =>
        step.kind === "upsert"
          ? upsertKeybinding({ environmentId: target.environmentId, input: step.input })
          : removeKeybinding({ environmentId: target.environmentId, input: step.input }),
      ),
    );
    const failed = results.find((result) => result._tag === "Failure");
    if (!failed) return true;
    if (!isAtomCommandInterrupted(failed)) {
      const error = squashAtomCommandFailure(failed);
      const removing = step.kind === "remove";
      toastManager.add({
        type: "error",
        title: removing ? gt`The shortcut was not removed` : gt`The shortcut was not saved`,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, m) ?? error.message)
            : removing
              ? gt`Check the connection and remove it again.`
              : gt`Check the connection and save it again.`,
      });
    }
    return false;
  };

  /** `undo` gives each checkout of the project back the keys it had before. */
  const run = async (
    steps: ReadonlyArray<ShortcutStep>,
    saveProject: SaveProject,
    undo = false,
  ): Promise<boolean> => {
    setBusy(true);
    let done = true;
    for (const step of steps) {
      done =
        step.kind === "project"
          ? await saveProject(step.command, step.rule, undo).catch(notSaved)
          : await writeEverywhere(step);
      if (!done) break;
    }
    setBusy(false);
    return done;
  };

  return {
    canWriteAll:
      connectedEnvironments.length > 0 &&
      connectedEnvironments.every((target) => writableIds.has(target.environmentId)),
    busy,
    run,
  };
}

function useShortcutModel() {
  const m = useMessages();
  const shortcuts = useShortcutScope();
  const writes = useShortcutWrites();
  const { groups } = useSettingsScope();
  const sendShortcut = useClientSettings((settings) => settings.sendShortcut);
  const globalRows = buildKeybindingRows(
    shortcuts.globalBindings,
    navigator.platform,
    sendShortcut,
    m,
  );
  const projectRows =
    shortcuts.projectBindings === shortcuts.globalBindings
      ? globalRows
      : buildKeybindingRows(shortcuts.projectBindings, navigator.platform, sendShortcut, m);
  const context: ShortcutContext = {
    projectKey: shortcuts.projectKey,
    projectLabel: shortcuts.projectLabel,
    projectSelected: shortcuts.projectSelected,
    projectRules: shortcuts.projectRules,
    canWriteAll: writes.canWriteAll,
    canWriteProject: shortcuts.canWriteProject,
    globalRows,
    projectRows,
  };
  const projectGroup = groups.find((group) => group.projectKey === shortcuts.projectKey);
  return {
    context,
    writes,
    saveProject: shortcuts.saveProject,
    bindings: shortcuts.globalBindings,
    viewRows: shortcuts.projectSelected ? projectRows : globalRows,
    projectIcon: projectGroup ? (
      <ProjectFavicon project={projectGroup} className="size-4 shrink-0" />
    ) : (
      <FolderIcon aria-hidden />
    ),
    otherProjectIcons: groups
      .filter((group) => group !== projectGroup && !group.archived)
      .slice(0, 3)
      .map((group) => ({
        key: group.projectKey,
        icon: <ProjectFavicon project={group} className="size-5" />,
      })),
  };
}

function ShortcutRow({
  row,
  anchorId,
  editOnArrival,
  clash,
  scopeLabel,
  editable,
  actions,
  focusRef,
  onEdit,
}: {
  row: KeybindingRow;
  anchorId: string | undefined;
  editOnArrival: boolean;
  clash: boolean;
  scopeLabel: ReactNode;
  editable: boolean;
  actions: ShortcutRowActions;
  focusRef: ((element: HTMLButtonElement | null) => void) | undefined;
  onEdit: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const command = commandLabel(row.command, m);
  const condition =
    row.isUnassigned || row.when.length === 0
      ? null
      : (whenSummary(row.binding.whenAst, m) ?? row.when);
  const keys = row.isUnassigned ? (
    <span data-unassigned="">
      {gt({ context: "keyboard shortcut with no key assigned" })`Unassigned`}
    </span>
  ) : (
    <KeyCaps keys={row.binding.shortcut} />
  );
  const hasActions =
    actions.reset !== undefined || actions.unassign !== undefined || actions.remove !== undefined;

  return (
    <SettingsSearchTarget
      id={anchorId}
      data-shortcut-row="idle"
      onFocus={(event) => {
        if (
          editOnArrival &&
          editable &&
          (event.target === event.currentTarget || event.target.hasAttribute("data-row-edit"))
        )
          onEdit();
      }}
      data-clash={clash ? "" : undefined}
    >
      <div data-row-name="">
        <h3 data-row-title="">
          <SharedTooltipTrigger render={<span />} label={<code>{row.command}</code>}>
            {command}
          </SharedTooltipTrigger>
          {clash ? <TriangleAlertIcon aria-hidden /> : null}
          <ShortcutSource row={row} />
        </h3>
        {condition === null ? null : <span data-row-when="">{condition}</span>}
        {row.conflicts.length > 0 ? (
          <span data-row-conflict="">
            {gt`Conflicts with ${{ commands: row.conflicts.join(", ") }}`}
          </span>
        ) : null}
      </div>
      {scopeLabel}
      <div data-row-keys="">
        {hasActions ? (
          <div data-row-menu="">
            <ShortcutRowMenu command={row.command} actions={actions} />
          </div>
        ) : null}
        {editable ? (
          <button
            ref={focusRef}
            type="button"
            data-row-edit=""
            data-settings-search-control=""
            aria-label={gt`Edit shortcut for ${{ command }}: ${{
              shortcut: row.isUnassigned
                ? gt({ context: "keyboard shortcut with no key assigned" })`Unassigned`
                : formatShortcutLabel(row.binding.shortcut),
            }}`}
            onClick={onEdit}
          >
            {keys}
          </button>
        ) : (
          keys
        )}
      </div>
    </SettingsSearchTarget>
  );
}

function ShortcutListSkeleton() {
  return (
    <div aria-hidden className="grid gap-3">
      <Skeleton shape="pill" className="h-3 w-24" />
      <Skeleton shape="card" className="h-96" />
      <Skeleton shape="pill" className="h-3 w-24" />
      <Skeleton shape="card" className="h-72" />
    </div>
  );
}

function ShortcutDraftEditor({
  variant,
  row,
  command,
  draft,
  model,
  context,
  busy,
  projectIcon,
  variables,
  otherProjects,
  status,
  cancelLabel,
  onPatch,
  onSave,
  onCancel,
  onReset,
  onOpenDock,
}: {
  variant: "inline" | "dock";
  row: KeybindingRow | null;
  command: KeybindingCommand;
  draft: ShortcutDraft;
  model: ReturnType<typeof shortcutDraftModel>;
  context: ShortcutContext;
  busy: boolean;
  projectIcon: ReactNode;
  variables: ReadonlyArray<WhenVariableOption>;
  otherProjects?: ReactNode;
  status?: ReactNode;
  cancelLabel?: string | undefined;
  onPatch: (patch: Partial<ShortcutDraft>) => void;
  onSave: (target: ShortcutTarget, scope: ShortcutScope) => void;
  onCancel: () => void;
  onReset?: (() => void) | undefined;
  onOpenDock?: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const { target, scope } = model;
  return (
    <ShortcutEditor
      variant={variant}
      row={row}
      command={command}
      draft={draft}
      dirty={model.dirty}
      canSave={model.canSave && !busy}
      isSaving={busy}
      clashes={model.clashes}
      conflictRows={model.conflictRows}
      scopeSummary={
        scope === "project" && context.projectLabel
          ? gt`${{ project: context.projectLabel }} only`
          : scope === "all"
            ? gt`All projects`
            : gt`Choose scope`
      }
      scopeChoice={
        <ShortcutScopeChoice
          value={scope}
          projectLabel={context.projectLabel}
          projectIcon={projectIcon}
          canWriteProject={canWriteScope(context, "project", command)}
          canWriteAll={context.canWriteAll}
          onChange={(next) => onPatch({ scope: next, project: context.projectKey })}
        />
      }
      whenControl={
        variant === "inline" ? (
          <WhenClauseControl
            variant="field"
            editLabel={gt`Edit when ${{ command: commandLabel(command, m) }} applies: ${{ condition: whenSummary(draft.when, m) ?? whenAstToExpression(draft.when) }}`}
            value={draft.when}
            variables={variables}
            onChange={(when) => onPatch({ when })}
            onValidityChange={(isWhenValid) => onPatch({ isWhenValid })}
          />
        ) : undefined
      }
      otherProjects={otherProjects}
      blocked={
        model.blocked === "scope"
          ? gt`Choose where this shortcut applies.`
          : model.blocked === "access"
            ? gt`This connection cannot change shortcuts there.`
            : null
      }
      status={status}
      onRecord={(key) => onPatch({ key })}
      onSave={() => {
        if (model.canSave && target !== null && scope !== null) onSave(target, scope);
      }}
      onCancel={onCancel}
      onReset={onReset}
      onOpenDock={onOpenDock}
      cancelLabel={cancelLabel}
    />
  );
}

interface ShortcutEdit {
  readonly rowId: string | null;
  readonly command: KeybindingCommand;
  readonly draft: ShortcutDraft;
}

function KeybindingsPage({
  onOpenDock,
}: {
  onOpenDock: ((command: KeybindingCommand, draft?: ShortcutDraft) => void) | undefined;
}) {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const {
    environment: primaryEnvironment,
    connectedEnvironments,
    configPending,
  } = useSettingsScope();
  const canOpenKeybindingsFile = useEnvironmentScope(
    primaryEnvironment?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const keybindingsConfigPath = primaryEnvironment?.serverConfig?.keybindingsConfigPath ?? null;
  const availableEditors = primaryEnvironment?.serverConfig?.availableEditors ?? [];
  const openInPreferredEditor = useOpenInPreferredEditor(
    primaryEnvironment?.environmentId ?? null,
    availableEditors,
  );
  const model = useShortcutModel();
  const { context, writes, viewRows, projectIcon } = model;
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ShortcutFilter>("all");
  const [showSavedCard, setShowSavedCard] = useState(false);
  const [focusCommand, setFocusCommand] = useState<KeybindingCommand | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [isAddingBinding, setIsAddingBinding] = useState(false);
  const [editing, setEditing] = useState<ShortcutEdit | null>(null);
  const [last, setLast] = useState<ShortcutRecord | null>(null);
  const [focusTarget, setFocusTarget] = useState<ShortcutTarget | null>(null);
  const searchTargetId = useLocation({ select: (location) => location.hash.replace(/^#/, "") });
  const editResult = useLocation({ select: (location) => location.state.settingsEditShortcut });
  const [featuredId, setFeaturedId] = useState(editResult ? searchTargetId : "");
  const [handledSearchTargetId, setHandledSearchTargetId] = useState(searchTargetId);

  if (searchTargetId !== handledSearchTargetId) {
    setHandledSearchTargetId(searchTargetId);
    if (editResult && searchTargetId) setFeaturedId(searchTargetId);
    if (
      searchTargetId === "keybindings" ||
      searchTargetId.startsWith("keybinding-") ||
      searchTargetId.startsWith("keybindings-")
    ) {
      setShowSavedCard(false);
      setQuery("");
      setFilter("all");
    }
  }
  const canEdit = context.canWriteAll || (context.projectLabel !== null && context.canWriteProject);
  // A draft that can no longer be saved anywhere goes, so the list shows the keys in use.
  const [couldEdit, setCouldEdit] = useState(canEdit);
  if (couldEdit !== canEdit) {
    setCouldEdit(canEdit);
    if (!canEdit) setEditing(null);
  }
  const whenVariables = buildWhenVariableOptions();
  const commandOptions = buildKeybindingCommandOptions(model.bindings, m);

  const editingRow =
    editing === null
      ? undefined
      : editing.rowId === null
        ? viewRows.some((row) => row.command === editing.command)
          ? undefined
          : null
        : viewRows.find((row) => row.id === editing.rowId);
  const edit =
    editing !== null && editingRow !== undefined ? { ...editing, row: editingRow } : null;
  const draftModel =
    edit === null
      ? null
      : shortcutDraftModel(context, edit.row, edit.command, {
          ...edit.draft,
          when: whenAstToExpression(edit.draft.when),
        });
  const clashIds = new Set(draftModel?.clashes.map((row) => row.id));
  const result = last?.change.result ?? null;
  const cardPlace =
    !showSavedCard || edit !== null || last === null || result === null
      ? undefined
      : (findShortcutRow(viewRows, result) ?? viewRows.find((row) => row.command === last.command));
  const cardRow =
    cardPlace === undefined || result === null
      ? null
      : (findShortcutRow(
          last?.scope === "project" ? context.projectRows : context.globalRows,
          result,
        ) ?? rowForTarget(result, m));
  // Filtering every row takes a long frame, so the list follows the search without blocking typing.
  const shownQuery = useDeferredValue(query);
  const matches = shortcutList(
    viewRows,
    commandOptions,
    filter,
    shownQuery,
    (row) => context.projectSelected && isProjectRow(row, context.projectRules),
    m,
  );
  const rows =
    edit?.row && !matches.rows.includes(edit.row) ? [edit.row, ...matches.rows] : matches.rows;
  const unbound =
    edit?.row === null && !matches.unbound.includes(edit.command)
      ? [edit.command, ...matches.unbound]
      : matches.unbound;
  const filters = [
    ["all", gt`All`],
    ["modified", gt`Modified`],
    ["unassigned", gt`Unassigned`],
    ["conflicts", gt`Conflicts`],
  ] as const;
  const anchorIds = keybindingAnchorIds(rows);
  const featured =
    featuredId && !shownQuery
      ? rows.find((row) => anchorIds.get(row.id) === featuredId)
      : undefined;
  const grouped = groupKeybindingRows(rows);
  const groups = featured
    ? grouped.toSorted(
        (a, b) => Number(b.rows.includes(featured)) - Number(a.rows.includes(featured)),
      )
    : grouped;
  const activeRow = edit?.row ?? cardPlace;
  // Building every row takes a long frame, so the page opens at once and the list follows.
  const listReady = useDeferredValue(true, false);

  const openKeybindingsFile = () => {
    if (
      !keybindingsConfigPath ||
      !primaryEnvironment ||
      !readEnvironmentScope(primaryEnvironment.environmentId, AuthOrchestrationOperateScope)
    )
      return;
    void (async () => {
      const opened = await openInPreferredEditor(keybindingsConfigPath);
      if (opened._tag === "Success" || isAtomCommandInterrupted(opened)) {
        return;
      }
      const error = squashAtomCommandFailure(opened);
      toastManager.add({
        title: gt`keybindings.json was not opened`,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, m) ?? error.message)
            : gt`Open the file from the environment's own machine.`,
        type: "error",
      });
    })();
  };

  const record = (command: KeybindingCommand, change: ShortcutChange) =>
    shortcutRecord(context, model.saveProject, command, change);

  const apply = async (entry: ShortcutRecord) => {
    if (!(await writes.run(entry.change.steps, entry.saveProject))) return false;
    setEditing(null);
    setLast(entry);
    setShowSavedCard(true);
    return true;
  };

  const undo = async (entry: ShortcutRecord) => {
    if (!(await writes.run(entry.change.undo, entry.saveProject, true))) return;
    setLast((current) => (current === entry ? null : current));
    setFocusTarget(entry.change.restore);
    if (entry.change.restore === null) setFocusCommand(entry.command);
  };

  const canEditRow = (row: KeybindingRow) =>
    context.canWriteAll || canWriteScope(context, "project", row.command);

  const startEdit = (row: KeybindingRow) => {
    if (writes.busy) return;
    setFocusTarget(null);
    setEditing({
      command: row.command,
      rowId: row.id,
      draft: startingDraft(context, row, row.command),
    });
  };

  const cancelEdit = () => {
    if (edit?.row && matches.rows.includes(edit.row)) setFocusTarget(shortcutTargetOf(edit.row));
    else if (edit?.row === null && matches.unbound.includes(edit.command))
      setFocusCommand(edit.command);
    else searchInputRef.current?.focus();
    setEditing(null);
  };

  const patchDraft = (patch: Partial<ShortcutDraft>) =>
    setEditing((current) => current && { ...current, draft: { ...current.draft, ...patch } });

  const saveEdit = (target: ShortcutTarget, scope: ShortcutScope) => {
    if (edit === null || writes.busy) return;
    void apply(record(target.command, shortcutSavePlan(context, edit.row, target, scope)));
  };

  const reset = (row: KeybindingRow) => {
    const change = shortcutResetPlan(context, row);
    if (change === null || writes.busy) return;
    const entry = record(row.command, change);
    const restored = change.result;
    // Default keys another command took since go through the editor, which explains it.
    if (
      restored !== null &&
      clashingRows(scopeShortcutRows(context, entry.scope), row, restored).length > 0
    ) {
      setFocusTarget(null);
      setEditing({
        command: row.command,
        rowId: row.id,
        draft: {
          ...startingDraft(context, row, row.command),
          ...draftKeysOf(restored, undefined),
          scope: entry.scope,
        },
      });
      return;
    }
    void apply(entry);
  };

  const unassign = (row: KeybindingRow) => {
    const change = shortcutUnassignPlan(context, row);
    if (change !== null && !writes.busy) void apply(record(row.command, change));
  };

  const remove = (row: KeybindingRow) => {
    const change = shortcutRemovePlan(context, row);
    if (change === null || writes.busy) return;
    const index = rows.indexOf(row);
    const neighbour = rows[index + 1] ?? rows[index - 1];
    const entry = record(row.command, change);
    void (async () => {
      if (!(await apply(entry))) return;
      setFocusTarget(neighbour ? shortcutTargetOf(neighbour) : null);
      toastManager.add({
        type: "success",
        title: gt`Shortcut removed`,
        actionProps: { children: gt`Undo`, onClick: () => void undo(entry) },
      });
    })();
  };

  const addShortcut = (input: ServerUpsertKeybindingInput) => {
    if (writes.busy) return;
    const change = planShortcutAdd({
      command: input.command,
      key: input.key,
      when: input.when ?? "",
    });
    void (async () => {
      if (await apply(record(input.command, change))) setIsAddingBinding(false);
    })();
  };

  const undoFromKeyboard = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || last === null || writes.busy || !isUndoKey(event)) return;
    if (isEditableFocused(event.target)) return;
    event.preventDefault();
    void undo(last);
  };

  const focusRow = (element: HTMLButtonElement | null) => {
    if (element === null) return;
    element.focus();
    setFocusTarget(null);
  };

  const clearSearch = () => {
    setQuery("");
    setFilter("all");
    searchInputRef.current?.focus();
  };

  const resetLabel = (change: ShortcutChange) => {
    const result = change.result;
    const keys =
      result === null || result.when === "false" ? gt`Unassigned` : keyDraftLabel(result.key);
    return change.steps[0]?.kind === "project"
      ? gt`Use shared shortcut (${{ keys }})`
      : gt`Reset to default (${{ keys }})`;
  };
  const activeReset = activeRow ? shortcutResetPlan(context, activeRow) : null;
  const sectionReset =
    activeRow !== undefined && activeReset !== null ? (
      <button
        type="button"
        data-kb-button="text"
        disabled={writes.busy}
        onClick={() => reset(activeRow)}
      >
        <RotateCcwIcon aria-hidden />
        {resetLabel(activeReset)}
      </button>
    ) : null;

  const inlineEditor =
    edit !== null && draftModel !== null ? (
      <ShortcutDraftEditor
        variant="inline"
        row={edit.row}
        command={edit.command}
        draft={edit.draft}
        model={draftModel}
        context={context}
        busy={writes.busy}
        projectIcon={projectIcon}
        variables={whenVariables}
        onPatch={patchDraft}
        onSave={saveEdit}
        onCancel={cancelEdit}
        onOpenDock={onOpenDock ? () => onOpenDock(edit.command, edit.draft) : undefined}
      />
    ) : null;

  const renderUnbound = (command: KeybindingCommand) => {
    const editable = context.canWriteAll || canWriteScope(context, "project", command);
    const active = edit?.row === null && edit.command === command;
    const start = () => {
      if (!editable || writes.busy) return;
      setFocusCommand(null);
      setEditing({ command, rowId: null, draft: startingDraft(context, null, command) });
    };
    const anchorId = keybindingSearchAnchorId(command);
    const name = commandLabel(command, m);
    return (
      <SettingsSearchTarget
        key={command}
        id={anchorId}
        data-shortcut-row={active ? "editing" : "idle"}
        onFocus={(event) => {
          if (
            !active &&
            editResult &&
            anchorId === searchTargetId &&
            (event.target === event.currentTarget || event.target.hasAttribute("data-row-edit"))
          )
            start();
        }}
      >
        {active ? (
          inlineEditor
        ) : (
          <>
            <h3 data-row-title="">{name}</h3>
            <ShortcutScopeLabel
              projectLabel={context.projectSelected ? context.projectLabel : null}
              projectIcon={projectIcon}
            />
            <div data-row-keys="">
              {editable ? (
                <button
                  type="button"
                  data-row-edit=""
                  data-settings-search-control=""
                  onClick={start}
                  ref={
                    focusCommand === command
                      ? (element) => {
                          if (element) {
                            element.focus();
                            setFocusCommand(null);
                          }
                        }
                      : undefined
                  }
                  aria-label={gt`Record shortcut for ${{ command: name }}`}
                >
                  <KeyboardIcon aria-hidden />
                  {gt`Record shortcut`}
                </button>
              ) : (
                <span data-unassigned="">{gt`Unassigned`}</span>
              )}
            </div>
          </>
        )}
      </SettingsSearchTarget>
    );
  };

  const renderRow = (row: KeybindingRow) => {
    const anchorId = anchorIds.get(row.id);
    if (edit !== null && draftModel !== null && row === edit.row) {
      return (
        <SettingsSearchTarget key={row.id} id={anchorId} data-shortcut-row="editing">
          {inlineEditor}
        </SettingsSearchTarget>
      );
    }
    if (last !== null && cardRow !== null && row === cardPlace) {
      return (
        <SettingsSearchTarget key={row.id} id={anchorId} data-shortcut-row="saved">
          <ShortcutSavedCard
            row={cardRow}
            scopeLabel={
              <ShortcutScopeLabel
                projectLabel={last.scope === "project" ? last.project : null}
                projectIcon={projectIcon}
              />
            }
            otherProjects={
              writesProjectRule(last.change) ? (
                <OtherProjectsLine
                  variant="saved"
                  icons={model.otherProjectIcons}
                  keys={sharedKeys(context, last.command)}
                />
              ) : null
            }
            isUndoing={writes.busy}
            onEdit={canEditRow(row) ? () => startEdit(row) : null}
            onUndo={() => void undo(last)}
          />
        </SettingsSearchTarget>
      );
    }
    const resetChange = shortcutResetPlan(context, row);
    return (
      <ShortcutRow
        key={row.id}
        row={row}
        anchorId={anchorId}
        editOnArrival={editResult === true && anchorId === searchTargetId}
        clash={row.conflicts.length > 0 || clashIds.has(row.id)}
        scopeLabel={
          context.projectSelected && isProjectRow(row, context.projectRules) ? (
            <ShortcutScopeLabel projectLabel={context.projectLabel} projectIcon={projectIcon} />
          ) : (
            <ShortcutScopeLabel projectLabel={null} />
          )
        }
        editable={canEditRow(row)}
        actions={{
          reset: resetChange === null ? undefined : () => reset(row),
          resetLabel: resetChange ? resetLabel(resetChange) : undefined,
          unassign: shortcutUnassignPlan(context, row) === null ? undefined : () => unassign(row),
          remove: shortcutRemovePlan(context, row) === null ? undefined : () => remove(row),
        }}
        focusRef={
          focusTarget !== null && isSameShortcutTarget(focusTarget, shortcutTargetOf(row))
            ? focusRow
            : undefined
        }
        onEdit={() => startEdit(row)}
      />
    );
  };

  return (
    <SettingsPageContainer
      actions={
        <>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!keybindingsConfigPath || !canOpenKeybindingsFile}
            onClick={openKeybindingsFile}
          >
            <FileJsonIcon aria-hidden />
            <T>Open keybindings.json</T>
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={isAddingBinding || !context.canWriteAll}
            onClick={() => setIsAddingBinding(true)}
          >
            <PlusIcon aria-hidden />
            <T>Add shortcut</T>
          </Button>
        </>
      }
    >
      <div className="mh-set-tools-sheet" data-keybindings="" onKeyDown={undoFromKeyboard}>
        <SettingsSearchTarget
          id={searchableSetting("keybindings").id}
          onFocus={(event) => {
            if (event.target === event.currentTarget) searchInputRef.current?.focus();
          }}
          className="mh-set-tools-search"
        >
          <ShortcutSearch
            query={query}
            onChange={(next) => {
              setShowSavedCard(false);
              setQuery(next);
            }}
            inputRef={searchInputRef}
          />
          <p role="status">
            {gt`${plural(
              { count: matches.rows.length + matches.unbound.length },
              {
                one: part`${{ count: matches.rows.length + matches.unbound.length }} shortcut`,
                other: part`${{ count: matches.rows.length + matches.unbound.length }} shortcuts`,
              },
            )}`}
          </p>
          <div data-shortcut-filters="" role="group" aria-label={gt`Filter shortcuts`}>
            {filters.map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={id === filter}
                onClick={() => {
                  setShowSavedCard(false);
                  setFilter(id);
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </SettingsSearchTarget>

        {last && result && edit === null && (!cardPlace || !rows.includes(cardPlace)) ? (
          <div data-editor-saved="" role="status">
            {gt`Saved shortcut for ${{ command: commandLabel(last.command, m) }}`}
            <button
              type="button"
              data-saved-undo=""
              disabled={writes.busy}
              onClick={() => void undo(last)}
            >
              {gt`Undo`}
            </button>
          </div>
        ) : null}
        {!canEdit ? (
          <p className="mh-set-hint">
            {configPending
              ? gt`Loading…`
              : connectedEnvironments.length === 0
                ? gt`Connect an environment to change shortcuts.`
                : gt`This connection can see shortcuts but cannot change them.`}
          </p>
        ) : !isElectron ? (
          <p className="mh-set-hint">
            <T>
              Your browser may take some of these keys first. The desktop app receives them all.
            </T>
          </p>
        ) : null}

        {isAddingBinding && context.canWriteAll ? (
          <NewShortcut
            commandOptions={commandOptions}
            allRows={scopeShortcutRows(context, "all")}
            variables={whenVariables}
            isSaving={writes.busy}
            onSave={addShortcut}
            onCancel={() => setIsAddingBinding(false)}
          />
        ) : null}

        {!listReady ? (
          <ShortcutListSkeleton />
        ) : groups.length > 0 || unbound.length > 0 ? (
          groups.map((group) => {
            const GroupIcon = GROUP_ICONS[group.id] ?? KeyboardIcon;
            return (
              <SettingsSection
                key={group.id}
                id={`keybindings-${group.id}`}
                title={m(group.title)}
                icon={<GroupIcon aria-hidden />}
                variant="plain"
                headerAction={
                  activeRow !== undefined && group.rows.includes(activeRow)
                    ? sectionReset
                    : undefined
                }
              >
                {featured && group.rows.includes(featured)
                  ? group.rows
                      .toSorted((a, b) => Number(b === featured) - Number(a === featured))
                      .map(renderRow)
                  : group.rows.map(renderRow)}
              </SettingsSection>
            );
          })
        ) : (
          <div className="mh-set-empty">
            <b>
              {shownQuery.trim()
                ? gt`No shortcuts match “${{ query: shownQuery.trim() }}”`
                : filter === "conflicts"
                  ? gt`No shortcut conflicts`
                  : gt`No matching shortcuts`}
            </b>
            <p>
              <T>Try part of a command, the keys you press, or where the shortcut applies.</T>
            </p>
            <Button size="sm" variant="outline" onClick={clearSearch}>
              {filter === "all" ? gt`Clear search` : gt`Show all shortcuts`}
            </Button>
          </div>
        )}

        {listReady && unbound.length > 0 ? (
          <SettingsSection
            id="keybindings-unassigned"
            title={gt`Commands without shortcuts`}
            variant="plain"
            icon={<KeyboardIcon aria-hidden />}
          >
            {unbound.map(renderUnbound)}
          </SettingsSection>
        ) : null}
        {canEdit ? (
          <ShortcutHints
            editing={edit !== null}
            canUndo={last !== null}
            canGoBack={onOpenDock !== undefined}
          />
        ) : null}
      </div>
    </SettingsPageContainer>
  );
}

/** One command's editor beside the chat: the page's editor without the list around it. */
export function DockedShortcutEditor({
  dock,
  onClose,
}: {
  dock: ShortcutDockEntry;
  onClose: () => void;
}) {
  const gt = useGT();
  const model = useShortcutModel();
  const { context, writes, viewRows, projectIcon } = model;
  const { command, saved, busy = false } = dock;
  const row =
    findShortcutRow(viewRows, saved?.change.result ?? null) ??
    viewRows.find((candidate) => candidate.command === command) ??
    null;
  const draft = dock.draft ?? startingDraft(context, row, command);
  const whenVariables = buildWhenVariableOptions();
  const fresh = shortcutDraftModel(context, row, command, {
    ...draft,
    when: whenAstToExpression(draft.when),
  });
  // Until other keys are pressed, the editor shows the change it just saved.
  const justSaved = saved != null;
  const draftModel = justSaved ? { ...fresh, dirty: false, canSave: false } : fresh;
  const resetChange = row === null ? null : shortcutResetPlan(context, row);

  const patch = (next: Partial<ShortcutDraft>) => {
    if (!busy) updateShortcutDock(dock.id, { draft: { ...draft, ...next }, saved: null });
  };

  const commit = async (entry: ShortcutRecord, next: ShortcutDraft, undo = false) => {
    if (busy) return;
    updateShortcutDock(dock.id, { busy: true });
    const steps = undo ? entry.change.undo : entry.change.steps;
    const ok = await writes.run(steps, entry.saveProject, undo);
    updateShortcutDock(
      dock.id,
      ok ? { busy: false, saved: undo ? null : entry, draft: next } : { busy: false },
    );
  };

  const save = (target: ShortcutTarget, scope: ShortcutScope) => {
    const change = shortcutSavePlan(context, row, target, scope);
    void commit(shortcutRecord(context, model.saveProject, command, change), draft);
  };

  const undo = () => {
    if (saved)
      void commit(saved, { ...draft, ...draftKeysOf(saved.change.restore, draft.when) }, true);
  };

  const reset = () => {
    if (row === null || resetChange === null || busy) return;
    const entry = shortcutRecord(context, model.saveProject, command, resetChange);
    const restored = resetChange.result;
    const next: ShortcutDraft = {
      ...draft,
      ...draftKeysOf(restored, draft.when),
      scope: entry.scope,
      project: context.projectKey,
    };
    // Default keys another command took since stay in the editor, which explains it.
    if (
      restored !== null &&
      clashingRows(scopeShortcutRows(context, entry.scope), row, restored).length > 0
    ) {
      patch(next);
      return;
    }
    void commit(entry, next);
  };

  return (
    <ShortcutDraftEditor
      variant="dock"
      row={row}
      command={command}
      draft={draft}
      model={draftModel}
      context={context}
      busy={busy}
      projectIcon={projectIcon}
      variables={whenVariables}
      otherProjects={
        draftModel.scope === "project" ? (
          <OtherProjectsLine variant="dock" icons={[]} keys={sharedKeys(context, command)} />
        ) : undefined
      }
      status={
        justSaved ? (
          <p data-editor-saved="">
            <CheckIcon aria-hidden />
            <T>Saved</T>
            <button type="button" data-saved-undo="" disabled={busy} onClick={undo}>
              {gt`Undo`}
            </button>
          </p>
        ) : undefined
      }
      cancelLabel={justSaved ? gt`Done` : undefined}
      onPatch={patch}
      onSave={save}
      onCancel={onClose}
      onReset={resetChange === null ? undefined : reset}
    />
  );
}

export function KeybindingsSettingsPanel({
  onOpenDock,
}: {
  /** Offered while a chat waits behind Settings: edit a shortcut beside it instead. */
  onOpenDock?: ((command: KeybindingCommand, draft?: ShortcutDraft) => void) | undefined;
} = {}) {
  return <KeybindingsPage onOpenDock={onOpenDock} />;
}
