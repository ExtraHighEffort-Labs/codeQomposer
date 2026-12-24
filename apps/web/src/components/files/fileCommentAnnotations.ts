import {
  buildFileReviewComment,
  fileCommentLines,
  type ReviewCommentContext,
} from "~/reviewCommentContext";
import { fileContentRevision } from "@t3tools/shared/fileContentRevision";
import type { Range } from "@pierre/diffs/edit";
import type { LineAnnotation, SelectedLineRange } from "@pierre/diffs";
import { mSource, msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";

export interface FileCommentAnnotationEntry {
  id: string;
  kind: "draft" | "comment";
  startLine: number;
  endLine: number;
  text: string;
}

export interface FileCommentAnnotationGroup {
  entries: FileCommentAnnotationEntry[];
}

export type FileCommentLineAnnotation = LineAnnotation<FileCommentAnnotationGroup>;

export function editorCommentRange({ start, end }: Range): SelectedLineRange {
  return {
    start: start.line + 1,
    end: end.line > start.line && end.character === 0 ? end.line : end.line + 1,
  };
}

// Shown in the note's title, so only long enough to tell two versions of a file apart.
function noteRevision(contents: string) {
  const revision = fileContentRevision(contents);
  return revision.slice(0, revision.indexOf(":") + 13);
}

export function revisionedFileComment(input: Parameters<typeof buildFileReviewComment>[0]) {
  const comment = buildFileReviewComment(input);
  return {
    ...comment,
    sectionTitle: `${comment.sectionTitle} · ${noteRevision(input.contents)}`,
  };
}

export function restoreFileComments(
  comments: readonly ReviewCommentContext[],
  path: string,
  contents: string,
  draft?: ReviewCommentContext,
): FileCommentLineAnnotation[] {
  const groups = new Map<number, FileCommentLineAnnotation>();
  let lines: string[] | undefined;
  let revision: string | undefined;
  for (const comment of draft ? [...comments, draft] : comments) {
    if (comment.sectionId !== "file:" + path || comment.filePath !== path) continue;
    const recorded = / · (\d+:[0-9a-f]{12})$/.exec(comment.sectionTitle)?.[1];
    if (recorded && recorded !== (revision ??= noteRevision(contents))) continue;
    lines ??= fileCommentLines(contents);
    const startLine = comment.startIndex + 1;
    const endLine = comment.endIndex + 1;
    if (
      startLine < 1 ||
      endLine < startLine ||
      endLine > lines.length ||
      // Older CRLF notes include the carriage return at the end of each quoted row.
      lines.slice(startLine - 1, endLine).join("\n") !== comment.diff.replace(/\r(?=\n|$)/g, "")
    )
      continue;
    const group = groups.get(endLine) ?? {
      lineNumber: endLine,
      metadata: { entries: [] as FileCommentAnnotationEntry[] },
    };
    group.metadata.entries.push({
      id: comment.id,
      kind: comment === draft ? "draft" : "comment",
      startLine,
      endLine,
      text: comment.text,
    });
    groups.set(endLine, group);
  }
  return [...groups.values()];
}

let fileCommentSequence = 0;

export function nextFileCommentId(): string {
  fileCommentSequence += 1;
  return `file-comment-${Date.now()}-${fileCommentSequence}`;
}

export function normalizeFileCommentRange(range: SelectedLineRange): {
  startLine: number;
  endLine: number;
} {
  return {
    startLine: Math.min(range.start, range.end),
    endLine: Math.max(range.start, range.end),
  };
}

export function formatFileCommentRange(
  startLine: number,
  endLine: number,
  resolve: MessageResolver = mSource,
): string {
  return startLine === endLine
    ? `L${startLine}`
    : resolve(msg`L${{ start: String(startLine) }} to L${{ end: String(endLine) }}`);
}
