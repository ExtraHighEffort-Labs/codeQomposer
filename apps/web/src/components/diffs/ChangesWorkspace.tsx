import { useGT } from "gt-react";
import { type CSSProperties, type ReactNode } from "react";
import type { FileDiffContentsLoader } from "@pierre/diffs";
import { fileBasename } from "@t3tools/shared/path";
import {
  ArrowRight,
  BookOpen,
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronsDownUp,
  ChevronsUpDown,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Compass,
  Copy,
  Eye,
  EyeOff,
  FileCode2,
  FileSearch,
  FlaskConical,
  Focus,
  Keyboard,
  MessageSquare,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Pin,
  RefreshCw,
  RotateCcw,
  Rows2,
  SlidersHorizontal,
  SquareCheck,
  WrapText,
  X,
  AlertTriangle,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  DropdownMenuCheckboxItem,
} from "../ui/menu";
import { DiffFilePathCopyButton } from "../DiffFilePathCopyButton";
import { ChangesNavigator } from "./ChangesNavigator";
import { ChangesDialogs } from "./ChangesDialogs";
import { ChangesWalkthrough } from "./ChangesWalkthrough";
import { Tool } from "./ChangesShared";
import type { ChangesReview } from "./useChangesReview";
import { canMark, type ReviewEntry, type reviewChecks } from "./changesReview.logic";

interface Props {
  loading: boolean;
  messages: ReactNode;
  c: ChangesReview;
  title: string;
  scope: string;
  checks: ReturnType<typeof reviewChecks>;
  comparison: ReactNode;
  children: ReactNode;
  loadFiles: FileDiffContentsLoader | undefined;
  allFolded: boolean;
  fold: () => void;
  refresh: (() => void) | undefined;
  refreshing: boolean;
}
function Progress({ c, scope, title, refresh, refreshing }: Props) {
  const gt = useGT();
  const { all, read, pins, finished } = c;
  const label = finished ? gt`Reviewed` : pins.notes.length ? gt`Review pins` : gt`Finish review`;
  return (
    <div className="cr-progress">
      <div className="cr-row">
        <span>
          {c.options.incomplete
            ? gt`${{ read }} of ${{ total: all.length }} listed reviewed`
            : gt`${{ read }} of ${{ total: all.length }} reviewed`}
        </span>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<button type="button" className="cr-icon" aria-label={gt`Review options`} />}
          >
            <MoreHorizontal size={16} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={c.unread}>
              <SquareCheck />
              {gt`Review next file`}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => c.show("overview")}>
              <BookOpen />
              {gt`Overview`}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => c.tree("pins")}>
              <Pin />
              {gt`Review pins`}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {refresh && (
              <DropdownMenuItem disabled={refreshing} onClick={() => refresh()}>
                <RefreshCw />
                {gt`Refresh diff`}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              onClick={() => {
                void c.copy(
                  [
                    title,
                    scope,
                    ...all.map(
                      (f) =>
                        (f.reviewed ? "✓ " : "") + f.path + " +" + f.additions + " −" + f.deletions,
                    ),
                    ...pins.notes.map((p) => p.filePath + " " + p.rangeLabel + " · " + p.text),
                  ].join("\n"),
                );
              }}
            >
              <Copy />
              {gt`Copy review summary`}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => c.show("reset")}>
              <RotateCcw />
              {gt`Reset review…`}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div
        className="cr-segments"
        role="progressbar"
        aria-label={gt`Files reviewed`}
        aria-valuemax={all.length || 1}
        aria-valuenow={read}
        aria-valuemin={0}
      >
        {all.length <= 40 ? (
          all.map((f) => <i key={f.key} className={f.reviewed ? "cr-filled" : undefined} />)
        ) : (
          <progress value={read} max={all.length} />
        )}
      </div>
      <button
        className={"cr-ink cr-finish" + (finished ? " cr-final" : "")}
        type="button"
        onClick={() => c.show("finish")}
        aria-label={label}
      >
        {finished ? <CheckCheck size={16} /> : pins.notes.length ? <Pin size={15} /> : null}
        <span>{label}</span>
        {!finished && (pins.notes.length ? <b>{pins.notes.length}</b> : <ArrowRight size={15} />)}
      </button>
    </div>
  );
}
function Toolbar({ c, allFolded, fold, refresh, refreshing, checks }: Props) {
  const gt = useGT();
  const { options: o, treeVisible, narrow, split } = c;
  const passed = checks.filter((x) => x.passed).length;
  const foldLabel = allFolded ? gt`Expand all files` : gt`Collapse all files`;
  const Collapse = allFolded ? ChevronsUpDown : ChevronsDownUp;
  const filtered = o.hideTests || o.ignoreWhitespace || c.hideReviewed;
  return (
    <div className="cr-toolstrip cr-row">
      <Tool
        icon={treeVisible ? PanelLeftClose : PanelLeftOpen}
        label={treeVisible ? gt`Hide file tree` : gt`Show file tree`}
        aria-expanded={treeVisible || (narrow && c.drawer)}
        aria-haspopup={narrow ? "dialog" : undefined}
        onClick={c.toggleTree}
        className="cr-tree-toggle"
      >
        {narrow || !treeVisible ? <span>{gt`Files`}</span> : null}
      </Tool>
      <Tool
        icon={BookOpen}
        label={gt`Change overview`}
        onClick={() => c.show("overview")}
        className="cr-overview"
      >
        <span>{gt`Overview`}</span>
      </Tool>
      {!!c.stops.length && (
        <Tool
          icon={Compass}
          label={c.guide ? gt`Leave walkthrough` : gt`Start walkthrough`}
          active={!!c.guide}
          onClick={() => c.goGuide(c.guide ? null : 0)}
          className="cr-walk-launch"
        >
          <span>{gt`Walkthrough`}</span>
        </Tool>
      )}
      {!!checks.length && (
        <button
          type="button"
          className={"cr-checks " + (passed === checks.length ? "" : "cr-bad")}
          aria-label={gt`View checks`}
          onClick={() => c.show("checks")}
        >
          {passed === checks.length ? <CheckCircle2 size={15} /> : <AlertTriangle size={14} />}
          <span>
            {passed === checks.length
              ? gt`${{ count: passed }} passed`
              : gt`${{ passed }}/${{ total: checks.length }} passed`}
          </span>
        </button>
      )}
      <span className="cr-end" />
      <div className="cr-segment" aria-label={gt`Diff layout`} role="group">
        <Tool
          icon={Columns2}
          label={gt`Split diff view`}
          onClick={() => c.layout(true)}
          active={split}
        >
          <span>{gt({ context: "diff layout" })`Split`}</span>
        </Tool>
        <Tool
          icon={Rows2}
          label={gt`Stacked diff view`}
          onClick={() => c.layout(false)}
          active={!split}
        >
          <span>{gt`Unified`}</span>
        </Tool>
      </div>
      <Tool
        icon={WrapText}
        className="cr-wrap-button"
        label={o.wrap ? gt`Disable diff line wrapping` : gt`Enable diff line wrapping`}
        active={o.wrap}
        onClick={() => o.onWrap(!o.wrap)}
      />
      <Tool
        icon={Collapse}
        label={foldLabel}
        onClick={fold}
        className="cr-fold-button"
        disabled={!c.reading.length}
      />
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <button
              className={"cr-icon cr-config" + (filtered ? " cr-filtered" : "")}
              type="button"
              aria-label={gt`Diff options`}
            />
          }
        >
          <SlidersHorizontal size={16} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuCheckboxItem
            checked={c.showAll}
            onCheckedChange={c.setShowAll}
            disabled={!!c.guide}
          >
            <Rows2 />
            {gt`Show all diffs together`}
          </DropdownMenuCheckboxItem>
          <DropdownMenuCheckboxItem checked={o.wrap} onCheckedChange={o.onWrap}>
            <WrapText />
            {gt`Wrap lines`}
          </DropdownMenuCheckboxItem>
          <DropdownMenuCheckboxItem
            checked={o.ignoreWhitespace}
            onCheckedChange={c.toggleWhitespace}
          >
            <EyeOff />
            {gt`Hide whitespace changes`}
          </DropdownMenuCheckboxItem>
          <DropdownMenuCheckboxItem checked={!o.hideTests} onCheckedChange={c.toggleTests}>
            <FlaskConical />
            {gt`Show test files`}
          </DropdownMenuCheckboxItem>
          <DropdownMenuCheckboxItem checked={!c.hideReviewed} onCheckedChange={c.toggleReviewed}>
            <Eye />
            {gt`Show reviewed files`}
          </DropdownMenuCheckboxItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={fold} disabled={!c.reading.length}>
            <Collapse />
            {foldLabel}
          </DropdownMenuItem>
          {refresh && (
            <DropdownMenuItem onClick={() => refresh()} disabled={refreshing}>
              <RefreshCw />
              {refreshing ? gt`Refreshing diff` : gt`Refresh diff`}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onClick={() => c.show("keys")}>
            <Keyboard />
            {gt`Keyboard shortcuts`}
          </DropdownMenuItem>
          {narrow && (
            <DropdownMenuItem onClick={() => c.show("reset")}>
              <RotateCcw />
              {gt`Reset review…`}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {narrow && (
        <button
          type="button"
          className="cr-mobile-pins"
          onClick={() => c.tree("pins")}
          aria-label={gt`Review pins`}
        >
          <Pin size={15} />
          {c.pins.notes.length || null}
        </button>
      )}
    </div>
  );
}
export function ChangesFileActions({
  c,
  file,
  patch,
  workspaceRoot,
}: {
  c: ChangesReview;
  file: ReviewEntry;
  patch: string | null | undefined;
  workspaceRoot: string | undefined;
}) {
  const gt = useGT();
  const path = file.path;
  // Only tool calls hide whitespace locally. Git and checkpoints omit those edits at the source.
  const filtered = c.options.ignoreWhitespace && c.options.selection.kind !== "tool-call";
  const canCopy =
    !!patch && !filtered && !file.pending && !file.unavailable && !c.options.incomplete;
  const pins = c.here.filter((n) => n.fileKey === file.key);
  return (
    <div className="cr-file-actions">
      {!!pins.length && (
        <button
          type="button"
          className="cr-pin-count"
          aria-label={gt`Review pins`}
          onClick={() => {
            if (pins[0]) c.openPin(pins[0]);
          }}
        >
          <Pin size={13} />
          {pins.length}
        </button>
      )}
      <span data-diff-copy-path>
        <DiffFilePathCopyButton filePath={path} workspaceRoot={workspaceRoot} />
      </span>
      <button
        type="button"
        className={"cr-done" + (file.reviewed ? " is-done" : "")}
        disabled={!file.reviewed && !canMark(file)}
        onClick={() => c.mark(file)}
        aria-label={file.reviewed ? gt`Unmark ${{ path }}` : gt`Mark ${{ path }} reviewed`}
        aria-pressed={file.reviewed}
      >
        <span className="cr-checkbox">{file.reviewed && <Check strokeWidth={3} size={12} />}</span>
        <span>{file.reviewed ? gt`Reviewed` : gt`Mark reviewed`}</span>
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              className="cr-icon"
              aria-label={gt`Actions for ${{ file: fileBasename(path) }}`}
            />
          }
        >
          <MoreHorizontal size={17} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => c.ask(file)}>
            <MessageSquare />
            {gt`Ask about file`}
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => {
              void c.copy(path);
            }}
          >
            <Copy />
            {gt`Copy file path`}
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!canCopy}
            onClick={() => {
              if (canCopy) void c.copy(patch);
            }}
          >
            <Copy />
            {canCopy
              ? gt`Copy changes`
              : patch === null
                ? gt`Copy changes (binary data unavailable)`
                : filtered
                  ? gt`Show whitespace changes to copy`
                  : gt`Copy changes (full patch unavailable)`}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => c.focusFile(file)}>
            <Focus />
            {c.focus ? gt`Show all files` : gt`Focus this file`}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={file.pending} onClick={() => c.show({ file })}>
            <FileCode2 />
            {gt`View file contents`}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

export function ChangesWorkspace(props: Props) {
  const { c, title, scope, comparison, children, checks, loadFiles } = props;
  const gt = useGT();
  const { all, visible, active, read, narrow, pins, attachRoot } = c;
  const draft = pins.draft;
  return (
    <div
      ref={attachRoot}
      className="cr-root"
      data-inline-changes={c.options.workspace || undefined}
      data-narrow={narrow}
      style={{ "--cr-width": c.treeWidth + "px" } as CSSProperties}
    >
      <section className="cr-hero">
        {comparison}
        {(all.length > 0 || pins.notes.length > 0) && <Progress {...props} />}
      </section>
      {props.messages}
      <div className="cr-main">
        {(c.treeVisible || (narrow && c.drawer)) && (
          <ChangesNavigator
            loading={props.loading}
            files={visible}
            active={active?.key ?? null}
            pins={pins.notes}
            tab={c.tab}
            narrow={narrow}
            width={c.treeWidth}
            maxWidth={c.maxWidth}
            group={c.group}
            query={c.query}
            search={c.search}
            hideReviewed={c.hideReviewed}
            onSelect={(key) => c.jump(key)}
            onTab={c.tree}
            onPin={c.openPin}
            onDelete={pins.remove}
            onReview={() => c.show("finish")}
            onWidth={c.setWidth}
            onGroup={c.setGroup}
            onQuery={c.onQuery}
            onSearch={c.find}
            onHideReviewed={c.toggleReviewed}
            onClear={c.clear}
            onClose={c.closeTree}
            onKeys={() => c.show("keys")}
          />
        )}
        <section className="cr-reading">
          <Toolbar {...props} />
          {draft && !c.reading.some((file) => file.key === draft.fileKey) && (
            <div className="cr-filterbar cr-row">
              <span>{gt`Unfinished comment · ${{ file: fileBasename(draft.filePath) }}`}</span>
              {c.byKey.has(draft.fileKey) && (
                <button
                  className="cr-btn cr-end"
                  type="button"
                  onClick={() => c.jump(draft.fileKey, draft.selection)}
                >
                  {gt`Resume`}
                </button>
              )}
              <button className="cr-btn" type="button" onClick={pins.cancel}>
                {gt`Discard comment`}
              </button>
            </div>
          )}
          {!props.loading &&
            c.options.resolved &&
            !c.options.incomplete &&
            !c.options.stale &&
            c.progress.active &&
            !c.byKey.has(c.progress.active) && (
              <div className="cr-info-bar cr-row" role="status">
                <span>{gt`The selected file is no longer in this comparison.`}</span>
                <button
                  type="button"
                  className="cr-btn cr-end"
                  onClick={() => c.update({ active: active?.key ?? null })}
                >
                  {gt`Dismiss`}
                </button>
              </div>
            )}
          {c.guide && <ChangesWalkthrough c={c} />}
          {c.filterActive && !props.loading && (
            <div className="cr-filterbar cr-row">
              <span>
                {c.focus && active
                  ? gt`Focused on ${{ file: fileBasename(active.path) }}`
                  : gt`${{ shown: visible.length }} of ${{ total: all.length }} files shown`}
              </span>
              <button className="cr-end cr-btn" type="button" onClick={c.clear}>
                {c.focus ? gt`Show all files` : gt`Clear filters`}
                <X size={13} />
              </button>
            </div>
          )}
          <div className="cr-body flex flex-col" role="region" aria-label={gt`File diffs`}>
            {active && !c.showAll && !props.loading && !c.options.stale && (
              <ActivePatchStatus c={c} file={active} />
            )}
            {all.length && !c.reading.length ? (
              <div className="cr-no-data">
                <FileSearch size={24} />
                <h2>{c.complete ? gt`Every file reviewed` : gt`No matching files`}</h2>
                <button className="cr-ink" type="button" onClick={c.clear}>
                  {gt`Show all files`}
                </button>
              </div>
            ) : (
              children
            )}
          </div>
          {(narrow || (!c.treeVisible && visible.length > 1)) &&
            (all.length > 0 || pins.notes.length > 0) && (
              <footer className="cr-mini-nav cr-row">
                <Tool
                  icon={ChevronLeft}
                  label={gt`Previous file`}
                  disabled={active === visible[0]}
                  onClick={() => c.nextFile(-1)}
                />
                <button onClick={() => c.tree("files")} type="button" className="cr-mini-file">
                  {active ? fileBasename(active.path) : gt`Files`}
                </button>
                <Tool
                  icon={ChevronRight}
                  label={gt`Next file`}
                  disabled={active === visible.at(-1)}
                  onClick={() => c.nextFile(1)}
                />
                <button className="cr-ink cr-end" type="button" onClick={() => c.show("finish")}>
                  <span>{pins.notes.length ? gt`Review pins` : gt`Review`}</span>
                  <b>{pins.notes.length || read + "/" + all.length}</b>
                </button>
              </footer>
            )}
        </section>
      </div>
      {c.modal && (
        <ChangesDialogs c={c} title={title} scope={scope} checks={checks} loadFiles={loadFiles} />
      )}
      {c.notice && !c.modal && (
        <div role="status" className="cr-notice">
          {c.notice.message}
          {c.notice.undo && (
            <button
              type="button"
              onClick={() => {
                c.notice?.undo?.();
                c.dismissNotice();
              }}
            >
              {gt`Undo`}
            </button>
          )}
          <button type="button" aria-label={gt`Dismiss notification`} onClick={c.dismissNotice}>
            <X size={13} />
          </button>
        </div>
      )}
    </div>
  );
}

function ActivePatchStatus({ c, file }: { c: ChangesReview; file: ReviewEntry }) {
  const gt = useGT();
  const state = c.options.fileStates.get(file.path);
  if (state?.stale)
    return (
      <p className="cr-info-bar" role="status">
        {gt`The file no longer matches this comparison. Refresh the diff to update the list.`}
      </p>
    );
  if (state?.error) {
    return (
      <p className="cr-info-bar" role="alert">
        {file.pending
          ? gt`Could not load this file. Retry from the file header.`
          : gt`Could not refresh this file. The displayed patch may be out of date.`}
      </p>
    );
  }
  if (state?.truncated)
    return (
      <p className="cr-info-bar" role="status">
        {gt`This file is too large to show in full. Counts include all changes.`}
      </p>
    );
  if (state?.refreshing || (file.pending && !file.unavailable)) {
    return (
      <p className="cr-info-bar" role="status">
        {gt`Patch pending · ${{ path: file.path }}`}
      </p>
    );
  }
  return null;
}
