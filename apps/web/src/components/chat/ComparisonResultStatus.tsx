import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { ArchiveIcon, ArchiveRestoreIcon } from "lucide-react";
import { useState } from "react";
import { useThreadActions } from "../../hooks/useThreadActions";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { vcsEnvironment } from "../../state/vcs";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import type { ComparisonRow } from "./modelComparisonTypes";

/** A linked worktree is always a repository, so a path that is not one has been removed. */
export function useWorktreeCleaned({ shell }: ComparisonRow) {
  const status = useEnvironmentQuery(
    shell?.worktreePath
      ? vcsEnvironment.status({
          environmentId: shell.environmentId,
          input: { cwd: shell.worktreePath },
        })
      : null,
  );
  return status.data?.isRepo === false;
}

function UnarchiveButton({ row }: { row: ComparisonRow }) {
  const gt = useGT();
  const m = useMessages();
  const { unarchiveThread } = useThreadActions();
  const allowed = useEnvironmentScope(row.ref.environmentId, AuthOrchestrationOperateScope);
  const [pending, setPending] = useState(false);
  async function unarchive() {
    setPending(true);
    const result = await unarchiveThread(row.ref);
    setPending(false);
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    toastManager.add({
      type: "error",
      title: gt`Failed to restore thread`,
      description:
        thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`An error occurred.`,
    });
  }
  return (
    <Button
      size="xs"
      variant="outline"
      disabled={!allowed || pending}
      aria-label={gt`Unarchive ${{ name: row.label }}`}
      onClick={() => void unarchive()}
    >
      <ArchiveRestoreIcon />
      {gt`Unarchive`}
    </Button>
  );
}

export function ComparisonResultStatus({ row }: { row: ComparisonRow }) {
  const gt = useGT();
  const cleaned = useWorktreeCleaned(row);
  const archived = Boolean(row.shell?.archivedAt);
  if (!archived && !cleaned) return null;
  return (
    <div className="space-y-1.5 border-t border-border p-2 text-xs text-muted-foreground">
      {cleaned && (
        <p>
          {gt`This result’s worktree was cleaned up. Its reply and saved previews are still here. Send a message in its chat to bring the files back.`}
        </p>
      )}
      {archived && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1">
            <ArchiveIcon aria-hidden size={12} />
            {gt`Archived`}
          </span>
          <UnarchiveButton row={row} />
        </div>
      )}
    </div>
  );
}
