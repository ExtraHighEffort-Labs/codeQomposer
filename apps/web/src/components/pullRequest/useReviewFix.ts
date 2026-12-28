import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { executeAtomQuery, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { visibleLinkedThreads } from "@t3tools/client-runtime/state/threads";
import { normalizeThreadPullRequestKey } from "@t3tools/client-runtime/thread-pull-requests";
import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  type EnvironmentId,
  type ProjectId,
  type PullRequestDetailView,
  type PullRequestRef,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { useEffect, useRef } from "react";

import { useComposerDraftStore, type ComposerThreadTarget } from "~/composerDraftStore";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useStableCallback } from "~/hooks/useStableCallback";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  readEnvironmentThreadRefs,
  readProjects,
  readThreadShell,
  readVisibleThreadShells,
} from "~/state/entities";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { environmentThreadShells } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { vcsEnvironment } from "~/state/vcs";
import { buildThreadRouteParams } from "~/threadRoutes";
import { toastManager } from "../ui/toast";
import type { ReviewFixAction } from "./ReviewFixButton";
import { buildReviewCommentFix, checkoutFailureDescription } from "./pullRequestDetail.logic";
import { findProjectForRepository } from "./pullRequestList.logic";
import { linkedReviewThread, matchesReviewCheckout, reviewFixLink } from "./reviewFix.logic";
import { writeHandoffToComposer } from "./usePullRequestActions";
import type { usePreparePullRequestThreadAction } from "~/state/sourceControlActions";

export function useReviewFix({
  environmentId,
  projectId,
  reference,
  detail,
  headSha,
  attachTarget,
  prepareThread,
  checkoutRoot,
  pending,
  setPending,
  connected,
  supportsLinks,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  reference: PullRequestRef;
  detail: PullRequestDetailView | null;
  headSha: string | undefined;
  attachTarget: ComposerThreadTarget | null;
  prepareThread: ReturnType<typeof usePreparePullRequestThreadAction>;
  checkoutRoot: string | null;
  pending: boolean;
  setPending: (key: string | null) => void;
  connected: boolean;
  supportsLinks: boolean;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const navigate = useNavigate();
  const newThread = useNewThreadHandler();
  const refreshStatus = useAtomCommand(vcsEnvironment.refreshStatus, { reportFailure: false });
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const active = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a late checkout must not navigate away from another review
  useEffect(
    () => () => active.current?.abort(),
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- changing the destination invalidates the in-flight lookup
    [environmentId, projectId, detail?.url, headSha, connected],
  );

  const fix = useStableCallback<Parameters<ReviewFixAction>, Promise<void>>(
    async (comment, thread) => {
      if (
        !detail ||
        pending ||
        active.current ||
        !connected ||
        !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
      )
        return;
      const task = buildReviewCommentFix(
        detail,
        comment,
        thread ??
          detail.reviewThreads.find((item) =>
            item.comments.some((entry) => entry.id === comment.id),
          ),
      );
      if (!task) return;
      const error = (description: string) => {
        toastManager.add({
          type: "error",
          title: gt`Could not prepare the review fix`,
          description,
        });
      };
      const added = () =>
        toastManager.add({
          type: "success",
          title: gt`Added to the composer`,
          description: gt`The task is in the composer. Read it over, then send.`,
        });
      if (attachTarget !== null) {
        const target =
          typeof attachTarget === "string"
            ? useComposerDraftStore.getState().getDraftSession(attachTarget)
            : attachTarget;
        if (target?.environmentId !== environmentId)
          return error(gt`Open this review in a chat on the same environment.`);
        writeHandoffToComposer(attachTarget, task);
        added();
        return;
      }

      const link = reviewFixLink(reference, detail);
      const projectRef = scopeProjectRef(environmentId, projectId);
      const project = () =>
        readProjects().find(
          (item) =>
            item.id === projectId &&
            item.environmentId === environmentId &&
            item.archivedAt == null,
        );
      const wrongProject = gt`Open this review from the matching repository and project, then try again.`;
      if (!link || !project()) return error(wrongProject);
      const controller = new AbortController();
      active.current = controller;
      const { signal } = controller;
      const current = () =>
        !signal.aborted && readEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
      setPending("review-fix");
      const prepareFix = async () => {
        let threadId = linkedReviewThread(readVisibleThreadShells(), projectRef, link);
        if (!threadId && supportsLinks) {
          const result = await executeAtomQuery(
            appAtomRegistry,
            pullRequestEnvironment.linkedThreadsUncached({
              environmentId,
              input: { projectId, ...normalizeThreadPullRequestKey(link) },
            }),
            { refresh: true, reportFailure: false, signal },
          );
          if (!current()) return;
          if (result._tag === "Success") {
            const visible = visibleLinkedThreads(
              result.value.threads,
              environmentId,
              readEnvironmentThreadRefs(environmentId),
              appAtomRegistry.get(environmentThreadShells.hiddenThreadKeysAtom),
              appAtomRegistry.get(environmentThreadShells.anyEnvironmentHidingAtom),
            );
            threadId =
              linkedReviewThread(readVisibleThreadShells(), projectRef, link) ??
              visible.find(
                (row) =>
                  row.projectId === projectId &&
                  row.archivedAt === null &&
                  !readThreadShell(scopeThreadRef(environmentId, row.id)),
              )?.id;
          }
        }
        if (threadId) {
          const target = scopeThreadRef(environmentId, threadId);
          writeHandoffToComposer(target, task);
          await navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(target),
          });
          added();
          return;
        }

        const matchingRoot = () => {
          const candidate = project();
          if (!candidate || !checkoutRoot) return null;
          if (
            detail.checkoutAvailable &&
            candidate.id === detail.projectId &&
            detail.workspaceRoot === checkoutRoot &&
            candidate.trackedFolders?.some((folder) => folder.path === checkoutRoot)
          ) {
            return checkoutRoot;
          }
          return findProjectForRepository([candidate], link)?.workspaceRoot;
        };
        const cwd = matchingRoot();
        if (!cwd || cwd !== checkoutRoot) return error(wrongProject);
        const mismatch = gt`Refresh the review and check that the branch is clean and at the reviewed commit, then try again.`;
        if (!headSha || headSha !== detail.headSha) return error(mismatch);
        const statusAt = async (path: string) => {
          const result = await refreshStatus({
            environmentId,
            input: { cwd: path, localOnly: true },
          });
          return result._tag === "Success" && !("omitted" in result.value) ? result.value : null;
        };
        const local = await statusAt(cwd);
        if (!current()) return;
        if (!local?.isRepo || matchingRoot() !== cwd) return error(wrongProject);
        let branch = detail.headBranch;
        let worktreePath: string | null = null;
        const fork =
          detail.headRepositoryNameWithOwner != null &&
          detail.headRepositoryNameWithOwner.toLowerCase() !== detail.repository.toLowerCase();
        if (fork || local.refName !== branch) {
          if (
            !prepareThread.isAllowed ||
            !readEnvironmentScope(environmentId, AuthSourceControlWriteScope)
          ) {
            return error(gt`Open a linked chat or use a connection that can prepare a worktree.`);
          }
          const prepared = await prepareThread.run({ reference: detail.url, mode: "worktree" });
          if (!current()) return;
          if (prepared._tag === "Failure")
            return error(checkoutFailureDescription(squashAtomCommandFailure(prepared), resolve));
          const checkout = prepared.value;
          if (
            !checkout.worktreePath ||
            !checkout.isOnPullRequestHead ||
            checkout.pullRequest.url !== detail.url ||
            checkout.pullRequest.headBranch !== detail.headBranch
          )
            return error(mismatch);
          branch = checkout.branch;
          worktreePath = checkout.worktreePath;
        }
        const status = worktreePath ? await statusAt(worktreePath) : local;
        if (!current()) return;
        if (!status || !matchesReviewCheckout(status, branch, headSha) || matchingRoot() !== cwd)
          return error(mismatch);
        const opened = await newThread(projectRef, {
          fresh: true,
          branch,
          worktreePath,
          envMode: worktreePath ? "worktree" : "local",
          prompt: task.prompt,
          onPromptSeeded: ({ draftId }) => {
            const store = useComposerDraftStore.getState();
            store.setReviewComments(draftId, task.reviewComments);
            store.setDraftThreadContext(draftId, {
              checkoutPullRequest: { url: detail.url, branch },
            });
          },
        });
        if (!opened?.promptSeeded) return error(gt`Open a new chat in this project and try again.`);
        added();
      };
      await prepareFix()
        .catch(() => {
          if (!signal.aborted) error(gt`Check your connection and reopen the review.`);
        })
        .finally(() => {
          active.current = null;
          setPending(null);
        });
    },
  );
  return connected && canOperate ? { fix, pending } : null;
}
