import { useGT } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, SquareDashedIcon } from "lucide-react";
import { type KeyboardEvent, useId, useRef } from "react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "../ui/select";
import { Textarea } from "../ui/textarea";
import type { DesignCanvas } from "./useDesignCanvas";
import type { DesignTextEditing } from "./useDesignText";

const MAX_TEXT = 10_000;
const MAX_LINK = 2_048;

/** Moves what is chosen on the page and changes its text or link. A list holds all its text. */
export function DesignTextEditor({
  editing,
  canvas,
  onPin,
}: {
  readonly editing: DesignTextEditing;
  readonly canvas: DesignCanvas;
  /** Starts a pin for the agent; null when pins can't start here. */
  readonly onPin: (() => void) | null;
}) {
  const gt = useGT();
  const list = useRef<HTMLButtonElement>(null);
  const errorId = useId();
  const { draft, texts, saving, error, touched, gone, overtakenBy, save } = editing;
  const kindOf = (tag: string) =>
    /^h[1-6]$/.test(tag)
      ? gt`Heading`
      : tag === "a"
        ? gt`Link`
        : tag === "button"
          ? gt({ context: "kind of element on a page" })`Button`
          : /^t[dh]$/.test(tag)
            ? gt({ context: "kind of element on a page: one field of a table" })`Table cell`
            : /^(?:img|picture|svg|video|canvas)$/.test(tag)
              ? gt`Picture`
              : gt({ context: "kind of element on a page: ordinary text" })`Text`;
  const choices = (texts ?? []).filter(({ text, href }) => text || href !== null);
  const done = () => {
    canvas.clear();
    list.current?.focus();
  };
  const submit = (over = false) => {
    void save(over).then((saved) => {
      if (saved) done();
    });
  };
  const cancel = () => {
    if (saving) return;
    editing.cancel();
    done();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    } else if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  };
  const { chosen, refusal } = canvas;
  const showsText = draft !== null && draft.text !== null && refusal === null;
  const holder = draft !== null && refusal === null && !showsText;
  return (
    <section
      aria-label={gt`Edit the page`}
      onKeyDown={(event) => {
        // In a field, these keys move the caret or belong to the system.
        if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.target instanceof Element && event.target.matches("input, textarea")) return;
        if (chosen === null || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
        event.preventDefault();
        event.stopPropagation();
        canvas.step(event.key === "ArrowDown");
      }}
      className="flex max-h-1/2 flex-none flex-col gap-2 overflow-y-auto border-t border-border bg-background px-3 py-2 text-xs"
    >
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 basis-40 text-muted-foreground">
          {draft === null
            ? canvas.movable
              ? gt`Click something to choose it, then drag it to move it. Double-click text to change it.`
              : gt`Double-click text to change it. You can move things when the agent finishes.`
            : holder && chosen !== null
              ? gt({ context: "kind of element on a page: it only holds others" })`Group`
              : kindOf(draft.tag)}
        </p>
        {chosen === null ? null : (
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label={gt`Place`}>
            {chosen.outer === null ? null : (
              <Button size="xs" variant="ghost" onClick={canvas.selectOuter}>
                <SquareDashedIcon aria-hidden="true" />
                {gt`Select outer part`}
              </Button>
            )}
            {canvas.movable ? (
              <>
                <Button
                  size="xs"
                  variant="ghost"
                  aria-keyshortcuts="Alt+ArrowUp"
                  // Kept pressable, so the focus stays here at the last place.
                  aria-disabled={!chosen.earlier || undefined}
                  onClick={() => canvas.step(false)}
                >
                  <ArrowUpIcon aria-hidden="true" />
                  {gt`Move earlier`}
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  aria-keyshortcuts="Alt+ArrowDown"
                  aria-disabled={!chosen.later || undefined}
                  onClick={() => canvas.step(true)}
                >
                  <ArrowDownIcon aria-hidden="true" />
                  {gt`Move later`}
                </Button>
              </>
            ) : null}
          </div>
        )}
        <div className="min-w-0 max-w-full basis-44">
          <Select
            value={draft?.designId ?? null}
            onValueChange={(id) => {
              const next = choices.find(({ designId }) => designId === id);
              if (next) void canvas.type(next);
            }}
          >
            <SelectTrigger
              ref={list}
              size="xs"
              disabled={choices.length === 0}
              aria-label={gt`Text on the page`}
            >
              <span className="min-w-0 flex-1 truncate">{gt`Choose from a list`}</span>
            </SelectTrigger>
            <SelectPopup alignItemWithTrigger={false} side="top">
              {choices.map(({ designId, tag, text, href }) => (
                <SelectItem key={designId} value={designId}>
                  <span dir="auto" className="block max-w-72 truncate">
                    {text || href}
                    <span className="text-muted-foreground"> · {kindOf(tag)}</span>
                  </span>
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      </div>
      {editing.loadError !== null ? (
        <p role="alert" className="flex flex-wrap items-center gap-2">
          {editing.loadError}
          <Button size="xs" variant="outline" onClick={editing.reload}>
            {gt`Try again`}
          </Button>
        </p>
      ) : null}
      {refusal !== null ? (
        <p role="status" className="flex flex-wrap items-center gap-2">
          {refusal}
          {onPin === null ? null : (
            <Button size="xs" variant="outline" onClick={onPin}>
              {gt`Pin it for the agent`}
            </Button>
          )}
        </p>
      ) : null}
      {chosen !== null && !canvas.movable ? (
        <p>{gt`You can move this when the agent finishes.`}</p>
      ) : null}
      {draft === null || (!showsText && draft.href === null) ? (
        holder ? (
          <p role="status">{gt`To change text, click the words themselves.`}</p>
        ) : null
      ) : (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          {showsText && draft.text !== null ? (
            <Textarea
              // Asking to type starts the field again with its text selected, ready to type over.
              key={`${draft.designId}:${editing.typing}`}
              autoFocus={editing.typing > 0}
              size="sm"
              rows={1}
              aria-label={gt({ context: "field: the words of an element" })`Text`}
              aria-describedby={error === null ? undefined : errorId}
              maxLength={MAX_TEXT}
              readOnly={saving}
              value={draft.text}
              onFocus={(event) => {
                if (!touched) event.currentTarget.select();
              }}
              onChange={(event) => editing.change({ text: event.currentTarget.value })}
              onKeyDown={onKeyDown}
            />
          ) : null}
          {draft.href !== null ? (
            <Label className="flex w-full">
              <span className="flex-none">{gt`Links to`}</span>
              <Input
                key={`${draft.designId}:${editing.typing}`}
                autoFocus={editing.typing > 0 && !showsText}
                size="sm"
                dir="ltr"
                spellCheck={false}
                aria-describedby={error === null ? undefined : errorId}
                maxLength={MAX_LINK}
                readOnly={saving}
                value={draft.href}
                onChange={(event) => editing.change({ href: event.currentTarget.value })}
                onKeyDown={onKeyDown}
              />
            </Label>
          ) : null}
          {error !== null ? (
            <p id={errorId} role="alert" className="text-destructive-foreground">
              {error}
            </p>
          ) : null}
          {gone ? (
            <p role="alert">
              {gt`This part was removed from the page while you had it open. Copy your text if you still need it.`}
            </p>
          ) : overtakenBy !== null ? (
            <div role="alert" className="flex flex-col items-start gap-1.5">
              <p className="wrap-anywhere">
                {gt`This changed on the page while you were typing. Your text is still here. The page now says:`}{" "}
                <q dir="auto" className="line-clamp-3">
                  {[overtakenBy.text, overtakenBy.href].filter(Boolean).join(" · ")}
                </q>
              </p>
              <div className="flex flex-wrap gap-2">
                <Button size="xs" disabled={saving} onClick={() => submit(true)}>
                  {gt`Use mine`}
                </Button>
                <Button size="xs" variant="outline" disabled={saving} onClick={editing.takePage}>
                  {gt`Use the page's`}
                </Button>
              </div>
            </div>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button size="xs" variant="ghost" disabled={saving} onClick={cancel}>
              {gt`Cancel`}
            </Button>
            <Button
              size="xs"
              type="submit"
              disabled={saving || !touched || gone || overtakenBy !== null}
            >
              {saving ? gt`Saving…` : gt({ context: "button: keep a text change" })`Save`}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
