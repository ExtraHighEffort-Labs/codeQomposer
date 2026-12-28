import { useGT } from "gt-react";
import { PencilLineIcon, Trash2Icon } from "lucide-react";
import { useRef, useState } from "react";

import type { PreviewAnnotationNote } from "../../lib/previewAnnotationNotes";
import { textDirection } from "../../textDirection";
import { PIN_INK, pinColor } from "../preview/pinColors";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import type { AnnotationNoteActions } from "./annotationNotes";

/** The notes of one review, numbered like the pins on its picture. Read-only without `actions`. */
export function AnnotationNoteList({
  annotationId,
  notes,
  actions,
}: {
  annotationId: string;
  notes: readonly PreviewAnnotationNote[];
  actions: AnnotationNoteActions | undefined;
}) {
  const gt = useGT();
  const [editing, setEditing] = useState<{ id: string; original: string; text: string } | null>(
    null,
  );
  const [refocusId, setRefocusId] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const status = useRef<HTMLDivElement>(null);
  const [removed, setRemoved] = useState<{ id: string; undo: () => void; focus: boolean } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);

  const attempt = (change: () => void) => {
    try {
      change();
      setError(null);
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return false;
    }
  };
  // Every keystroke reaches the draft, so closing the popover or sending never loses an edit.
  const write = (note: { id: string; original: string }, text: string) =>
    attempt(() => actions?.edit(annotationId, note.id, text.trim() ? text : note.original));
  const finish = (id: string) => {
    setEditing(null);
    setRefocusId(id);
  };
  const remove = async (id: string, button: HTMLButtonElement) => {
    if (!actions || removing) return;
    // The draft removes the focused row before Undo mounts. Keep focus inside the popover
    // so its delayed focus restoration cannot take focus back from Undo.
    const anchor = status.current;
    if (button === button.ownerDocument.activeElement) anchor?.focus({ preventScroll: true });
    const stillHere = () => anchor !== null && anchor.ownerDocument.activeElement === anchor;
    setRemoving(true);
    setRemoved(null);
    try {
      const undo = await actions.remove(annotationId, id);
      setError(null);
      if (undo) setRemoved({ id, undo, focus: stillHere() });
    } catch (cause) {
      if (stillHere()) button.focus({ preventScroll: true });
      setError(cause instanceof Error ? cause.message : String(cause));
    }
    setRemoving(false);
  };

  return (
    <div>
      <ol className="divide-y divide-border/70">
        {notes.map((note) => (
          <li key={note.id} className="flex items-start gap-2 px-3 py-2 text-sm">
            <span
              aria-hidden
              className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full text-2xs font-bold"
              style={{ background: pinColor(note.number), color: PIN_INK }}
            >
              {note.number}
            </span>
            {editing?.id === note.id ? (
              <form
                className="min-w-0 flex-1 space-y-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  if (editing.text.trim() && write(editing, editing.text)) finish(note.id);
                }}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  if (write(editing, editing.original)) finish(note.id);
                }}
              >
                <Textarea
                  autoFocus
                  size="sm"
                  rows={2}
                  value={editing.text}
                  dir={textDirection(editing.text)}
                  disabled={actions?.disabled}
                  aria-label={gt`Note ${{ number: note.number }}`}
                  aria-description={gt`Enter to save, Shift+Enter for a new line.`}
                  onFocus={(event) => {
                    const end = event.currentTarget.value.length;
                    event.currentTarget.setSelectionRange(end, end);
                  }}
                  onChange={(event) => {
                    const text = event.currentTarget.value;
                    setEditing({ ...editing, text });
                    setRemoved(null);
                    write(editing, text);
                  }}
                  onKeyDown={(event) => {
                    if (
                      event.key !== "Enter" ||
                      event.shiftKey ||
                      event.nativeEvent.isComposing ||
                      event.keyCode === 229
                    )
                      return;
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }}
                />
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => write(editing, editing.original) && finish(note.id)}
                  >
                    {gt`Cancel`}
                  </Button>
                  <Button
                    type="submit"
                    size="xs"
                    disabled={actions?.disabled || !editing.text.trim()}
                  >
                    {gt({ context: "verb, saves the comment" })`Save`}
                  </Button>
                </div>
              </form>
            ) : (
              <>
                <p dir="auto" className="min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere">
                  <span className="sr-only">{gt`Note ${{ number: note.number }}`} </span>
                  {note.text}
                </p>
                {actions && (
                  <div className="-my-0.5 flex shrink-0 gap-1 pointer-coarse:gap-4">
                    <Button
                      autoFocus={refocusId === note.id}
                      variant="ghost-muted"
                      size="icon-xs"
                      disabled={actions.disabled}
                      aria-label={gt`Edit note ${{ number: note.number }}`}
                      onClick={() => {
                        setError(null);
                        setEditing({ id: note.id, original: note.text, text: note.text });
                      }}
                    >
                      <PencilLineIcon />
                    </Button>
                    <Button
                      variant="ghost-destructive"
                      size="icon-xs"
                      disabled={actions.disabled}
                      aria-label={gt`Remove note ${{ number: note.number }}`}
                      onClick={(event) => void remove(note.id, event.currentTarget)}
                    >
                      <Trash2Icon />
                    </Button>
                  </div>
                )}
              </>
            )}
          </li>
        ))}
      </ol>
      <div ref={status} role="status" tabIndex={-1} className="text-xs text-secondary-label">
        {removed && (
          <p className="flex items-center justify-between gap-2 border-t border-border/70 px-3 py-1.5">
            {gt`Note removed`}
            <Button
              autoFocus={removed.focus}
              variant="ghost"
              size="xs"
              onClick={() => {
                if (!attempt(removed.undo)) return;
                setRefocusId(removed.id);
                setRemoved(null);
              }}
            >
              {gt`Undo`}
            </Button>
          </p>
        )}
      </div>
      {error && (
        <p role="alert" className="border-t border-border/70 px-3 py-2 text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
