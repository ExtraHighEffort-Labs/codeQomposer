import { useGT } from "gt-react";
import { ChevronRight, CornerDownLeft, History, Square } from "lucide-react";
import { useRef, useState, type RefObject } from "react";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { toastManager } from "../ui/toast";

export function TerminalPrompt({
  disabled,
  running,
  history,
  save,
  onRun,
  interrupt,
  clear,
  input,
}: {
  disabled: boolean;
  running: boolean;
  history: readonly string[];
  save: (value: string) => void;
  onRun: (value: string) => boolean;
  interrupt?: (() => void) | undefined;
  clear?: (() => void) | undefined;
  input?: RefObject<HTMLInputElement | null> | undefined;
}) {
  const gt = useGT();
  const local = useRef<HTMLInputElement>(null);
  const field = input ?? local;
  const [draft, setDraft] = useState("");
  const [index, setIndex] = useState(-1);
  const [query, search] = useState<string | null>(null);
  const locked = disabled || running;
  const value = history[index] ?? draft;
  const choose = (v: string) => {
    setDraft(v);
    setIndex(-1);
  };
  const suggestion =
    !locked && value && index === -1
      ? history.find((cmd) => cmd.startsWith(value) && cmd !== value)
      : null;
  const choices =
    query !== null ? history.filter((cmd) => cmd.toLowerCase().includes(query.toLowerCase())) : [];
  return (
    <form
      className="cq-term-prompt"
      onSubmit={(event) => {
        event.preventDefault();
        if (
          locked ||
          !value.trim() ||
          (event.nativeEvent instanceof KeyboardEvent && event.nativeEvent.isComposing)
        )
          return;
        if (!onRun(value)) return;
        save(value);
        choose("");
      }}
    >
      <ChevronRight aria-hidden />
      <input
        ref={field}
        aria-label={gt`Enter a command`}
        placeholder={running ? gt`Running…` : gt`Enter a command…`}
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        value={value}
        disabled={locked}
        onPaste={(event) => {
          if (/[\r\n]/.test(event.clipboardData.getData("text"))) {
            event.preventDefault();
            toastManager.add({ type: "info", title: gt`Enter one command at a time.` });
          }
        }}
        onChange={(event) =>
          choose(
            Array.from(event.target.value)
              .filter((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127)
              .join(""),
          )
        }
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            setIndex(
              Math.max(
                -1,
                Math.min(history.length - 1, index + (event.key === "ArrowUp" ? 1 : -1)),
              ),
            );
          } else if (event.key === "Tab" && !event.shiftKey && suggestion) {
            event.preventDefault();
            choose(suggestion);
          } else if (event.key === "Escape" && value) {
            event.stopPropagation();
            choose("");
          } else if (event.ctrlKey && event.key === "l" && clear) {
            event.preventDefault();
            clear();
          } else if (
            event.ctrlKey &&
            event.key === "c" &&
            interrupt &&
            event.currentTarget.selectionStart === event.currentTarget.selectionEnd
          ) {
            event.preventDefault();
            interrupt();
            choose("");
          }
        }}
      />
      <button type="button" aria-label={gt`Command history`} onClick={() => search("")}>
        <History />
      </button>
      {running && interrupt ? (
        <button type="button" aria-label={gt`Stop command`} disabled={disabled} onClick={interrupt}>
          <Square />
        </button>
      ) : (
        <button type="submit" disabled={locked || !value.trim()} aria-label={gt`Run command`}>
          <CornerDownLeft />
        </button>
      )}
      {query !== null ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) search(null);
          }}
        >
          <DialogPopup finalFocus={field}>
            <div className="cq-term-dialog">
              <DialogTitle>{gt`Command history`}</DialogTitle>
              <input
                aria-label={gt`Search history`}
                placeholder={gt`Search history`}
                value={query}
                onChange={(e) => search(e.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    if (!locked && choices[0]) {
                      choose(choices[0]);
                      search(null);
                    }
                  }
                }}
              />
              {choices.length === 0 ? (
                <p>{history.length ? gt`No results` : gt`No commands yet`}</p>
              ) : null}
              {choices.map((cmd) => (
                <button
                  type="button"
                  key={cmd}
                  disabled={locked}
                  onClick={() => {
                    choose(cmd);
                    search(null);
                  }}
                >
                  <code>{cmd}</code>
                </button>
              ))}
            </div>
          </DialogPopup>
        </Dialog>
      ) : null}
    </form>
  );
}

export function TerminalOutputReader({
  output,
  onAdd,
  close,
}: {
  output: string;
  onAdd?: ((text: string) => void) | undefined;
  close: () => void;
}) {
  const gt = useGT();
  const field = useRef<HTMLTextAreaElement>(null);
  const [query, search] = useState("");
  const [selection, setSelection] = useState("");
  const [index, point] = useState(0);
  const [wrap, setWrap] = useState(true);
  const matches: number[] = [];
  if (query) {
    const text = output.toLowerCase(),
      needle = query.toLowerCase();
    let start = text.indexOf(needle);
    while (start >= 0) {
      matches.push(start);
      start = text.indexOf(needle, start + needle.length);
    }
  }
  const go = (value: string, start: number) => {
    const area = field.current;
    if (!area || !value) return;
    const pos = output.toLowerCase().indexOf(value.toLowerCase(), start);
    if (pos < 0) {
      area.setSelectionRange(0, 0);
      setSelection("");
      return;
    }
    area.setSelectionRange(pos, pos + value.length);
    setSelection(output.slice(pos, pos + value.length));
    const lineHeight = parseFloat(getComputedStyle(area).lineHeight);
    area.scrollTop = Math.max(
      0,
      (output.slice(0, pos).split("\n").length - 1) * lineHeight - area.clientHeight / 2,
    );
  };
  const move = (delta: number) => {
    if (!matches.length) return;
    const next = (index + delta + matches.length) % matches.length;
    point(next);
    go(query, matches[next]!);
  };
  return (
    <div className="cq-term-dialog">
      <DialogTitle>{gt`Find in output`}</DialogTitle>
      <div className="cq-term-line">
        <input
          type="search"
          aria-label={gt`Find in output`}
          placeholder={gt`Find in output`}
          value={query}
          onChange={(e) => {
            search(e.target.value);
            point(0);
            go(e.target.value, 0);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              move(e.shiftKey ? -1 : 1);
            }
          }}
        />
        <small role="status">
          {matches.length ? index + 1 : 0} / {matches.length}
        </small>
        <button
          type="button"
          disabled={!matches.length}
          onClick={() => move(-1)}
          aria-label={gt`Previous match`}
        >
          ↑
        </button>
        <button
          type="button"
          disabled={!matches.length}
          onClick={() => move(1)}
          aria-label={gt`Next match`}
        >
          ↓
        </button>
      </div>
      <textarea
        ref={field}
        readOnly
        aria-label={gt`Terminal output`}
        wrap={wrap ? "soft" : "off"}
        value={output}
        onSelect={(e) =>
          setSelection(output.slice(e.currentTarget.selectionStart, e.currentTarget.selectionEnd))
        }
      />
      <div className="cq-term-line">
        <button type="button" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
          {gt`Wrap lines`}
        </button>
        {onAdd ? (
          <button
            type="button"
            className="cq-term-primary"
            disabled={!selection.trim()}
            onClick={() => {
              onAdd(selection);
              close();
            }}
          >
            {gt`Add to chat`}
          </button>
        ) : null}
      </div>
    </div>
  );
}
