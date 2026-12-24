import "./KeybindingsEditor.css";

import type { KeybindingShortcut, KeybindingWhenNode } from "@t3tools/contracts";
import { isMacPlatform, parseKeybindingShortcut } from "@t3tools/shared/keybindings";
import {
  ArrowUpRightIcon,
  CheckIcon,
  LayersIcon,
  RotateCcwIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useId,
  useRef,
  useState,
} from "react";
import { T, useGT, useLocale, useMessages } from "gt-react";

import { formatShortcutLabel } from "../../keybindings";
import { observeResize } from "../../lib/observeResize";
import { clashLabels, type ShortcutScope } from "./KeybindingsEditor.logic";
import {
  commandLabel,
  isShortcutDraft,
  keyDraftLabel,
  isBareEscape,
  keybindingFromKeyboardEvent,
  shortcutKeyLabels,
  whenAstToExpression,
  whenSummary,
  type KeybindingRow,
} from "./KeybindingsSettings.logic";
import { ShortcutConflict } from "./ShortcutConflict";

export interface ShortcutDraft {
  readonly key: string;
  readonly when: KeybindingWhenNode | undefined;
  readonly isWhenValid: boolean;
  /** Null until the person picks where the change applies. */
  readonly scope: ShortcutScope | null;
  /** The project a project-only draft was made for, so it never moves to another one. */
  readonly project: string | null;
}

function shortcutOf(keys: string | KeybindingShortcut): KeybindingShortcut | null {
  if (typeof keys !== "string") return keys;
  return isShortcutDraft(keys) ? parseKeybindingShortcut(keys) : null;
}

/** Key caps for a shortcut. `large` is a shortcut being set, `small` one mentioned in passing. */
export function KeyCaps({
  keys,
  size = "row",
}: {
  keys: string | KeybindingShortcut;
  size?: "row" | "large" | "small";
}) {
  const shortcut = shortcutOf(keys);
  if (shortcut === null) return null;
  return (
    <span data-key-caps={size}>
      {shortcutKeyLabels(shortcut).map((label) => (
        <kbd key={label}>{label}</kbd>
      ))}
    </span>
  );
}

/** Modifiers held on their own, shown while the person reaches for the key. */
function heldModifierLabels(event: KeyboardEvent): ReadonlyArray<string> {
  const mac = isMacPlatform(navigator.platform);
  return [
    ...(event.ctrlKey ? [mac ? "⌃" : "Ctrl"] : []),
    ...(event.altKey ? [mac ? "⌥" : "Alt"] : []),
    ...(event.shiftKey ? [mac ? "⇧" : "Shift"] : []),
    ...(event.metaKey ? [mac ? "⌘" : "Meta"] : []),
  ];
}

export type RecorderTone = "clash" | "free" | "idle";

/**
 * Records the keys pressed. Tab still moves on, Esc gives up the edit and Backspace clears the keys,
 * so a shortcut on those keys needs a modifier.
 */
function ShortcutRecorder({
  commandName,
  keyDraft,
  tone,
  variant,
  describedBy,
  inputRef,
  onRecord,
  onCancel,
}: {
  commandName: string;
  keyDraft: string;
  tone: RecorderTone;
  variant: "inline" | "dock";
  describedBy?: string | undefined;
  inputRef: RefObject<HTMLInputElement | null>;
  onRecord: (key: string) => void;
  onCancel: () => void;
}) {
  const gt = useGT();
  const keysId = useId();
  const [held, setHeld] = useState<ReadonlyArray<string>>([]);
  const hasKeys = isShortcutDraft(keyDraft);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
    if (event.key === "Tab" && plain) return;
    event.preventDefault();
    // An unhandled Escape closes the settings page.
    if (event.key === "Escape") event.stopPropagation();
    if (isBareEscape(event)) {
      setHeld([]);
      onCancel();
      return;
    }
    if ((event.key === "Backspace" || event.key === "Delete") && plain && !event.shiftKey) {
      setHeld([]);
      onRecord("");
      return;
    }
    const next = keybindingFromKeyboardEvent(event.nativeEvent, navigator.platform, {
      layoutCharacter: true,
    });
    if (next === null) {
      setHeld(heldModifierLabels(event));
      return;
    }
    setHeld([]);
    onRecord(next);
  };

  const focusField = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as Element).closest("button")) return;
    event.preventDefault();
    inputRef.current?.focus();
  };

  return (
    <div
      data-shortcut-recorder={variant}
      data-tone={tone}
      data-empty={!hasKeys && held.length === 0 ? "" : undefined}
      onPointerDown={focusField}
    >
      {held.length > 0 ? (
        <span data-key-caps="large" data-held="" aria-hidden>
          {held.map((label) => (
            <kbd key={label}>{label}</kbd>
          ))}
        </span>
      ) : hasKeys ? (
        <span aria-hidden>
          <KeyCaps keys={keyDraft} size="large" />
        </span>
      ) : null}
      <input
        ref={inputRef}
        data-keybinding-capture=""
        autoFocus
        value=""
        onChange={() => undefined}
        inputMode="none"
        autoComplete="off"
        spellCheck={false}
        aria-label={gt`Keys for ${{ command: commandName }}`}
        aria-describedby={describedBy ? `${keysId} ${describedBy}` : keysId}
        aria-invalid={tone === "clash" || undefined}
        placeholder={variant === "inline" || !hasKeys ? gt`Press new keys` : undefined}
        onKeyDown={onKeyDown}
        // Once a key is recorded, letting go of its modifiers shows the keys recorded.
        onKeyUp={(event) =>
          setHeld((current) => (current.length === 0 ? current : heldModifierLabels(event)))
        }
        onBlur={() => setHeld([])}
      />
      <span id={keysId} className="sr-only">
        {hasKeys
          ? keyDraftLabel(keyDraft)
          : gt({ context: "keyboard shortcut with no key assigned" })`Unassigned`}
      </span>
      {variant === "inline" && hasKeys ? (
        <button
          type="button"
          data-recorder-clear=""
          aria-label={gt`Clear keys`}
          onClick={() => {
            onRecord("");
            inputRef.current?.focus();
          }}
        >
          <XIcon aria-hidden />
        </button>
      ) : null}
    </div>
  );
}

/** Where a shortcut applies, as a row says it. */
export function ShortcutScopeLabel({
  projectLabel,
  projectIcon,
}: {
  projectLabel: string | null;
  projectIcon?: ReactNode;
}) {
  const gt = useGT();
  return (
    <span data-shortcut-scope={projectLabel === null ? "all" : "project"}>
      {projectLabel === null ? <LayersIcon aria-hidden /> : projectIcon}
      <span>
        {projectLabel === null ? gt`All projects` : gt`${{ project: projectLabel }} only`}
      </span>
    </span>
  );
}

export function ShortcutScopeChoice({
  value,
  projectLabel,
  projectIcon,
  canWriteProject,
  canWriteAll,
  onChange,
}: {
  value: ShortcutScope | null;
  projectLabel: string | null;
  projectIcon: ReactNode;
  canWriteProject: boolean;
  canWriteAll: boolean;
  onChange: (scope: ShortcutScope) => void;
}) {
  const gt = useGT();
  const id = useId();
  if (projectLabel === null) {
    return (
      <div data-scope-choice="">
        <span>
          <T>Applies to</T>
        </span>
        <span data-scope-static="">
          <LayersIcon aria-hidden />
          {gt`All projects`}
        </span>
      </div>
    );
  }
  const options: ReadonlyArray<{
    scope: ShortcutScope;
    label: string;
    icon: ReactNode;
    enabled: boolean;
  }> = [
    {
      scope: "project",
      label: gt`${{ project: projectLabel }} only`,
      icon: projectIcon,
      enabled: canWriteProject,
    },
    {
      scope: "all",
      label: gt`All projects`,
      icon: <LayersIcon aria-hidden />,
      enabled: canWriteAll,
    },
  ];
  return (
    <div data-scope-choice="">
      <span id={`${id}-label`}>
        <T>Applies to</T>
      </span>
      <div role="radiogroup" aria-labelledby={`${id}-label`} data-segments="">
        {options.map((option) => (
          <label
            key={option.scope}
            data-checked={value === option.scope ? "" : undefined}
            data-disabled={option.enabled ? undefined : ""}
          >
            <input
              type="radio"
              name={id}
              value={option.scope}
              checked={value === option.scope}
              disabled={!option.enabled}
              onChange={() => onChange(option.scope)}
            />
            {option.icon}
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    </div>
  );
}

/** Up to three other projects, and the keys they keep. */
export function OtherProjectsLine({
  icons,
  keys,
  variant,
}: {
  icons: ReadonlyArray<{ readonly key: string; readonly icon: ReactNode }>;
  keys: KeybindingShortcut | null;
  variant: "saved" | "dock";
}) {
  const gt = useGT();
  return (
    <div data-other-projects={variant}>
      {variant === "saved" && icons.length > 0 ? (
        <span data-project-stack="" aria-hidden>
          {icons.slice(0, 3).map((entry) => (
            <span key={entry.key}>{entry.icon}</span>
          ))}
        </span>
      ) : null}
      {keys === null ? (
        <span>{gt`Other projects have no shortcut for this.`}</span>
      ) : (
        <>
          <span>
            {variant === "saved" ? gt`Other projects still use` : gt`Other projects keep`}
          </span>
          <KeyCaps keys={keys} size={variant === "dock" ? "small" : "row"} />
        </>
      )}
    </div>
  );
}

/** The keys a person can press here, under the list. */
export function ShortcutHints({
  editing,
  canUndo,
  canGoBack,
}: {
  editing: boolean;
  canUndo: boolean;
  canGoBack: boolean;
}) {
  const gt = useGT();
  const undo = parseKeybindingShortcut("mod+z");
  const hints: ReadonlyArray<readonly [keys: ReadonlyArray<string>, action: string]> = editing
    ? [
        [["Esc"], gt`Cancel edit`],
        [["Backspace"], gt`Clear keys`],
      ]
    : [
        [["Enter"], gt`Edit shortcut`],
        ...(canUndo && undo ? [[shortcutKeyLabels(undo), gt`Undo`] as const] : []),
        ...(canGoBack ? [[["Esc"], gt`Back to chat`] as const] : []),
      ];
  return (
    <footer data-shortcut-hints="">
      {hints.map(([keys, action]) => (
        <span key={action}>
          <span data-key-caps="small">
            {keys.map((label) => (
              <kbd key={label}>{label}</kbd>
            ))}
          </span>
          {action}
        </span>
      ))}
    </footer>
  );
}

export interface ShortcutEditorProps {
  readonly variant: "inline" | "dock";
  readonly row: KeybindingRow | null;
  readonly command: KeybindingRow["command"];
  readonly draft: ShortcutDraft;
  readonly dirty: boolean;
  readonly canSave: boolean;
  readonly isSaving: boolean;
  /** Rows of other commands the draft collides with. */
  readonly clashes: ReadonlyArray<KeybindingRow>;
  /** The rows the draft is checked against, for the explanation. */
  readonly conflictRows: ReadonlyArray<KeybindingRow>;
  readonly scopeChoice: ReactNode;
  readonly scopeSummary: string;
  readonly whenControl?: ReactNode;
  readonly otherProjects?: ReactNode;
  /** Why the change cannot be saved yet, other than its keys. */
  readonly blocked?: string | null | undefined;
  /** Shown in place of the availability note, such as a saved change and its undo. */
  readonly status?: ReactNode;
  readonly onRecord: (key: string) => void;
  readonly onSave: () => void;
  readonly onCancel: () => void;
  readonly onReset?: (() => void) | undefined;
  readonly onOpenDock?: (() => void) | undefined;
  readonly cancelLabel?: string | undefined;
}

// Switching between one and two columns can change the height of every row above the editor.
function keepActiveEditorVisible(editor: HTMLDivElement | null) {
  if (!editor) return;
  let width = editor.clientWidth;
  return observeResize(editor, () => {
    if (width === editor.clientWidth) return;
    width = editor.clientWidth;
    if (editor.contains(document.activeElement)) {
      editor.scrollIntoView({ block: "nearest", behavior: "instant" });
    }
  });
}

export function ShortcutEditor(props: ShortcutEditorProps) {
  const {
    variant,
    row,
    command,
    draft,
    dirty,
    canSave,
    isSaving,
    clashes,
    conflictRows,
    scopeChoice,
    whenControl,
    otherProjects,
    blocked,
    status,
  } = props;
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const titleId = useId();
  const noteId = useId();
  const recorderRef = useRef<HTMLInputElement>(null);
  const name = commandLabel(command, m);
  const hasKeys = isShortcutDraft(draft.key);
  const tone: RecorderTone = clashes.length > 0 ? "clash" : dirty && hasKeys ? "free" : "idle";
  const clearsKeys = !hasKeys && row !== null && !row.isUnassigned;
  const users = new Intl.ListFormat(locale, { type: "conjunction" }).format(
    clashLabels(clashes, m),
  );
  // The conflict explanation has its own status line for keys; this one, mounted for the whole
  // edit, says what that one cannot: cleared keys, and keys for a command with no row yet.
  const announcement = clearsKeys
    ? gt`No keys. Saving unassigns this shortcut.`
    : row !== null
      ? ""
      : tone === "clash"
        ? gt`${{ keys: keyDraftLabel(draft.key) }} is already used by ${{ commands: users }}.`
        : tone === "free"
          ? gt`${{ keys: keyDraftLabel(draft.key) }} is available.`
          : "";
  // Mounted while a row is edited, so its status line is there before the first keys. It checks
  // the condition being edited, as the rows' collisions do.
  const conflict =
    row !== null ? (
      <ShortcutConflict
        row={{ ...row, when: whenAstToExpression(draft.when) }}
        allRows={conflictRows}
        draftKey={draft.key}
        onUse={props.onRecord}
        compact={variant === "dock"}
        descriptionId={noteId}
      />
    ) : clashes.length > 0 ? (
      <p data-editor-clash="" id={noteId}>
        <TriangleAlertIcon aria-hidden />
        {gt`Already used by ${{ commands: users }}.`}
      </p>
    ) : null;
  const note =
    status ??
    (tone === "free" && row === null ? (
      <p data-editor-free="">
        <CheckIcon aria-hidden />
        <T>Available</T>
      </p>
    ) : clearsKeys && variant === "inline" ? (
      <p data-editor-blocked="">{announcement}</p>
    ) : null);
  const blockedNote = blocked ? <p data-editor-blocked="">{blocked}</p> : null;
  // Esc gives up the edit from anywhere in it; menus it opens elsewhere close themselves first.
  const cancelOnEscape = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
    event.stopPropagation();
    props.onCancel();
  };
  const live = (
    <p className="sr-only" role="status" aria-atomic="true">
      {announcement}
    </p>
  );
  const recorder = (
    <ShortcutRecorder
      commandName={name}
      keyDraft={draft.key}
      tone={tone}
      variant={variant}
      describedBy={clashes.length > 0 ? noteId : undefined}
      inputRef={recorderRef}
      onRecord={props.onRecord}
      onCancel={props.onCancel}
    />
  );
  const save = (
    <button
      type="button"
      data-kb-button="primary"
      disabled={!canSave || isSaving}
      onClick={props.onSave}
    >
      {isSaving
        ? gt`Saving`
        : variant === "dock"
          ? gt`Save shortcut`
          : gt({ context: "verb" })`Save`}
    </button>
  );
  const cancel = (
    <button type="button" data-kb-button="" disabled={isSaving} onClick={props.onCancel}>
      {props.cancelLabel ?? gt`Cancel`}
    </button>
  );

  if (variant === "dock") {
    return (
      <div
        data-shortcut-editor="dock"
        role="group"
        aria-labelledby={titleId}
        onKeyDown={cancelOnEscape}
      >
        <div data-editor-head="">
          <h2 id={titleId}>{name}</h2>
          {note}
          <span data-grow="" />
          {recorder}
        </div>
        {live}
        {conflict}
        {scopeChoice}
        {otherProjects}
        {blockedNote}
        <div data-editor-actions="">
          {props.onReset ? (
            <button type="button" data-kb-button="text" disabled={isSaving} onClick={props.onReset}>
              <RotateCcwIcon aria-hidden />
              <T>Reset to default</T>
            </button>
          ) : null}
          <span data-grow="" />
          {cancel}
          {save}
        </div>
      </div>
    );
  }

  return (
    <div
      ref={keepActiveEditorVisible}
      data-shortcut-editor="inline"
      data-tone={tone}
      role="group"
      aria-labelledby={titleId}
      onKeyDown={cancelOnEscape}
    >
      <div data-editor-head="">
        <h3 id={titleId}>{name}</h3>
        <span data-grow="" />
        {props.onOpenDock ? (
          <button type="button" data-kb-button="text" onClick={props.onOpenDock}>
            <T>Edit beside your work</T>
            <ArrowUpRightIcon aria-hidden />
          </button>
        ) : null}
        <span data-editor-current="">
          {row !== null && !row.isUnassigned ? (
            <>
              <T>Current</T>
              <KeyCaps keys={row.binding.shortcut} />
            </>
          ) : (
            gt({ context: "keyboard shortcut with no key assigned" })`Unassigned`
          )}
        </span>
      </div>
      {live}
      <div data-editor-entry="">
        <div data-editor-keys="">
          {recorder}
          {note}
        </div>
        {conflict}
      </div>
      <details data-shortcut-advanced="">
        <summary>
          <strong>
            <T>Advanced</T>
          </strong>
          <span>
            {props.scopeSummary} · {whenSummary(draft.when, m) ?? whenAstToExpression(draft.when)}
          </span>
        </summary>
        <div data-shortcut-options="">
          {scopeChoice}
          <div className="mh-set-tools-field">
            <span className="mh-set-tools-label">
              <T>When it applies</T>
            </span>
            {whenControl}
          </div>
        </div>
      </details>
      <div data-editor-bottom="">
        {blockedNote}
        <span data-grow="" />
        {cancel}
        {save}
      </div>
    </div>
  );
}

/** A change just saved: where it applies, and the way back. */
export function ShortcutSavedCard({
  row,
  scopeLabel,
  otherProjects,
  isUndoing,
  onEdit,
  onUndo,
}: {
  row: KeybindingRow;
  scopeLabel: ReactNode;
  otherProjects: ReactNode;
  isUndoing: boolean;
  onEdit: (() => void) | null;
  onUndo: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const titleId = useId();
  const name = commandLabel(row.command, m);
  const keys = row.isUnassigned ? (
    <span data-unassigned="">
      {gt({ context: "keyboard shortcut with no key assigned" })`Unassigned`}
    </span>
  ) : (
    <KeyCaps keys={row.binding.shortcut} size="large" />
  );
  return (
    <div data-shortcut-saved="" role="group" aria-labelledby={titleId}>
      <div data-editor-head="">
        <h3 id={titleId}>{name}</h3>
        <span data-grow="" />
        {onEdit ? (
          <button
            type="button"
            data-saved-keys=""
            autoFocus
            aria-label={gt`Edit shortcut for ${{ command: name }}: ${{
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
      <div data-saved-ack="">
        {scopeLabel}
        <b role="status">
          <CheckIcon aria-hidden />
          <T>Saved</T>
        </b>
        <button type="button" data-saved-undo="" disabled={isUndoing} onClick={onUndo}>
          {gt`Undo`}
        </button>
      </div>
      {otherProjects}
    </div>
  );
}
