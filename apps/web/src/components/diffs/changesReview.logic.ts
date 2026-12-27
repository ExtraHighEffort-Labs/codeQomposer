import type { FileDiffMetadata, SelectedLineRange } from "@pierre/diffs";
import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/models";
import type { RunId } from "@t3tools/contracts";
import type { ChangeFile, ChangeGrouping } from "./changesTypes";
import { groupName } from "./changesNavigator.logic";
import { isCheckCommand } from "../chat/liveTimeline.logic";

export interface ReviewEntry extends ChangeFile {
  diff: FileDiffMetadata;
  version: number;
  unavailable: boolean;
  /** Why the reader can't be shown this file's changes; null when they can, or are still loading. */
  unshown: "binary" | "large" | "failed" | "moved" | null;
  print?: string | undefined;
  /** Identifies a patch that is too large to show; undefined while it is being read. */
  patch?: string | undefined;
  /** When the list this file came from was read. */
  read?: number | undefined;
  whitespaceHidden?: boolean | undefined;
}
export interface ReviewFilter {
  query: string;
  hideTests: boolean;
  hideReviewed: boolean;
  group: ChangeGrouping;
  focus: string | null;
}

export function selectedReviewFiles(files: ReviewEntry[], key: string | null, showAll: boolean) {
  if (showAll || !files.length) return files;
  return [files.find((file) => file.key === key) ?? files[0]!];
}

/** A file the reader may mark: its changes are on screen, or never will be. */
export function canMark(file: ReviewEntry) {
  return file.unshown !== null || (!file.pending && !file.unavailable);
}

export function isBinaryChange(diff: FileDiffMetadata) {
  return (
    diff.type === "change" &&
    diff.hunks.length === 0 &&
    (diff.prevMode === undefined || diff.prevMode === diff.mode)
  );
}

export function matchingFiles(
  files: readonly ReviewEntry[],
  options: ReviewFilter,
  reveal: string | null,
) {
  const needle = options.query.trim().toLocaleLowerCase();
  const groups = new Map<string, ReviewEntry[]>();
  for (const file of files) {
    if (file.key !== reveal) {
      if (options.focus && file.key !== options.focus) continue;
      if ((options.hideTests && file.test) || (options.hideReviewed && file.reviewed)) continue;
      if (
        needle &&
        !file.path.toLocaleLowerCase().includes(needle) &&
        !file.feature.toLocaleLowerCase().includes(needle)
      )
        continue;
    }
    const group = groupName(file.path, file.feature, options.group);
    const bucket = groups.get(group);
    if (bucket) bucket.push(file);
    else groups.set(group, [file]);
  }
  return [...groups.values()].flat();
}

export function reviewChecks(
  items: readonly ThreadStructureVisibleTurnItem[],
  runId: RunId | null | undefined,
) {
  if (!runId) return [];
  return items.flatMap(({ item, visibility }) => {
    if (
      visibility !== "local" ||
      item.runId !== runId ||
      item.type !== "command_execution" ||
      item.toolNonExecutionKind ||
      !item.input ||
      !isCheckCommand(item.input)
    )
      return [];
    return [
      {
        id: item.id,
        command: item.input,
        status: item.status,
        exit: item.exitCode,
        passed: item.status === "completed" && item.exitCode === 0,
      },
    ];
  });
}

export type StopKind = "keyboard" | "limit" | "empty" | "test" | "removed" | "added" | "edit";
export interface Stop {
  kind: StopKind;
  range: SelectedLineRange;
}
const cache = new WeakMap<FileDiffMetadata, Stop | null>();
function findStop(diff: FileDiffMetadata): Stop | null {
  let first: Stop | null = null;
  for (const hunk of diff.hunks) {
    let old = hunk.deletionStart,
      next = hunk.additionStart,
      source = hunk.additionLineIndex;
    for (const part of hunk.hunkContent) {
      if (part.type === "context") {
        old += part.lines;
        next += part.lines;
        source += part.lines;
        continue;
      }
      const added = part.additions > 0;
      const start = added ? next : old;
      const side = added ? "additions" : "deletions";
      const range: SelectedLineRange = {
        start,
        end: start + Math.min(4, (added ? part.additions : part.deletions) - 1),
        side,
        endSide: side,
      };
      if (!first || (first.range.side === "deletions" && added)) {
        first = { kind: !added ? "removed" : diff.type === "new" ? "added" : "edit", range };
      }
      for (let i = 0; i < Math.min(part.additions, 200); i++) {
        const line = diff.additionLines[source + i]?.trim() ?? "";
        if (!line || line.startsWith("//")) continue;
        const kind = /\s%\s*(?:size|count|length|[\w.]+\.length)\b/.test(line)
          ? "empty"
          : /\b(?:bind|addEventListener)\(\s*["'](?:Mod\+|Arrow|key)/.test(line)
            ? "keyboard"
            : /\.slice\(\s*0\s*,\s*\d+\s*\)/.test(line)
              ? "limit"
              : null;
        if (kind)
          return {
            kind,
            range: { start: next + i, end: next + i, side: "additions", endSide: "additions" },
          };
      }
      source += part.additions;
      next += part.additions;
      old += part.deletions;
    }
  }
  return first;
}
export function reviewStop(file: ReviewEntry): Stop | null {
  if (file.pending || file.unavailable) return null;
  if (!cache.has(file.diff)) cache.set(file.diff, findStop(file.diff));
  const stop = cache.get(file.diff);
  if (!stop) return null;
  return file.test ? { ...stop, kind: "test" } : stop;
}

const SUPPORTING_FILE =
  /(?:^|[/\\])(?:package-lock\.json|[^/\\]*lock\.yaml|[^/\\]+\.lock(?:b)?)$|\.(?:png|jpe?g|gif|webp|avif|ico|svg|woff2?|ttf|otf|mp4|webm|mp3|wav|pdf|zip|gz|snap|map)$/i;

/**
 * Every changed file: key stops first, then the rest, then tests, then lock files and assets.
 * Paths alone decide it, so visiting a stop never fetches the entire comparison and no stop moves
 * once its patch arrives.
 */
export function guideFiles(files: readonly ReviewEntry[]) {
  const candidates = files.filter((f) => !SUPPORTING_FILE.test(f.path));
  const chosen = new Set<ReviewEntry>();
  for (const pattern of [/shortcuts?|keybind/i, /search|index/i, /hooks?[/\\]|logic|state/i]) {
    const next = candidates.find((f) => !chosen.has(f) && !f.test && pattern.test(f.path));
    if (next) chosen.add(next);
  }
  const test = candidates.find((f) => f.test);
  for (const file of candidates) {
    if (chosen.size >= (test ? 3 : 4)) break;
    if (!file.test) chosen.add(file);
  }
  if (test) chosen.add(test);
  const keyStops = chosen.size;
  for (const file of candidates) if (!file.test) chosen.add(file);
  for (const file of candidates) chosen.add(file);
  for (const file of files) chosen.add(file);
  return { stops: Array.from(chosen), keyStops };
}

function hasPatchData(block: string, file: FileDiffMetadata) {
  if (file.hunks.length) {
    // Pierre repairs short hunks for display. The declared line counts still need to match for Git.
    return file.hunks.every((hunk) => {
      const counts = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(hunk.hunkSpecs ?? "");
      return (
        counts &&
        Number(counts[1] ?? 1) === hunk.deletionCount &&
        Number(counts[2] ?? 1) === hunk.additionCount
      );
    });
  }
  const binary = block.indexOf("\nGIT binary patch\n");
  if (binary >= 0) {
    const parts = block.slice(binary + "\nGIT binary patch\n".length).split("\n\n");
    return (
      /\nindex (?:[a-f0-9]{40}\.\.[a-f0-9]{40}|[a-f0-9]{64}\.\.[a-f0-9]{64})(?: |\n)/.test(block) &&
      parts.length === 3 &&
      parts[2] === "" &&
      parts.slice(0, 2).every((part) => /^(?:literal|delta) \d+\n\S/.test(part))
    );
  }
  return (
    /\n(rename|copy) from [^\n]+\n\1 to [^\n]+/.test(block) ||
    /\nold mode \d+\nnew mode \d+/.test(block) ||
    /\n(?:new|deleted) file mode \d+\nindex \S+\n$/.test(block)
  );
}

// Pair in parser order, before sorting. A type change can have two blocks for one path.
export function filePatchTexts(source: string | undefined, files: readonly FileDiffMetadata[]) {
  const texts = new Map<FileDiffMetadata, string | null>();
  if (!source || !files.length) return texts;
  const blocks = source.startsWith("diff --git ")
    ? source.split(/(?<=\n)(?=diff --git )/)
    : source.split(/(?<=\n)(?=---[ \t][^\n]+\n\+\+\+[ \t][^\n]+\n@@ -)/);
  if (blocks.length !== files.length) return texts;
  for (const [index, file] of files.entries()) {
    const block = blocks[index]!;
    if (!/^(?:diff --git |---[ \t])/.test(block)) continue;
    // A binary summary has no payload. Keep it distinct from a missing or incomplete patch.
    if (block.includes("\nBinary files ")) texts.set(file, null);
    else if (hasPatchData(block, file)) texts.set(file, block);
  }
  return texts;
}
