import type { FileDiffContentsLoader } from "@pierre/diffs";
import { fileBasename } from "@t3tools/shared/path";
import { useGT, useMessages } from "gt-react";
import {
  ArrowRight,
  CheckCheck,
  CheckCircle2,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Copy,
  Info,
  Lightbulb,
  MessageSquare,
  Pencil,
  Pin,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { ApproveButton, useCanApprove } from "../GitApprove";
import { FileMark, Numbers, Tool } from "./ChangesShared";
import { Observatory } from "./ChangesObservatory";
import { IncompleteNote, ReviewGaps } from "./ReviewGaps";
import { reviewStop, type reviewChecks, type ReviewEntry } from "./changesReview.logic";
import { formatReviewPinRange } from "./reviewPins";
import type { ChangesReview } from "./useChangesReview";

interface Props {
  c: ChangesReview;
  title: string;
  scope: string;
  checks: ReturnType<typeof reviewChecks>;
  loadFiles: FileDiffContentsLoader | undefined;
}

function Keys() {
  const gt = useGT();
  const shortcuts = [
    [gt`Find a file`, "/"],
    [gt`Previous file`, "K"],
    [gt`Next file`, "J"],
    [gt`Next unreviewed file`, "N"],
    [gt`Mark or unmark this file`, "R"],
    [gt`Focus current file`, "F"],
    [gt`Switch split / unified`, "D"],
    [gt`Wrap long lines`, "W"],
    [gt`Review pins`, "P"],
    [gt`Walkthrough`, "G"],
    [gt`Save pin`, "⌘/Ctrl Enter"],
    [gt`Keyboard shortcuts`, "?"],
    [gt`Close or go back`, "Esc"],
  ] as const;
  return (
    <div className="cr-keys">
      {shortcuts.map(([label, key]) => (
        <div key={key} className="cr-row">
          {label}
          <kbd className="cr-end">{key}</kbd>
        </div>
      ))}
    </div>
  );
}

function CheckList({ checks }: Pick<Props, "checks">) {
  const gt = useGT();
  if (!checks.length) return <p className="cr-lead">{gt`No checks recorded for this run.`}</p>;
  return (
    <>
      <p className="cr-lead">{gt`Checks from this conversation.`}</p>
      <div className="cr-check-list">
        {checks.map((check) => {
          const label = check.passed
            ? gt`Passed`
            : check.status === "running"
              ? gt`Running`
              : check.status === "pending" || check.status === "waiting" || check.status === "idle"
                ? gt`Pending`
                : check.status === "cancelled" || check.status === "interrupted"
                  ? gt`Stopped`
                  : gt`Needs attention`;
          return (
            <details key={check.id}>
              <summary>
                <span className={check.passed ? "cr-green" : "cr-alert"}>
                  {check.passed ? <CheckCircle2 size={18} /> : <AlertTriangle size={18} />}
                </span>
                <strong className="truncate" dir="auto">
                  {check.command}
                </strong>
                <span className="cr-end shrink-0">{label}</span>
                <ChevronDown size={14} />
              </summary>
              <pre>
                {check.command}
                {check.exit != null ? "\n" + gt`Exit code ${{ code: check.exit }}` : ""}
              </pre>
            </details>
          );
        })}
      </div>
    </>
  );
}

function Overview({ c }: { c: ChangesReview }) {
  const gt = useGT();
  const match = c.all.find((file) => reviewStop(file)?.kind === "empty");
  return (
    <>
      <Observatory
        focus={Math.max(
          0,
          c.all.findIndex((file) => file.key === c.active?.key),
        )}
        total={c.all.length}
        reviewed={c.read}
        complete={c.finished}
      />
      <p className="cr-lead">
        {gt`${{ read: c.read }} of ${{ total: c.all.length }} files reviewed`}
      </p>
      {match && (
        <button
          type="button"
          className="cr-risk"
          onClick={() => c.jump(match.key, reviewStop(match)?.range)}
        >
          <Lightbulb size={18} />
          <span>
            <b>{gt`Check the empty case`}</b>
            <small>{gt`What happens when the result count is zero?`}</small>
          </span>
          <ChevronRight size={15} />
        </button>
      )}
      <div className="cr-subhead">{gt`What changed`}</div>
      <div className="cr-overview-files">
        {c.all.map((file) => (
          <button type="button" key={file.key} onClick={() => c.jump(file.key)}>
            <FileMark name={file.path} />
            <span>
              <b dir="auto">{fileBasename(file.path)}</b>
              <small>
                {file.feature} · <bdi>{file.path}</bdi>
              </small>
            </span>
            <Numbers plus={file.additions} minus={file.deletions} />
            <ChevronRight size={14} />
          </button>
        ))}
      </div>
    </>
  );
}

function finishedText(
  gt: ReturnType<typeof useGT>,
  { approval, ignoreWhitespace }: ChangesReview["options"],
  canApprove: boolean,
) {
  if (!canApprove) return gt`Every file has been reviewed.`;
  if (approval === "part")
    return gt`Every file in this comparison has been reviewed. Approving can include changes it leaves out, so review all changes on the branch first.`;
  if (approval !== "full")
    return gt`Every file in ${{ repository: approval.repository }} has been reviewed. You can't approve it here, because approving works on the thread's own folder. Commit and push ${{ repository: approval.repository }} separately.`;
  return ignoreWhitespace
    ? gt`Every file has been reviewed, with whitespace changes hidden. Approving includes those too.`
    : gt`Every file has been reviewed. Approve the changes when you are ready.`;
}

function Finish({ c }: { c: ChangesReview }) {
  const gt = useGT(),
    messages = useMessages();
  const canApprove = useCanApprove();
  const { notes, draft } = c.pins;
  const left = c.all.filter((file) => !file.reviewed);
  return (
    <>
      <div className="cr-finish-count cr-row">
        <span>{gt`${{ read: c.read }} of ${{ total: c.all.length }} files reviewed`}</span>
        {c.complete ? (
          <CheckCircle2 size={18} className="cr-green cr-end" />
        ) : (
          left.length > 0 && (
            <button type="button" className="cr-btn cr-end" onClick={c.unread}>
              {gt`Next file`} <ArrowRight size={14} />
            </button>
          )
        )}
      </div>
      <div className="cr-segments">
        {c.all.length > 40 ? (
          <progress value={c.read} max={c.all.length} aria-label={gt`Files reviewed`} />
        ) : (
          c.all.map((file) => (
            <i key={file.key} className={file.reviewed ? "cr-filled" : undefined} />
          ))
        )}
      </div>
      {left.length > 0 && (
        <details className="cr-remain">
          <summary>
            {gt`Remaining files`} <small>{left.length}</small>
            <ChevronDown className="cr-end" size={15} />
          </summary>
          {left.map((file) => (
            <button type="button" key={file.key} onClick={() => c.jump(file.key)}>
              <FileMark name={file.path} />
              <span dir="auto">{file.path}</span>
              <ArrowRight className="cr-end" size={15} />
            </button>
          ))}
        </details>
      )}
      {c.finished ? <IncompleteNote c={c} /> : <ReviewGaps c={c} />}
      {notes.length > 0 ? (
        <>
          <div className="cr-subhead cr-row">
            <Pin size={14} />
            {gt`Draft feedback`}
            <span className="cr-end">{notes.length}</span>
          </div>
          <div className="cr-pins-preview">
            {notes.map((n, i) => (
              <div key={n.id}>
                <div className="cr-row">
                  <span className="cr-pin-num">{i + 1}</span>
                  <button type="button" className="cr-pin-file" onClick={() => c.openPin(n)}>
                    {fileBasename(n.filePath)}
                  </button>
                  <Tool
                    icon={Pencil}
                    className="cr-end"
                    label={gt`Edit pin ${{ number: i + 1 }}`}
                    disabled={!!draft && draft.id !== n.id}
                    onClick={() => c.openPin(n, true)}
                  />
                  <Tool
                    icon={Trash2}
                    label={gt`Delete pin ${{ number: i + 1 }}`}
                    onClick={() => c.pins.remove(n.id)}
                  />
                </div>
                <small>
                  {n.sectionTitle} · {formatReviewPinRange(n.selection, messages)}
                </small>
                <p dir="auto">{n.text}</p>
              </div>
            ))}
          </div>
        </>
      ) : (
        <p className="cr-lead">
          {c.finished
            ? finishedText(gt, c.options, canApprove)
            : c.complete
              ? gt`Every file has been reviewed.`
              : gt`Pin feedback from a line number, or mark files as you review them.`}
        </p>
      )}
      {draft && (
        <button
          type="button"
          className="cr-risk"
          onClick={() => c.jump(draft.fileKey, draft.selection)}
        >
          <Pencil size={16} />
          <span>
            <b>{gt`Unfinished comment`}</b>
            <small>{gt`Save or cancel your comment first.`}</small>
          </span>
          <ArrowRight size={14} />
        </button>
      )}
      <div className="cr-local">
        <Info size={14} />
        <span>
          {notes.length
            ? gt`Pins go into your chat draft. Nothing is sent to the repository host.`
            : gt`Review progress is kept on this device. A file that changes needs a new look.`}
        </span>
      </div>
    </>
  );
}

function FileContents({
  c,
  file,
  loadFiles,
}: {
  c: ChangesReview;
  file: ReviewEntry;
  loadFiles: Props["loadFiles"];
}) {
  const gt = useGT();
  const { diff } = file;
  const [before, setBefore] = useState(diff.type === "deleted");
  const [loaded, setLoaded] = useState<
    Awaited<ReturnType<FileDiffContentsLoader>> | null | "error"
  >(null);
  const [limit, setLimit] = useState(1500);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read both revisions only while this file dialog is open
  useEffect(() => {
    if (!loadFiles || file.pending) return;
    let live = true;
    void loadFiles(diff).then(
      (data) => {
        if (live) setLoaded(data);
      },
      () => {
        if (live) setLoaded("error");
      },
    );
    return () => {
      live = false;
    };
  }, [diff, loadFiles, file.pending]);
  const waiting = file.pending || Boolean(loadFiles && !loaded);
  const data = loaded && loaded !== "error" ? loaded : null;
  const contents = data
    ? before
      ? (data.oldFile?.contents ??
        (diff.type === "rename-pure" ? data.newFile?.contents : undefined))
      : data.newFile?.contents
    : undefined;
  const excerpt = contents === undefined;
  const blocks =
    contents !== undefined
      ? [{ start: 1, lines: contents.replace(/\r?\n$/, "").split(/\r?\n/, limit + 1) }]
      : diff.hunks
          .map((hunk) => {
            const offset = before ? hunk.deletionLineIndex : hunk.additionLineIndex;
            const source = before ? diff.deletionLines : diff.additionLines;
            const count = before ? hunk.deletionCount : hunk.additionCount;
            return {
              start: before ? hunk.deletionStart : hunk.additionStart,
              lines: source.slice(offset, offset + count).map((line) => line.replace(/\r?\n$/, "")),
            };
          })
          .filter((block) => block.lines.length);
  const text = contents ?? blocks.map((block) => block.lines.join("\n")).join("\n…\n");
  const visible: { n: number; line: string }[] = [];
  for (const block of blocks) {
    for (const [i, line] of block.lines.entries()) {
      if (visible.length === limit) break;
      visible.push({ n: block.start + i, line });
    }
    if (visible.length === limit) break;
  }
  const more = blocks.reduce((sum, block) => sum + block.lines.length, 0) > limit;
  return (
    <>
      <div className="cr-modal-body">
        <div className="cr-row cr-file-tools">
          <span className="cr-clip" dir="auto">
            {before ? (diff.prevName ?? file.path) : file.path}
          </span>
          <div className="cr-segment cr-end">
            <button
              type="button"
              className="cr-btn"
              aria-pressed={before}
              disabled={diff.type === "new"}
              onClick={() => setBefore(true)}
            >
              {gt`Before`}
            </button>
            <button
              type="button"
              className="cr-btn"
              aria-pressed={!before}
              disabled={diff.type === "deleted"}
              onClick={() => setBefore(false)}
            >
              {gt`After`}
            </button>
          </div>
        </div>
        {waiting ? (
          <p role="status">{gt`Loading file…`}</p>
        ) : (
          <>
            {excerpt && (
              <p className="cr-local mb-3">
                {loaded === "error"
                  ? gt`Full file unavailable. Showing patch excerpts.`
                  : gt`Patch excerpts only`}
              </p>
            )}
            {text ? (
              <pre dir="ltr" className="cr-contents">
                {visible.map(({ n, line }) => (
                  <div key={n}>
                    <span>{n}</span>
                    {line || " "}
                  </div>
                ))}
              </pre>
            ) : (
              <p>{gt`Empty content.`}</p>
            )}
            {more && (
              <button type="button" className="cr-btn" onClick={() => setLimit((n) => n + 1500)}>
                {gt`Show more`}
              </button>
            )}
          </>
        )}
      </div>
      <footer className="cr-modal-foot cr-row">
        <button
          className="cr-btn"
          type="button"
          disabled={waiting || !text}
          onClick={() => void c.copy(text)}
        >
          <Copy size={14} />
          {gt`Copy`}
        </button>
        <button
          type="button"
          className="cr-ink cr-end"
          onClick={() => {
            c.show(null);
            c.ask(file);
          }}
        >
          {gt`Ask about file`}
          <MessageSquare size={15} />
        </button>
      </footer>
    </>
  );
}

function Modal({
  c,
  title,
  scope,
  checks,
  loadFiles,
  modal,
}: Props & { modal: NonNullable<ChangesReview["modal"]> }) {
  const gt = useGT();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [priorNotice] = useState(c.notice);
  const file = typeof modal === "object" ? (c.byKey.get(modal.file.key) ?? modal.file) : null;
  const pins = c.pins.notes.length;
  const draft = !!c.pins.draft;
  const canApprove = useCanApprove();
  const { approval } = c.options;
  const label =
    typeof modal === "object"
      ? fileBasename(modal.file.path)
      : {
          overview: gt`Overview`,
          checks: gt`Checks`,
          finish: c.finished ? gt`Review complete` : pins ? gt`Review feedback` : gt`Finish review`,
          keys: gt`Keyboard shortcuts`,
          reset: gt`Reset review?`,
        }[modal];
  const close = () => c.show(null);
  const finish = () => {
    c.finish();
    titleRef.current?.focus();
  };
  const chat = () => {
    close();
    c.options.onChat();
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- let the native dialog manage focus, Escape and inertness
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node) return;
    node.showModal();
    return () => node.close();
  }, []);
  function copySummary() {
    const files = c.all.map(
      (f) => (f.reviewed ? "✓ " : "") + f.path + "  +" + f.additions + " −" + f.deletions,
    );
    void c.copy(
      [
        title + " · " + scope,
        gt`${{ read: c.read }} of ${{ total: c.all.length }} files reviewed`,
        ...files,
        ...c.pins.notes.map(
          (note) =>
            note.sectionTitle + " · " + note.filePath + " " + note.rangeLabel + " · " + note.text,
        ),
      ].join("\n"),
    );
  }
  let footer: ReactNode = (
    <button type="button" className="cr-ink cr-end" onClick={close}>
      {gt`Done`}
    </button>
  );
  if (modal === "overview")
    footer = (
      <>
        <button type="button" className="cr-btn" onClick={copySummary}>
          <Copy size={15} />
          {gt`Copy summary`}
        </button>
        <button
          type="button"
          className="cr-ink cr-end"
          onClick={c.stops.length ? () => c.goGuide(0) : close}
        >
          {c.stops.length ? gt`Start walkthrough` : gt`Review files`}
          <ArrowRight size={15} />
        </button>
      </>
    );
  if (modal === "checks")
    footer = (
      <>
        <button type="button" className="cr-btn" onClick={chat}>
          {gt`Open chat`}
        </button>
        {footer}
      </>
    );
  if (modal === "reset")
    footer = (
      <>
        <button type="button" className="cr-btn" onClick={close}>
          {gt`Cancel`}
        </button>
        <button type="button" className="cr-ink cr-end" onClick={c.reset}>
          {gt`Reset review`}
        </button>
      </>
    );
  if (modal === "finish")
    footer = (
      <>
        {c.finished ? (
          <button
            type="button"
            className="cr-btn"
            onClick={() => {
              c.update({ finished: false });
              close();
            }}
          >
            <RotateCcw size={15} />
            {gt`Reopen review`}
          </button>
        ) : c.read < c.all.length ? (
          <button type="button" className="cr-btn" disabled={draft} onClick={c.markAll}>
            <CheckCheck size={16} />
            {gt`Mark all reviewed`}
          </button>
        ) : c.complete && pins > 0 ? (
          <button type="button" className="cr-btn" disabled={draft} onClick={finish}>
            {gt`Finish locally`}
          </button>
        ) : (
          <button type="button" className="cr-btn" onClick={close}>
            {gt`Back`}
          </button>
        )}
        {pins > 0 ? (
          <button type="button" className="cr-ink cr-end" disabled={draft} onClick={c.stage}>
            {gt`Add to chat draft`}
            <ArrowRight size={15} />
          </button>
        ) : c.finished ? (
          canApprove && (approval === "full" || approval === "part") ? (
            <>
              <button type="button" className="cr-btn cr-end" onClick={chat}>
                {gt`Back to chat`}
              </button>
              {approval === "full" ? (
                <ApproveButton
                  showReason
                  render={<button type="button" className="cr-ink" />}
                  moreRender={<button type="button" className="cr-icon" />}
                  onStart={close}
                />
              ) : (
                <button type="button" className="cr-ink" onClick={c.options.onReviewAll}>
                  {gt`Review all changes`}
                  <ArrowRight size={15} />
                </button>
              )}
            </>
          ) : (
            <button type="button" className="cr-ink cr-end" onClick={chat}>
              {gt`Back to chat`}
              <ArrowRight size={15} />
            </button>
          )
        ) : c.complete ? (
          <button type="button" className="cr-ink cr-end" disabled={draft} onClick={finish}>
            {gt`Finish review`}
            <CheckCheck size={16} />
          </button>
        ) : (
          <button type="button" className="cr-ink cr-end" onClick={close}>
            {gt`Keep reviewing`}
          </button>
        )}
      </>
    );
  return (
    <dialog
      ref={dialog}
      aria-labelledby={heading}
      className={
        "cr-dialog cr-modal " +
        (file
          ? "cr-modal-file"
          : modal === "overview"
            ? "cr-modal-overview"
            : modal === "reset"
              ? "cr-modal-reset"
              : "")
      }
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const r = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < r.left ||
          event.clientX > r.right ||
          event.clientY < r.top ||
          event.clientY > r.bottom
        )
          close();
      }}
    >
      <div className="cr-modal-top">
        <div>
          <span className="cr-eyebrow">
            {title} · {scope}
          </span>
          <h2 id={heading} ref={titleRef} tabIndex={-1} className="outline-none">
            {label}
          </h2>
        </div>
        <Tool icon={X} label={gt`Close dialog`} onClick={close} />
      </div>
      {c.notice && c.notice !== priorNotice && (
        <div className="cr-row shrink-0 px-6 py-2 text-sm" role="status">
          <span className="min-w-0 truncate">{c.notice.message}</span>
          {c.notice.undo && (
            <button
              className="cr-btn cr-end"
              type="button"
              onClick={() => {
                c.notice?.undo?.();
                c.dismissNotice();
              }}
            >
              {gt`Undo`}
            </button>
          )}
        </div>
      )}
      {file ? (
        <FileContents key={file.version} file={file} c={c} loadFiles={loadFiles} />
      ) : (
        <>
          <div className="cr-modal-body">
            {modal === "overview" && <Overview c={c} />}
            {modal === "checks" && <CheckList checks={checks} />}
            {modal === "keys" && <Keys />}
            {modal === "finish" && <Finish c={c} />}
            {modal === "reset" && (
              <p className="cr-lead">
                {gt`Clear review progress and pins across this thread’s comparisons? Existing chat drafts and messages are kept.`}
              </p>
            )}
          </div>
          <footer className="cr-modal-foot cr-row">{footer}</footer>
        </>
      )}
    </dialog>
  );
}

export function ChangesDialogs(props: Props) {
  const { modal, options } = props.c;
  if (!modal || !options.visible) return null;
  return (
    <Modal key={typeof modal === "object" ? modal.file.key : modal} {...props} modal={modal} />
  );
}
