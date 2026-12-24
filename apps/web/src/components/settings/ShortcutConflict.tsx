import "./ShortcutConflict.css";

import type { KeybindingShortcut } from "@t3tools/contracts";
import { T, useGT, useLocale, useMessages, Var } from "gt-react";
import { CheckIcon, TriangleAlertIcon } from "lucide-react";
import { useId, useRef } from "react";
import { flushSync } from "react-dom";

import { formatShortcutLabel } from "../../keybindings";
import { Button } from "../ui/button";
import { Kbd, KbdGroup } from "../ui/kbd";
import { shortcutKeyLabels, type KeybindingRow } from "./KeybindingsSettings.logic";
import {
  keyboardMarks,
  keyboardRows,
  shortcutConflictState,
  type KeyMark,
} from "./ShortcutConflict.logic";

/**
 * Under a shortcut recorder: which commands already have the recorded keys, a variant of them that
 * no shortcut uses, and both on a keyboard when there is room. Keep it mounted while the recorder
 * is open; its status line announces each change.
 */
export function ShortcutConflict({
  row,
  allRows,
  draftKey,
  onUse,
  descriptionId,
  compact = false,
}: {
  row: KeybindingRow;
  allRows: readonly KeybindingRow[];
  draftKey: string;
  onUse: (key: string) => void;
  descriptionId?: string;
  compact?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const hintId = useId();
  const statusRef = useRef<HTMLParagraphElement>(null);
  const platform = navigator.platform;
  const state = shortcutConflictState(row, allRows, draftKey, platform, m);
  const suggestion = state.kind === "taken" ? state.suggestion : null;
  const marks =
    compact || state.kind === "idle"
      ? null
      : keyboardMarks(state.shortcut, suggestion?.shortcut ?? null, platform);

  let message: string | null = null;
  if (state.kind === "free") {
    message = gt`No other shortcut uses ${{ keys: formatShortcutLabel(state.shortcut, platform) }}.`;
  } else if (state.kind === "taken") {
    const keys = formatShortcutLabel(state.shortcut, platform);
    const list = new Intl.ListFormat(locale, { type: "conjunction" });
    const commands = state.commands.map((command) => gt`“${{ command }}”`);
    message =
      commands.length > 3
        ? gt`${{ keys }} already runs ${{ commands: list.format(commands.slice(0, 2)) }} and ${{ count: commands.length - 2 }} more.`
        : gt`${{ keys }} already runs ${{ commands: list.format(commands) }}.`;
  }

  const use = (key: string) => {
    // The button goes once its keys are recorded; the line that says they are free takes focus.
    flushSync(() => onUse(key));
    statusRef.current?.focus();
  };

  return (
    <div data-shortcut-conflict="" data-state={state.kind}>
      <div data-part="layout">
        <div data-part="feedback">
          <p id={descriptionId} ref={statusRef} role="status" tabIndex={-1} data-part="message">
            {state.kind === "taken" ? <TriangleAlertIcon aria-hidden /> : null}
            {state.kind === "free" ? <CheckIcon aria-hidden /> : null}
            {message}
            {suggestion ? (
              <>
                {" "}
                <span className="sr-only">
                  {gt`No other shortcut uses ${{ keys: formatShortcutLabel(suggestion.shortcut, platform) }}.`}
                </span>
              </>
            ) : null}
          </p>
          {suggestion ? (
            <div data-part="use">
              <Button
                variant="outline"
                aria-label={gt`Use ${{ keys: formatShortcutLabel(suggestion.shortcut, platform) }}`}
                aria-describedby={hintId}
                onClick={() => use(suggestion.key)}
              >
                <T context="button that records a suggested keyboard shortcut">
                  Use{" "}
                  <Var>
                    <ShortcutCaps shortcut={suggestion.shortcut} platform={platform} />
                  </Var>
                </T>
              </Button>
              <span id={hintId}>
                <T>No other shortcut uses it</T>
              </span>
            </div>
          ) : null}
        </div>
        {marks ? <ShortcutKeyboard marks={marks} platform={platform} /> : null}
      </div>
    </div>
  );
}

function ShortcutCaps({ shortcut, platform }: { shortcut: KeybindingShortcut; platform: string }) {
  return (
    <KbdGroup>
      {shortcutKeyLabels(shortcut, platform).map((label) => (
        <Kbd key={label} variant="outline">
          {label}
        </Kbd>
      ))}
    </KbdGroup>
  );
}

function ShortcutKeyboard({
  marks,
  platform,
}: {
  marks: ReadonlyMap<string, KeyMark>;
  platform: string;
}) {
  return (
    <div data-part="keyboard" aria-hidden>
      {keyboardRows(platform).map((keyRow) => (
        <div key={keyRow.id}>
          {keyRow.keys.map((cap) => (
            <kbd key={cap.id} data-mark={marks.get(cap.id)} style={{ flexGrow: cap.width }}>
              {cap.legend}
            </kbd>
          ))}
        </div>
      ))}
    </div>
  );
}
