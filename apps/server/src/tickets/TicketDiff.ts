import {
  type ReviewDiffPreviewSource,
  type ThreadId,
  type TicketDiff,
  TicketError,
} from "@t3tools/contracts";
import { parseGitDiffHeaderPaths } from "@t3tools/shared/gitPatchPath";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";

import { checkpointRefForScopeOrdinal } from "../orchestration-v2/CheckpointService.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ReviewService } from "../review/ReviewService.ts";

const MAX_FILES = 200;

export function ticketDiff(
  source: Pick<ReviewDiffPreviewSource, "files" | "diff" | "truncated">,
): TicketDiff {
  // Review bounds the patch independently of the file stats, which can cover a whole repo.
  const stats = source.files?.slice(0, MAX_FILES) ?? [];
  const patches = new Map<string, string>();
  let truncated = source.truncated || (source.files?.length ?? 0) > MAX_FILES;
  for (const patch of source.diff.split(/(?=^diff --git )/m)) {
    if (!patch) continue;
    const [before, after] = parseGitDiffHeaderPaths(
      patch.slice("diff --git ".length, patch.indexOf("\n")),
    );
    const path = after ?? before;
    if (!path || patches.size === MAX_FILES) {
      truncated = true;
      continue;
    }
    patches.set(path, patch);
  }
  // Large untracked trees can yield a partial patch without numstat.
  if (!source.files) {
    const files = Array.from(patches, ([path, patch]) => {
      const hunks = patch.indexOf("\n@@ ");
      const lines = hunks < 0 ? "" : patch.slice(hunks);
      return {
        path,
        patch,
        additions: lines.match(/^\+/gm)?.length ?? 0,
        deletions: lines.match(/^-/gm)?.length ?? 0,
      };
    });
    return { files, truncated: true };
  }
  const files = stats.map(({ path, additions, deletions }) => {
    const patch = patches.get(path) ?? "";
    if (!patch) truncated = true;
    return { path, additions, deletions, patch };
  });
  return { files, truncated: truncated || patches.size !== files.length };
}

export const makeTicketDiff = Effect.gen(function* () {
  const threads = yield* ThreadManagementService;
  const review = yield* ReviewService;
  const digest = yield* Digest.Digest;
  const unavailable = () => new TicketError({ message: "No diff is available for this checkout." });

  return Effect.fn("TicketDiff.read")(function* (threadId: ThreadId, cwd: string) {
    const context = yield* threads
      .getCheckpointContext(threadId)
      .pipe(Effect.mapError(unavailable));
    const root = context.checkpointScopes.find((scope) => scope.kind === "root_run");
    if (
      root &&
      normalizeProjectPathForComparison(root.cwd) !== normalizeProjectPathForComparison(cwd)
    ) {
      return yield* unavailable();
    }
    // Git records the starting HEAD as the baseline's parent. Review compares its merge base
    // with the live checkout using a temporary index that includes untracked files.
    if (root) {
      const baseRef = yield* checkpointRefForScopeOrdinal({
        scopeId: root.id,
        ordinalWithinScope: 0,
      }).pipe(Effect.provideService(Digest.Digest, digest));
      const preview = yield* review
        .getDiffPreview({ cwd, baseRef, sourceKind: "branch-range" })
        .pipe(Effect.option);
      if (preview._tag === "Some") {
        const source = preview.value.sources.find((s) => s.kind === "branch-range");
        if (source) return ticketDiff(source);
      }
    }
    // Before the first checkpoint or after its removal, only uncommitted changes are known.
    const preview = yield* review
      .getDiffPreview({ cwd, sourceKind: "working-tree" })
      .pipe(Effect.mapError(unavailable));
    const source = preview.sources.find((s) => s.kind === "working-tree");
    if (!source) return yield* unavailable();
    return { ...ticketDiff(source), truncated: true };
  });
});
