import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, VcsStatusResult } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ChevronRightIcon, GitBranchIcon, RefreshCwIcon } from "lucide-react";
import {
  useContext,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { vcsEnvironment } from "~/state/vcs";
import { Button } from "../ui/button";
import { awaitReview, stagedTarget, stagingAction } from "./WorkspaceGitFooter.logic";
import { WorkspaceGitReview } from "./WorkspaceGitReview";
import { WorkspaceDiffContext } from "./workspaceDiffContext";

export function WorkspaceGitFooter({
  environmentId,
  status,
  cwd,
  error,
  actions,
  pullRequests,
  workspaceMutationId,
  environmentLabel,
  message,
  onMessage,
  onRefresh,
  busy,
  canWrite,
}: {
  environmentId: EnvironmentId;
  status: VcsStatusResult | null;
  cwd: string;
  error: string | null;
  actions: ReactNode;
  pullRequests: ReactNode;
  workspaceMutationId: string | null;
  environmentLabel: string;
  message: string;
  onMessage: Dispatch<SetStateAction<string>>;
  onRefresh: () => void;
  busy: boolean;
  canWrite: boolean;
}) {
  const gt = useGT();
  const diff = useContext(WorkspaceDiffContext);
  // The shared status names no files; only this list and the commit dialog ask for them.
  const fileStatus = useEnvironmentQuery(
    vcsEnvironment.status({ environmentId, input: { cwd, omitWorkingTreeFiles: false } }),
  ).data;
  const files =
    (fileStatus?.refName === status?.refName ? fileStatus : status)?.workingTree.files ?? [];
  const root = status?.workingTree.rootPath ?? cwd;
  const access = useAtomValue(vcsEnvironment.setStaged.permissionAtom(environmentId));
  const setStaged = useAtomCommand(vcsEnvironment.setStaged, { reportFailure: false });
  const [pending, setPending] = useState<string | null>(null);
  const summary = useRef<HTMLElement>(null);
  const updating = useRef(false);
  const [stageError, setStageError] = useState<string | null>(null);
  // Its files are listed one by one once staged, so the whole folder needs its own way back.
  const [stagedFolder, setStagedFolder] = useState<{ root: string; path: string } | null>(null);
  const staging = status?.workingTree.staging ?? [];
  const byPath = new Map(staging.map((item) => [item.path, item]));
  const conflicts = staging.some((item) => item.conflicted);
  const staged = staging.filter((item) => item.staged).length;
  const partial = staging.some((item) => item.staged && item.unstaged);
  const target = stagedTarget(environmentId, cwd, workspaceMutationId, status);
  const editable = canWrite && !busy && !error && pending === null;
  const folderToUnstage =
    stagedFolder?.root === root &&
    staging.some((item) => item.staged && item.path.startsWith(stagedFolder.path))
      ? stagedFolder.path
      : null;
  const latest = useStableCallback(() => ({
    diff,
    branch: status?.refName ?? null,
    halted: !canWrite || busy || Boolean(error) || conflicts,
  }));
  const changeStaging = async (path: string, action: "stage" | "unstage") => {
    if (!editable || !access || conflicts || updating.current) return;
    updating.current = true;
    setPending(path);
    setStageError(null);
    const branch = status?.refName ?? null;
    // Only the revision the diff shows may be staged, and it loads a file when first asked.
    const review =
      action === "stage"
        ? await awaitReview(path, () => {
            const now = latest();
            // The summary is detached once this footer is gone.
            return !summary.current || now.branch !== branch || now.halted ? "left" : now.diff;
          })
        : undefined;
    if (review === null || review === "left") {
      updating.current = false;
      setPending(null);
      if (review === null) {
        setStageError(gt`Refresh diff`);
        latest().diff?.refresh();
      }
      return;
    }
    const result = await setStaged({
      environmentId,
      input: {
        cwd,
        filePaths: [path],
        staged: action === "stage",
        expectedBranch: branch,
        ...(review ? { review } : {}),
      },
    });
    updating.current = false;
    setPending(null);
    onRefresh();
    latest().diff?.refresh();
    if (result._tag === "Failure") {
      const cause = squashAtomCommandFailure(result);
      setStageError(cause instanceof Error ? cause.message : gt`Couldn't update staged files.`);
    } else if (path.endsWith("/")) {
      setStagedFolder(action === "stage" ? { root, path } : null);
    }
  };
  return (
    <div
      data-workspace-git=""
      className="max-h-[45%] shrink-0 overflow-y-auto border-t bg-background px-3 py-2 text-xs text-foreground"
    >
      <div className="flex flex-wrap items-start gap-2">
        <details
          className="group/tree min-w-0 flex-1 basis-56"
          onToggle={(event) => {
            if (event.currentTarget.open) onRefresh();
          }}
        >
          <summary
            ref={summary}
            className="flex min-h-7 cursor-pointer list-none items-center gap-2 rounded py-1 focus-visible:outline-ring pointer-coarse:min-h-10"
          >
            <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 group-open/tree:rotate-90" />
            <span className="shrink-0 font-medium">
              <T>Working tree</T> {files.length}
            </span>
            {staged > 0 && (
              <span className="shrink-0 text-diff-addition-foreground">
                {gt`${{ count: staged }} staged`}
              </span>
            )}
            {status?.isRepo && (
              <>
                <GitBranchIcon aria-hidden className="size-3.5 shrink-0 text-primary" />
                <span className="truncate font-mono">{status.refName ?? gt`Detached HEAD`}</span>
              </>
            )}
            <span className="min-w-0 flex-1 truncate text-right text-muted-foreground" dir="rtl">
              <bdi>{root}</bdi>
            </span>
          </summary>
          <p className="py-1 font-mono wrap-anywhere text-muted-foreground">
            {status?.refName} · {root}
          </p>
          {files.length > 0 ? (
            <>
              {partial && (
                <p className="py-1 text-muted-foreground">
                  <T>
                    Partially staged files keep their selected lines. Use Git to adjust individual
                    lines.
                  </T>
                </p>
              )}
              {folderToUnstage && (
                <p className="flex flex-wrap items-center gap-2 py-1 text-muted-foreground">
                  <span className="min-w-0 wrap-anywhere">
                    {gt`Staged ${{ path: folderToUnstage }}`}
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!access || !editable || conflicts}
                    onClick={() => void changeStaging(folderToUnstage, "unstage")}
                  >
                    {gt`Unstage folder`}
                  </Button>
                </p>
              )}
              <ul className="max-h-40 overflow-y-auto">
                {files.map((file) => {
                  const state = byPath.get(file.path);
                  const action = stagingAction(state);
                  // A folder stays one row when it could not be listed or is its own repository.
                  const uncounted = !file.path.endsWith("/") ? (
                    file.uncounted && <T>Not counted</T>
                  ) : state && !state.unstaged ? (
                    <T>Git repository</T>
                  ) : file.tooManyFiles ? (
                    <T>Too many files to list</T>
                  ) : (
                    <T>Folder not listed</T>
                  );
                  return (
                    <li
                      key={file.path}
                      className="flex min-h-8 flex-wrap items-center gap-2 border-b border-border/60 py-1 last:border-0"
                      aria-busy={pending === file.path}
                    >
                      <bdi className="min-w-0 flex-1 basis-32 font-mono wrap-anywhere">
                        {file.path}
                      </bdi>
                      {uncounted ? (
                        <span className="text-muted-foreground">{uncounted}</span>
                      ) : (
                        <>
                          <span className="font-mono text-diff-addition-foreground">
                            +{file.insertions}
                          </span>
                          <span className="font-mono text-diff-deletion-foreground">
                            -{file.deletions}
                          </span>
                        </>
                      )}
                      {state?.conflicted ? (
                        <span className="text-destructive">
                          <T>Conflict</T>
                        </span>
                      ) : state?.staged && state.unstaged ? (
                        <span className="text-muted-foreground">
                          <T>Partially staged</T>
                        </span>
                      ) : (
                        action && (
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={
                              action === "stage"
                                ? gt`Stage ${{ path: file.path }}`
                                : gt`Unstage ${{ path: file.path }}`
                            }
                            disabled={!access || !editable || conflicts}
                            onClick={() => void changeStaging(file.path, action)}
                          >
                            {action === "stage" ? gt`Stage` : gt`Unstage`}
                          </Button>
                        )
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          ) : status?.isRepo && !status.hasWorkingTreeChanges ? (
            <p className="py-1 text-muted-foreground">
              <T>Working tree clean</T>
            </p>
          ) : null}
        </details>
        {status?.hasUpstream && (
          <span className="py-1 text-muted-foreground">
            {gt`${{ ahead: status.aheadCount }} ahead · ${{ behind: status.behindCount }} behind`}
          </span>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={gt`Refresh Git status`}
          disabled={busy || pending !== null}
          onClick={() => {
            setStageError(null);
            onRefresh();
            diff?.refresh();
          }}
        >
          <RefreshCwIcon />
        </Button>
        <div className="contents" inert={pending !== null}>
          {actions}
        </div>
      </div>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {stageError && (
        <p role="alert" className="text-destructive">
          {stageError}
        </p>
      )}
      {conflicts && (
        <p role="status" className="text-destructive">
          <T>Resolve merge conflicts before staging or committing files.</T>
        </p>
      )}
      {!canWrite && (
        <p className="text-muted-foreground">
          <T>This connection cannot change source control.</T>
        </p>
      )}
      {pullRequests}
      {files.length > 0 && !error && (
        <p className="mt-1 text-muted-foreground">
          {!status?.workingTree.staging
            ? gt`Staging status is unavailable. Refresh Git status.`
            : !status.refName
              ? gt`Check out a branch to review a commit.`
              : !staged && !conflicts && canWrite
                ? gt`Stage files in Working tree to review a commit.`
                : null}
        </p>
      )}
      <WorkspaceGitReview
        environmentId={environmentId}
        environmentLabel={environmentLabel}
        target={editable ? target : null}
        fallbackFocus={summary}
        showControls={canWrite && (files.length > 0 || staged > 0 || Boolean(message))}
        message={message}
        onMessage={onMessage}
        onRefresh={onRefresh}
      />
    </div>
  );
}
