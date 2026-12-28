import { useAtomCommand } from "~/state/use-atom-command";
import { type EnvironmentPullRequestEntry } from "@t3tools/client-runtime/pull-request-list-merge";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  type EnvironmentId,
  type ProjectId,
  type PullRequestAction,
  type PullRequestDetail,
  type PullRequestMergeMethod,
  type PullRequestRef,
  type PullRequestSummary,
  type PullRequestUpdateMethod,
  type ScopedProjectRef,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { msg, select, plural, part, type Msg, useMessages } from "gt-react";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  sourceControlClients,
  type ChangeRequestTerminology,
} from "@t3tools/client-runtime/source-control-clients";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useClientSettings, useEnvironmentSettings } from "~/hooks/useSettings";
import {
  deriveLogicalProjectKeyFromSettings,
  derivePhysicalProjectKey,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { buildPhysicalToLogicalProjectKeyMap } from "~/sidebarProjectGrouping";
import { useProjects } from "~/state/entities";
import { readEnvironmentScope } from "~/state/session";
import { usePrimaryEnvironmentId } from "~/state/environments";

import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { usePreparePullRequestThreadAction } from "~/state/sourceControlActions";
import { trackPendingDraftCheckout } from "~/lib/draftWorkspaceDefaults";
import type { ReviewCommentContext } from "~/reviewCommentContext";
import { pullRequestEnvironment } from "~/state/pullRequests";

import type { MessageResolver } from "~/i18n/messages";

import { toastManager } from "../ui/toast";
import { offHeadPullRequestCheckoutToast } from "./pullRequestCheckoutToast";
import {
  checkoutFailureDescription,
  appendHandoff,
  mergeHeadPin,
  readableFailure,
} from "./pullRequestDetail.logic";
import { pullRequestEntryKey } from "./pullRequestList.logic";

import { changeRequestTermKind, type ChangeRequestTermKind } from "./changeRequestTerm";

export function usePullRequestDefaultMergeMethodResolver(
  environmentId: EnvironmentId,
  projectId: ProjectId | null,
) {
  const projectDefault = useEnvironmentSettings(
    environmentId,
    (settings) => resolveProjectSettings(settings, projectId).settings.pullRequestMergeMethod,
  );
  const legacyOverrides = useClientSettings((settings) => settings.pullRequestMergeMethodOverrides);
  const grouping = useClientSettings(selectProjectGroupingSettings);
  const projects = useProjects();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  return () => {
    if (projectDefault != null) return projectDefault;
    if (Object.keys(legacyOverrides).length === 0) return undefined;
    const project = projects.find(
      (candidate) => candidate.environmentId === environmentId && candidate.id === projectId,
    );
    if (!project) return undefined;
    const key =
      buildPhysicalToLogicalProjectKeyMap({
        projects,
        settings: grouping,
        primaryEnvironmentId,
      }).get(derivePhysicalProjectKey(project)) ??
      deriveLogicalProjectKeyFromSettings(project, grouping);
    return legacyOverrides[key];
  };
}

interface ActionMessages {
  success: string | Msg;
  failure: string | Msg;
  hint: string | Msg;
  detailFailure?: string | Msg;
  detailHint?: string | Msg;
}

const WRITE_ACCESS_HINT = msg(
  "The host refused it. Check that you have write access to this repository.",
);
const actionMessages = (
  term: ChangeRequestTermKind,
): Record<PullRequestAction, ActionMessages> => ({
  merge: {
    success: msg("Merge requested"),
    failure: msg`Could not merge this ${select({ term }, { mr: "merge request", cr: "change request", other: "pull request" })}`,
    hint: msg(
      "The host refused the merge. Check that you have write access, that the checks it requires have passed, and that the branch is not conflicting.",
    ),
  },
  ready: {
    success: msg("Marked ready for review"),
    failure: msg("Could not mark this ready for review"),
    hint: WRITE_ACCESS_HINT,
  },
  draft: {
    success: msg("Converted to draft"),
    failure: msg("Could not convert this to a draft"),
    hint: WRITE_ACCESS_HINT,
  },
  close: {
    success: msg`${select({ term }, { mr: "Merge request", cr: "Change request", other: "Pull request" })} closed`,
    failure: msg`Could not close this ${select({ term }, { mr: "merge request", cr: "change request", other: "pull request" })}`,
    hint: msg("The host refused it. Check that you have write access, or that you opened it."),
  },
  reopen: {
    success: msg`${select({ term }, { mr: "Merge request", cr: "Change request", other: "Pull request" })} reopened`,
    failure: msg`Could not reopen this ${select({ term }, { mr: "merge request", cr: "change request", other: "pull request" })}`,
    hint: msg(
      "The host refused it. Check that you have write access, and that the branch still exists.",
    ),
  },
  "update-branch": {
    success: msg("Branch updated with the base branch"),
    failure: msg("Could not update this branch"),
    hint: msg(
      "The host refused it. Check that you have write access, and that the base branch has not diverged in a way the host cannot merge.",
    ),
    detailHint: msg(
      "The host refused it. Check that you have write access to the branch (a fork branch also needs its author to allow edits from maintainers), and that it does not conflict with the base.",
    ),
  },
  "enable-auto-merge": {
    success: msg("Auto-merge enabled"),
    failure: msg("Could not enable auto-merge"),
    hint: msg(
      "The host refused it. Check that auto-merge is enabled for this repository and that you have write access.",
    ),
    detailFailure: msg("Could not turn on auto-merge"),
    detailHint: msg(
      "The host refused it. Check that this repository allows auto-merge, that you have write access, and that there is something left for it to wait on.",
    ),
  },
  "disable-auto-merge": {
    success: msg("Auto-merge disabled"),
    failure: msg("Could not disable auto-merge"),
    hint: WRITE_ACCESS_HINT,
    detailFailure: msg("Could not turn off auto-merge"),
    detailHint: msg(
      "The host refused it. Check that you have write access, and that the merge has not already happened.",
    ),
  },
  revert: {
    success: msg`Revert ${select({ term }, { mr: "merge request", cr: "change request", other: "pull request" })} opened`,
    failure: msg`Could not open a revert ${select({ term }, { mr: "merge request", cr: "change request", other: "pull request" })}`,
    hint: msg`The host refused it. Check that you have write access and that this ${select({ term }, { mr: "merge request", cr: "change request", other: "pull request" })} was merged on the host.`,
  },
  "delete-branch": {
    success: msg("Branch deleted"),
    failure: msg("Could not delete this branch"),
    hint: msg(
      "The host refused it. Check that you have write access to the source repository and that the branch has not moved since this page loaded.",
    ),
  },
  "approve-workflows": {
    success: msg("Workflows approved"),
    failure: msg("Could not approve workflows"),
    hint: msg(
      "The host refused it. Check that you have Actions write access and that these workflow runs are still awaiting approval.",
    ),
  },
});

const UPDATE_BRANCH_REBASE_FAILURE_HINT = msg(
  "The host refused it. A rebase stops at the first commit that does not apply cleanly; updating with a merge commit may still work.",
);

export function showPullRequestActionResult(
  action: PullRequestAction,
  result: AtomCommandResult<unknown, unknown>,
  terminology: ChangeRequestTerminology,
  surface: "row" | "detail",
  m: MessageResolver,
  updateMethod?: PullRequestUpdateMethod,
) {
  const messages = actionMessages(changeRequestTermKind(terminology))[action];
  if (result._tag === "Failure") {
    // Azure DevOps provides no strategy availability; explain policy failures after the attempt.
    const title =
      surface === "detail" ? (messages.detailFailure ?? messages.failure) : messages.failure;
    const hint =
      updateMethod === "rebase"
        ? UPDATE_BRANCH_REBASE_FAILURE_HINT
        : surface === "detail"
          ? (messages.detailHint ?? messages.hint)
          : messages.hint;
    toastManager.add({
      type: "error",
      title: m(title),
      description: readableFailure(squashAtomCommandFailure(result), m(hint)),
    });
  } else if (surface === "row" || action === "revert" || action === "delete-branch") {
    toastManager.add({ type: "success", title: m(messages.success) });
  }
}

export function pullRequestActionKey(environmentId: EnvironmentId, reference: PullRequestRef) {
  return JSON.stringify([
    environmentId,
    reference.projectId,
    reference.host ?? null,
    reference.repository,
    reference.number,
  ]);
}

export function usePullRequestActionRunner({
  environmentId,
  reference,
  headSha,
  terminology,
  onSuccess,
  onFailure,
  resolveMergeMethod,
}: {
  environmentId: EnvironmentId;
  reference: PullRequestRef | null;
  /** The head on screen, which a merge is pinned to. */
  headSha?: string | undefined;
  onFailure?: (action: PullRequestAction) => void;
  terminology: ChangeRequestTerminology;
  onSuccess?: (action: PullRequestAction, reply: PullRequestSummary | undefined) => void;
  /** Resolve repository settings on click to avoid per-row reads. */
  resolveMergeMethod?: (detail: PullRequestDetail) => PullRequestMergeMethod;
}) {
  const m = useMessages();
  const runAction = useAtomCommand(pullRequestEnvironment.runAction, {
    reportFailure: false,
  });
  const pendingRef = useRef(new Map<string, PullRequestAction>());
  const [pendingActions, setPendingActions] = useState<ReadonlyMap<string, PullRequestAction>>(
    () => new Map(),
  );
  const actionKey = reference === null ? null : pullRequestActionKey(environmentId, reference);
  const pendingAction = actionKey === null ? null : (pendingActions.get(actionKey) ?? null);
  const actionPending = pendingAction !== null;

  const perform = async (action: PullRequestAction, method?: PullRequestMergeMethod) => {
    if (actionKey === null || reference === null || pendingRef.current.has(actionKey)) return;
    pendingRef.current.set(actionKey, action);
    setPendingActions(new Map(pendingRef.current));
    const result = await runAction({
      environmentId,
      input: {
        ...reference,
        action,
        ...mergeHeadPin(action, headSha),
        ...(method ? { mergeMethod: method } : resolveMergeMethod ? { resolveMergeMethod } : {}),
      },
    });
    pendingRef.current.delete(actionKey);
    setPendingActions(new Map(pendingRef.current));
    showPullRequestActionResult(action, result, terminology, "row", m);
    if (result._tag === "Failure") {
      onFailure?.(action);
      return;
    }
    onSuccess?.(action, result.value);
  };

  return { actionPending, pendingAction, perform };
}

export function usePullRequestCloseBatch(
  onClosed: (entry: EnvironmentPullRequestEntry, reply: PullRequestSummary | undefined) => void,
) {
  const m = useMessages();
  const runAction = useAtomCommand(pullRequestEnvironment.runAction, { reportFailure: false });
  const pending = useRef(new Set<string>());
  const [closingKeys, setClosingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const close = async (entries: readonly EnvironmentPullRequestEntry[]) => {
    const batch = entries.filter((entry) => {
      const key = pullRequestEntryKey(entry);
      if (entry.state !== "open" || pending.current.has(key)) return false;
      pending.current.add(key);
      return true;
    });
    if (batch.length === 0) return;
    setClosingKeys(new Set(pending.current));
    const failures: string[] = [];
    const outcomes = await Promise.all(
      batch.map(async (entry) => {
        const result = await runAction({
          environmentId: entry.environmentId,
          input: {
            projectId: entry.projectId,
            host: entry.host,
            repository: entry.repository,
            number: entry.number,
            action: "close",
          },
        });
        pending.current.delete(pullRequestEntryKey(entry));
        setClosingKeys(new Set(pending.current));
        if (result._tag === "Failure") {
          failures.push(
            `#${entry.number}: ${readableFailure(squashAtomCommandFailure(result), m(actionMessages("pr").close.hint))}`,
          );
          return;
        }
        onClosed(entry, result.value);
        return true;
      }),
    );
    const closed = outcomes.filter(Boolean).length;
    toastManager.add({
      type: failures.length > 0 ? "error" : "success",
      title:
        failures.length > 0
          ? m(
              msg`${plural(
                { total: batch.length },
                {
                  one: part`Closed ${{ closed }} of ${{ total: batch.length }} pull request`,
                  other: part`Closed ${{ closed }} of ${{ total: batch.length }} pull requests`,
                },
              )}`,
            )
          : m(
              msg`${plural(
                { closed },
                {
                  one: part`Closed ${{ closed }} pull request`,
                  other: part`Closed ${{ closed }} pull requests`,
                },
              )}`,
            ),
      ...(failures.length > 0 ? { description: failures.slice(0, 3).join("\n") } : {}),
    });
  };
  return { close, closingKeys };
}

export interface PullRequestThreadTask {
  prompt: string;
  reviewComments?: ReadonlyArray<ReviewCommentContext>;
}

export function writeHandoffToComposer(
  target: ScopedThreadRef | DraftId,
  task: PullRequestThreadTask,
) {
  const store = useComposerDraftStore.getState();
  const draft = store.getComposerDraft(target);
  const next = appendHandoff(
    { prompt: draft?.prompt ?? "", reviewComments: draft?.reviewComments ?? [] },
    task,
  );
  store.setPrompt(target, next.prompt);
  store.setReviewComments(target, next.reviewComments);
}

type PreparedCheckout = Awaited<
  ReturnType<ReturnType<typeof usePreparePullRequestThreadAction>["run"]>
>;
type DraftCheckoutResult = PreparedCheckout | { readonly _tag: "Cancelled" };

/**
 * Moves the draft opened for a checkout onto it once it is ready, keeping whatever the user
 * typed meanwhile. A send from that draft waits for this so it starts in the checkout.
 */
export function prepareDraftCheckout(
  draftId: DraftId,
  projectRef: ScopedProjectRef,
  mode: "local" | "worktree",
  checkout: Promise<PreparedCheckout>,
  signal?: AbortSignal,
): Promise<DraftCheckoutResult> {
  const { promise: result, resolve, reject } = Promise.withResolvers<DraftCheckoutResult>();
  const onAbort = () => resolve({ _tag: "Cancelled" });
  // A local checkout keeps moving the project's own ref, so its draft waits for it even when dismissed.
  if (mode === "worktree") signal?.addEventListener("abort", onAbort, { once: true });
  checkout
    .then(
      (prepared) => {
        signal?.removeEventListener("abort", onAbort);
        if (!isCurrent() || signal?.aborted) return resolve({ _tag: "Cancelled" });
        if (prepared._tag === "Failure") return resolve(prepared);
        const { branch, worktreePath, pullRequest } = prepared.value;
        // A waiting send resumes right after this and must render the checkout first.
        flushSync(() =>
          useComposerDraftStore.getState().setDraftThreadContext(draftId, {
            branch,
            worktreePath,
            envMode: worktreePath === null ? "local" : "worktree",
            workspaceExplicit: true,
            // The draft carries the pull request until its first send makes it a thread, which links it.
            checkoutPullRequest: { url: pullRequest.url, branch },
          }),
        );
        resolve(prepared);
      },
      (error) => {
        signal?.removeEventListener("abort", onAbort);
        if (!isCurrent() || signal?.aborted) return resolve({ _tag: "Cancelled" });
        reject(error);
      },
    )
    .catch(reject);
  const isCurrent = trackPendingDraftCheckout(
    draftId,
    projectRef,
    result.then((prepared) => prepared._tag === "Success"),
  );
  return result;
}

export type PullRequestHandoffDetail = Pick<
  PullRequestDetail,
  "projectId" | "workspaceRoot" | "url"
>;

type HandoffOptions = { environmentId: EnvironmentId } & (
  | { detail: PullRequestHandoffDetail | null; panel?: never }
  | {
      detail: Pick<PullRequestHandoffDetail, "projectId" | "url"> | null;
      panel: {
        projectId: ProjectId;
        checkoutRoot: string | null;
        terminology: ChangeRequestTerminology;
        attachTarget: ScopedThreadRef | DraftId | null;
      };
    }
);

export function usePullRequestHandoffs(input: HandoffOptions) {
  const { environmentId, detail, panel } = input;
  const m = useMessages();
  const newThread = useNewThreadHandler();
  const cwd =
    input.panel === undefined ? (input.detail?.workspaceRoot ?? null) : input.panel.checkoutRoot;
  const prepareThread = usePreparePullRequestThreadAction({ environmentId, cwd });
  const attachTarget = panel?.attachTarget ?? null;
  // Serialize all handoffs because they check out the same pull request.
  const [handoff, setHandoff] = useState<string | null>(null);
  // Prompt links hand over a URL alone, so the URL is what names the host.
  const terminology =
    panel?.terminology ??
    (
      (detail && sourceControlClients.findByChangeRequestUrl(detail.url)) ||
      sourceControlClients.get(undefined)
    ).changeRequest;

  const term = changeRequestTermKind(terminology);

  // Questions must not change checkouts or create worktrees.
  const openThreadWithTask = async (
    projectRef: ReturnType<typeof scopeProjectRef>,
    task: PullRequestThreadTask,
  ): Promise<{ draftId: DraftId } | null> => {
    const session = await newThread(projectRef).catch(() => null);
    if (session === null) return null;
    writeHandoffToComposer(session.draftId, task);
    return session;
  };

  const startAsk = async (
    kind: string,
    task: PullRequestThreadTask,
    onOpened?: (draftId: DraftId) => void,
  ) => {
    if (!detail || handoff !== null) return;
    if (attachTarget !== null) {
      writeHandoffToComposer(attachTarget, task);
    } else {
      setHandoff(kind);
      const projectRef = scopeProjectRef(environmentId, panel?.projectId ?? detail.projectId);
      const opened = await openThreadWithTask(projectRef, task);
      setHandoff(null);
      if (opened === null) {
        toastManager.add({
          type: "error",
          title: m(msg("Could not open a thread")),
          description: m(msg("Try again from the project, or open a thread first.")),
        });
        return;
      }
      onOpened?.(opened.draftId);
    }
    toastManager.add({
      type: "success",
      title: attachTarget !== null ? m(msg("Added to the composer")) : m(msg("Asked in a thread")),
      description:
        task.prompt.length > 0
          ? m(msg("The question is in the composer. Read it over, then send."))
          : m(
              msg`The ${select(
                { term },
                {
                  mr: "merge request",
                  cr: "change request",
                  other: "pull request",
                },
              )} is in the composer. Type your question, then send.`,
            ),
    });
  };

  const startHandoff = async (
    kind: string,
    task: PullRequestThreadTask | null,
    mode: "worktree" | "local" = "worktree",
    options?: { readonly preclaimed?: boolean },
  ) => {
    // A caller that loads its task first claims the handoff before the load.
    const preclaimed = options?.preclaimed === true;
    const releaseClaim = () => {
      if (preclaimed) setHandoff((current) => (current === kind ? null : current));
    };
    if (!detail || (!preclaimed && handoff !== null)) return releaseClaim();
    if (attachTarget !== null && task !== null) {
      releaseClaim();
      writeHandoffToComposer(attachTarget, task);
      toastManager.add({
        type: "success",
        title: m(msg("Added to the composer")),
        description: m(msg("The task is in the composer. Read it over, then send.")),
      });
      return;
    }

    if (panel) {
      if (
        cwd === null ||
        !prepareThread.isAllowed ||
        !readEnvironmentScope(environmentId, AuthSourceControlWriteScope)
      )
        return releaseClaim();
      if (
        mode === "worktree" &&
        !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
      )
        return releaseClaim();
    }
    if (!preclaimed) setHandoff(kind);
    const cancel = new AbortController();
    // Explicit timeouts survive toast updates and would pin the result after loading.
    const toastId = toastManager.add({
      type: "loading",
      title: m(
        msg`Preparing the ${select(
          { term },
          {
            mr: "merge request",
            cr: "change request",
            other: "pull request",
          },
        )} checkout...`,
      ),
      onClose: () => {
        cancel.abort();
      },
    });
    const projectRef = scopeProjectRef(environmentId, panel?.projectId ?? detail.projectId);
    // Checkout setup requires the thread to exist first.
    const opened = await newThread(projectRef).catch(() => null);
    if (cancel.signal.aborted) return setHandoff(null);
    if (opened === null) {
      setHandoff(null);
      toastManager.update(toastId, {
        type: "error",
        title: m(msg("Could not open a thread for the checkout")),
        description: m(msg("Try again from the project, or open a thread first.")),
      });
      return "failed";
    }
    const checkout = prepareThread.run({
      reference: detail.url,
      mode,
      threadId: opened.threadId,
    });
    const prepared = await prepareDraftCheckout(
      opened.draftId,
      projectRef,
      mode,
      checkout,
      cancel.signal,
    );
    if (cancel.signal.aborted || prepared._tag === "Cancelled") {
      if (!cancel.signal.aborted) toastManager.close(toastId);
      // Dismissal frees the draft, but the server checkout runs on and a retry would race it.
      void checkout.then(
        () => setHandoff(null),
        () => setHandoff(null),
      );
      return;
    }
    setHandoff(null);
    if (prepared._tag === "Failure") {
      toastManager.update(toastId, {
        type: "error",
        title: m(
          msg`Could not prepare the ${select(
            { term },
            {
              mr: "merge request",
              cr: "change request",
              other: "pull request",
            },
          )} checkout`,
        ),
        description: checkoutFailureDescription(
          isAtomCommandInterrupted(prepared) ? undefined : squashAtomCommandFailure(prepared),
          m,
        ),
      });
      return "failed";
    }
    if (task === null) {
      toastManager.update(
        toastId,
        prepared.value.isOnPullRequestHead
          ? {
              type: "success",
              title: mode === "local" ? m(msg("Checked out here")) : m(msg("Checked out")),
              description:
                mode === "local"
                  ? m(
                      msg`This repository is on the ${select(
                        { term },
                        {
                          mr: "merge request",
                          cr: "change request",
                          other: "pull request",
                        },
                      )}'s branch, with a thread open on it.`,
                    )
                  : m(
                      msg`The ${select(
                        { term },
                        {
                          mr: "merge request",
                          cr: "change request",
                          other: "pull request",
                        },
                      )} is in its own worktree, with a thread open on it.`,
                    ),
            }
          : offHeadPullRequestCheckoutToast(terminology, m),
      );
      return;
    }
    writeHandoffToComposer(opened.draftId, task);
    toastManager.update(
      toastId,
      prepared.value.isOnPullRequestHead
        ? {
            type: "success",
            title: m(msg("Checkout ready")),
            description: m(msg("The task is in the composer. Read it over, then send.")),
          }
        : offHeadPullRequestCheckoutToast(terminology, m),
    );
  };

  return {
    handoff,
    setHandoff,
    startAsk,
    startHandoff,
    prepareThread,
    canCheckoutHere: cwd !== null && prepareThread.isAllowed,
  };
}
