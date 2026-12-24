import type {
  EnvironmentId,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { formatDiffCount } from "@t3tools/client-runtime/diff-count";
import { turnItemDetailRevision } from "@t3tools/client-runtime/work-log/item-detail";
import type { FileDiffMetadata } from "@pierre/diffs";
import { FileDiff } from "@pierre/diffs/react";
import { T, useGT, useMessages } from "gt-react";

import type { ToolCallDiffTarget } from "../../diffPanelStore";
import { formatWorkspaceRelativePath } from "../../filePathDisplay";
import { useRenderedAppearance } from "../../hooks/useTheme";
import {
  buildFileDiffEntries,
  getDiffLineStat,
  getRenderablePatch,
  useDiffThemeName,
} from "../../lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "../../lib/syntaxHighlighting";
import { toolCallDiff } from "../../lib/toolCallDiff";
import { useTurnItemDetail } from "../../state/queries";
import { DiffWorkerPoolProvider } from "../DiffWorkerPoolProvider";
import { DIFF_VIEW_UNSAFE_CSS, StyledDiffCodeView } from "../diffs/StyledDiffCodeView";
import { Button } from "../ui/button";
import type { TurnItemSource } from "./timelineRowContext";
import { editPath, fileChangeInspectorPaths } from "./V2ItemInspector.logic";

type FileChange = Extract<OrchestrationV2TurnItem, { type: "file_change" }>;

/** Longer changes, and changes to several files, go to the virtualised viewer. */
const INLINE_LINE_LIMIT = 300;

/** The line fills of the conversation; `--mh-line-add` follows the chosen diff colours. */
const INLINE_DIFF_CSS = `
[data-diff] {
  --diffs-bg-context-override: var(--code-background);
}
[data-line-type="change-addition"]:not([data-selected-line]) {
  --diffs-line-bg: var(--mh-line-add) !important;
}
[data-line-type="change-deletion"]:not([data-selected-line]) {
  --diffs-line-bg: var(--mh-line-del) !important;
}
`;
const INLINE_UNSAFE_CSS = `${DIFF_VIEW_UNSAFE_CSS}\n${INLINE_DIFF_CSS}`;

function InlineDiffView({
  files,
  label,
}: {
  files: ReadonlyArray<FileDiffMetadata>;
  label: string;
}) {
  const resolvedTheme = useRenderedAppearance();
  const themeName = useDiffThemeName(resolvedTheme);
  const options = {
    diffStyle: "unified" as const,
    lineDiffType: "none" as const,
    overflow: "scroll" as const,
    theme: themeName,
    themeType: resolvedTheme,
    preferredHighlighter: PREFERRED_HIGHLIGHTER,
  };
  const only = files.length === 1 ? files[0] : undefined;
  if (only && only.unifiedLineCount <= INLINE_LINE_LIMIT) {
    return (
      // A scrolling region needs the keyboard.
      <div
        tabIndex={0}
        role="group"
        aria-label={label}
        className="mh-diff-inline-body diff-render-surface"
      >
        <DiffWorkerPoolProvider>
          <FileDiff
            fileDiff={only}
            options={{ ...options, disableFileHeader: true, unsafeCSS: INLINE_UNSAFE_CSS }}
          />
        </DiffWorkerPoolProvider>
      </div>
    );
  }
  return (
    <div className="mh-diff-inline-body" data-virtual="">
      <StyledDiffCodeView
        className="h-full min-h-0 overflow-auto"
        items={buildFileDiffEntries(files).map(({ fileDiff, fileKey, fileVersion }) => ({
          id: fileKey,
          type: "diff" as const,
          fileDiff,
          version: fileVersion,
        }))}
        options={{ ...options, disableFileHeader: only !== undefined, stickyHeaders: true }}
        unsafeCSSExtra={INLINE_DIFF_CSS}
      />
    </div>
  );
}

/** One recorded change, read where it happened. Its text is fetched when the row is opened. */
export function InlineToolDiff({
  item,
  projectedItem,
  environmentId,
  workspaceRoot,
  source,
  onOpenToolDiff,
}: {
  item: FileChange;
  projectedItem: OrchestrationV2ProjectedTurnItem;
  environmentId: EnvironmentId;
  workspaceRoot: string | undefined;
  source: TurnItemSource | undefined;
  onOpenToolDiff: ((target: ToolCallDiffTarget) => void) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const resolvedTheme = useRenderedAppearance();
  const target = {
    threadId: projectedItem.sourceThreadId,
    itemId: projectedItem.sourceItemId,
    revision: turnItemDetailRevision(item),
  };
  const path = formatWorkspaceRelativePath(item.fileName, workspaceRoot);
  // Only a finished edit recorded a change. A failed one keeps the provider's error in its place.
  const recorded = item.status === "completed";
  const detail = useTurnItemDetail(recorded ? { environmentId, ...target } : null, source?.detail);
  const fetched = detail.data?.item;
  const diff =
    fetched?.type === "file_change" ? toolCallDiff(fetched, workspaceRoot, messages) : null;
  const patch = getRenderablePatch(
    diff?.patch,
    `inline:${resolvedTheme}:${target.itemId}:${target.revision}`,
    undefined,
    messages,
  );
  const files = patch?.kind === "files" ? patch.files : [];
  const recordedFiles = item.changes?.length ?? 0;
  const omitted = files.length > 0 ? Math.max(0, recordedFiles - files.length) : 0;
  // What the provider counted; without that, the lines of a patch that is shown whole.
  const counts =
    item.additions !== undefined || item.deletions !== undefined
      ? { additions: item.additions, deletions: item.deletions }
      : files.length > 0 && omitted === 0 && diff?.truncated !== true
        ? getDiffLineStat(files)
        : null;
  const { filePath, lines } = fileChangeInspectorPaths(item, workspaceRoot);
  const onlyChange = recordedFiles === 1 ? item.changes?.[0] : undefined;
  // One file's diff already says what its line here would.
  const diffSaysChange =
    files.length === 1 &&
    onlyChange !== undefined &&
    !onlyChange.oldPath &&
    !onlyChange.fileType &&
    !onlyChange.mimeType;
  return (
    <div className="mh-diff-inline">
      <div className="mh-diff-inline-head">
        <span className="mh-diff-inline-path">
          {filePath ?? editPath(item.fileName, workspaceRoot)}
        </span>
        {counts ? (
          <span
            className="mh-diff-inline-stat"
            role="group"
            aria-label={gt`${{ additions: counts.additions ?? 0 }} additions, ${{ deletions: counts.deletions ?? 0 }} deletions`}
          >
            {counts.additions !== undefined ? (
              <span aria-hidden className="text-diff-addition-foreground">
                +{formatDiffCount(counts.additions)}
              </span>
            ) : null}
            {counts.deletions !== undefined ? (
              <span aria-hidden className="text-diff-deletion-foreground">
                -{formatDiffCount(counts.deletions)}
              </span>
            ) : null}
          </span>
        ) : null}
        {onOpenToolDiff ? (
          <Button size="xs" variant="ghost" onClick={() => onOpenToolDiff(target)}>
            <T>Open diff</T>
          </Button>
        ) : null}
      </div>
      {item.status === "failed" && item.diffStr?.trim() ? (
        <pre className="mh-diff-inline-note whitespace-pre-wrap font-mono" data-tone="bad">
          {item.diffStr}
        </pre>
      ) : null}
      {lines.length > 0 && !diffSaysChange ? (
        <ul className="mh-diff-inline-changes">
          {lines.map(({ key, text }) => (
            <li key={key}>{text}</li>
          ))}
        </ul>
      ) : null}
      {recorded && diff === null ? (
        <p className="mh-diff-inline-note" role="status">
          {detail.error ??
            (detail.isPending
              ? gt`Loading tool call diff...`
              : gt`No patch available for this selection.`)}
        </p>
      ) : null}
      {diff?.truncated ? (
        <p className="mh-diff-inline-note">
          {gt`This preview exceeds the size limit. Changes shown are incomplete.`}
        </p>
      ) : null}
      {omitted > 0 ? (
        <p className="mh-diff-inline-note">
          {gt`This tool call changed ${{ recorded: recordedFiles }} files. The recorded patch omits ${{ omitted }} of them.`}
        </p>
      ) : null}
      {files.length > 0 ? <InlineDiffView files={files} label={path} /> : null}
      {patch?.kind === "raw" ? (
        <>
          <p className="mh-diff-inline-note">{patch.reason}</p>
          <pre className="mh-diff-inline-body mh-diff-inline-raw">{patch.text}</pre>
        </>
      ) : null}
      {diff !== null && patch === null ? <RecordedContent content={diff.content} /> : null}
    </div>
  );
}

/** What the provider recorded instead of a diff, when it recorded anything. */
function RecordedContent({ content }: { content: ReturnType<typeof toolCallDiff>["content"] }) {
  const gt = useGT();
  if (content.length === 0) {
    return <p className="mh-diff-inline-note">{gt`No patch available for this selection.`}</p>;
  }
  return (
    <>
      <p className="mh-diff-inline-note">
        <T>The provider recorded file content without a diff.</T>
      </p>
      {content.map(({ label, text }) => (
        <div key={label}>
          <p className="mh-diff-inline-note">{label}</p>
          <pre className="mh-diff-inline-body mh-diff-inline-raw">
            {text === "" ? gt`Empty content.` : text}
          </pre>
        </div>
      ))}
    </>
  );
}
