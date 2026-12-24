import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ArrowRightIcon, CombineIcon, PencilIcon, PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { usePreviewVersionImage } from "../preview/usePreviewVersions";
import { Button } from "../ui/button";
import { combinationParts, selectedParts, type Comparison } from "./modelComparison.logic";
import type { ComparisonPin, ComparisonRow } from "./modelComparisonTypes";
import { cropOrigin, pinFrame } from "./ModelCombinationDraft.logic";
import "./ModelCombinationDraft.css";

interface Props {
  group: Comparison;
  rows: readonly ComparisonRow[];
  prompt: string;
  pins: readonly ComparisonPin[];
  selectedPin: string | null;
  onChangePins: (pins: readonly ComparisonPin[]) => void;
  onSelectPin: (id: string) => void;
  onClose: () => void;
  onOpened: () => void;
}

function Crop({ row, pin }: { row: ComparisonRow; pin: ComparisonPin }) {
  const gt = useGT();
  const id = pinFrame(pin, row.version);
  const image = usePreviewVersionImage(row.ref, id);
  if (!id || !image.src)
    return (
      <span
        data-cq-combine-crop=""
        role="img"
        aria-label={id && image.loading ? gt`Loading preview` : gt`Preview unavailable`}
      >
        …
      </span>
    );
  const width = Math.min(320, pin.width, pin.height * 1.6);
  const height = width / 1.6;
  const x = cropOrigin(pin.x, pin.width, width);
  const y = cropOrigin(pin.y, pin.height, height);
  return (
    <svg aria-hidden data-cq-combine-crop="" viewBox={[x, y, width, height].join(" ")}>
      <image href={image.src} width={pin.width} height={pin.height} preserveAspectRatio="none" />
    </svg>
  );
}

function focusNote(input: HTMLTextAreaElement | null) {
  input?.focus();
}

export function ModelCombinationDraft({
  group,
  rows,
  prompt,
  pins,
  selectedPin,
  onChangePins,
  onSelectPin,
  onClose,
  onOpened,
}: Props) {
  const gt = useGT();
  const newThread = useNewThreadHandler();
  const [message, setMessage] = useState(prompt);
  const [answers, setAnswers] = useState(new Set<ThreadId>());
  const [files, setFiles] = useState(new Map<string, ThreadId>());
  const [expanded, setExpanded] = useState(false);
  const [review, setReview] = useState<{ source: string; text: string } | null>(null);
  const [previous, setPrevious] = useState<typeof review>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const sources = rows.map(({ label, shell, result, run }) => ({
    id: run.threadId,
    label,
    location: shell?.worktreePath ?? null,
    answer: result?.status === "completed" ? result.answer : "",
    files: result?.status === "completed" ? result.files.map((file) => file.path) : [],
  }));
  const choices = combinationParts(sources);
  const selection = new Map<string, number>();
  const replies = new Set<number>();
  const chips: { key: string; label: string; remove: () => void }[] = [];
  function chooseFile(path: string, id?: ThreadId) {
    const next = new Map(files);
    if (id) next.set(path, id);
    else next.delete(path);
    setFiles(next);
  }
  function toggleAnswer(id: ThreadId) {
    const next = new Set(answers);
    if (!next.delete(id)) next.add(id);
    setAnswers(next);
  }
  sources.forEach((source, index) => {
    if (source.answer && answers.has(source.id)) {
      replies.add(index);
      chips.push({
        key: JSON.stringify([source.id]),
        label: gt`${{ model: source.label }} reply`,
        remove: () => toggleAnswer(source.id),
      });
    }
    if (!source.location) return;
    for (const path of new Set(source.files)) {
      if (files.get(path) !== source.id) continue;
      selection.set(path, index);
      chips.push({
        key: JSON.stringify([source.id, path]),
        label: path + " · " + source.label,
        remove: () => chooseFile(path),
      });
    }
  });
  const notes = pins.map((pin, index) => {
    const row = rows.find((item) => item.run.threadId === pin.threadId);
    const location = row?.shell?.worktreePath;
    return [
      `#${index + 1} · ${row?.label ?? pin.threadId} · v${pin.version} · ${pin.width}×${pin.height} · (${Math.round(pin.x * pin.width)}, ${Math.round(pin.y * pin.height)})`,
      location,
      pin.note.trim(),
    ]
      .filter(Boolean)
      .join("\n");
  });
  const source = [message, ...notes, ...selectedParts(sources, selection, replies)]
    .filter(Boolean)
    .join("\n\n");
  const changed = review !== null && source !== review.source;
  const blank = pins.some((pin) => !pin.note.trim());
  async function open() {
    if (!review?.text.trim() || changed || busy) return;
    setBusy(true);
    const opened = await newThread(scopeProjectRef(group.environmentId, group.projectId), {
      branch: group.branch,
      envMode: "worktree",
      startFromOrigin: group.startFromOrigin,
      prompt: review.text,
      fresh: true,
    }).catch(() => null);
    if (opened?.promptSeeded) onOpened();
    else {
      setBusy(false);
      setFailed(true);
    }
  }
  return (
    <section data-cq-combine="" aria-label={gt`Combine parts`}>
      <header>
        <CombineIcon aria-hidden size={14} />
        <strong>{review ? gt`Review draft` : gt`Combine parts`}</strong>
        <span>
          {gt`Pins ${{ pins: String(pins.length) }} · Versions ${{
            versions: String(
              new Set(pins.map((pin) => JSON.stringify([pin.threadId, pin.versionId]))).size,
            ),
          }}`}
        </span>
        <b>
          <PencilIcon aria-hidden size={11} />
          {gt`Unsent`}
        </b>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          disabled={busy}
          aria-label={gt`Close draft`}
          onClick={onClose}
        >
          <XIcon aria-hidden />
        </Button>
      </header>
      <div data-cq-combine-body="">
        {review ? (
          <>
            <textarea
              rows={8}
              aria-label={gt`Combined prompt`}
              value={review.text}
              disabled={busy}
              onChange={(event) => setReview({ ...review, text: event.target.value })}
            />
            <p>{gt`Opens an unsent draft in a new worktree. Originals stay intact.`}</p>
            {changed && (
              <p role="alert">{gt`Parts changed. Review the updated selection before opening.`}</p>
            )}
            {failed && (
              <p role="alert">{gt`Could not open a new draft. Your prompt is still here.`}</p>
            )}
          </>
        ) : (
          <>
            {pins.map((pin, index) => {
              const row = rows.find((item) => item.run.threadId === pin.threadId);
              const number = String(index + 1);
              return (
                <div key={pin.id} data-model-note={pin.id} data-selected={pin.id === selectedPin}>
                  <button
                    type="button"
                    aria-label={gt`Show pin ${{ number }}`}
                    onClick={() => onSelectPin(pin.id)}
                  >
                    <b>{number}</b>
                    {row && <Crop row={row} pin={pin} />}
                  </button>
                  <label>
                    <span>
                      {row?.label ?? pin.threadId} <code>v{pin.version}</code>
                    </span>
                    <textarea
                      ref={pin.id === selectedPin ? focusNote : undefined}
                      rows={1}
                      aria-label={gt`Note for pin ${{ number }}`}
                      placeholder={gt`What should stay?`}
                      value={pin.note}
                      onFocus={() => onSelectPin(pin.id)}
                      onChange={(event) =>
                        onChangePins(
                          pins.map((item) =>
                            item.id === pin.id ? { ...item, note: event.target.value } : item,
                          ),
                        )
                      }
                    />
                  </label>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={gt`Remove pin ${{ number }}`}
                    onClick={() => onChangePins(pins.filter((item) => item.id !== pin.id))}
                  >
                    <XIcon aria-hidden />
                  </Button>
                </div>
              );
            })}
            <div data-cq-combine-parts="">
              {chips.map((chip) => (
                <button
                  key={chip.key}
                  type="button"
                  aria-label={gt`Remove ${{ part: chip.label }}`}

                  onClick={chip.remove}
                >
                  <span>{chip.label}</span>
                  <XIcon size={12} aria-hidden />
                </button>
              ))}
              <Button
                type="button"
                variant="outline"
                size="xs"
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
              >
                <PlusIcon aria-hidden />
                {gt`Reply or file`}
              </Button>
            </div>
            {expanded && (
              <div data-cq-combine-choices="">
                {sources.map((source) =>
                  source.answer ? (
                    <label key={source.id}>
                      <input
                        type="checkbox"
                        checked={answers.has(source.id)}
                        onChange={() => toggleAnswer(source.id)}
                      />
                      {gt`Include reply from ${{ model: source.label }}`}
                    </label>
                  ) : null,
                )}
                {choices.map(({ path, choices: indices }) => (
                  <label key={path}>
                    <code>{path}</code>
                    <select
                      value={selection.get(path) ?? ""}
                      onChange={(event) =>
                        chooseFile(
                          path,
                          event.target.value === ""
                            ? undefined
                            : sources[Number(event.target.value)]?.id,
                        )
                      }
                    >
                      <option value="">{gt`Leave out`}</option>
                      {indices.map((index) => (
                        <option key={index} value={index}>
                          {sources[index]?.label}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
                {!choices.length && !sources.some((source) => source.answer) && (
                  <p>{gt`No replies or files available yet.`}</p>
                )}
              </div>
            )}
            <textarea
              rows={2}
              aria-label={gt`Prompt`}
              placeholder={gt`Describe the combined result`}
              value={message}
              onChange={(event) => setMessage(event.target.value)}
            />
          </>
        )}
      </div>
      <footer>
        {review ? (
          <>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => {
                setPrevious(review);
                setReview(null);
              }}
            >
              {gt`Edit parts`}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={busy || changed || !review.text.trim()}
              onClick={() => void open()}
            >
              {gt`Open draft`}
              <ArrowRightIcon aria-hidden />
            </Button>
          </>
        ) : (
          <>
            <span>{blank ? gt`Add a note to each pin.` : gt`Originals kept`}</span>
            <Button
              type="button"
              size="sm"
              disabled={blank || !source.trim()}
              onClick={() => {
                setFailed(false);
                setReview(previous?.source === source ? previous : { source, text: source });
              }}
            >
              {gt`Review draft`}
              <ArrowRightIcon aria-hidden />
            </Button>
          </>
        )}
      </footer>
    </section>
  );
}
