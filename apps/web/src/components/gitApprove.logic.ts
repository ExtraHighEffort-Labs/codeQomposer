import type { GitStackedAction, VcsStatusResult } from "@t3tools/contracts";
import { changeRequestTerminologyFor } from "@t3tools/client-runtime/state/vcs";
import { mSource, msg, select } from "gt-react";

import type { MessageResolver } from "../i18n/messages";
import { changeRequestTermKind } from "./pullRequest/changeRequestTerm";

/** What approving a change does next. Every step that commits asks for the files and message first. */
export type ApproveStep =
  | {
      readonly kind: "commit";
      readonly action: Extract<GitStackedAction, "commit" | "commit_push" | "commit_push_pr">;
      /** Commits on a branch made for it, instead of the one checked out. */
      readonly newBranch: boolean;
    }
  | { readonly kind: "run"; readonly action: Extract<GitStackedAction, "push" | "create_pr"> }
  | { readonly kind: "publish" }
  | {
      readonly kind: "view";
      readonly target: "panel" | "browser";
      readonly url: string;
      readonly number: number;
    };

export interface ApproveOption {
  readonly label: string;
  /** Null when it can't be done now; `hint` then says why. */
  readonly step: ApproveStep | null;
  readonly hint: string;
}

export interface ApproveActions {
  readonly main: ApproveOption;
  /** On the default branch: the same work on its own branch, with a pull request. */
  readonly newBranch: ApproveOption | null;
  /** The branch's open pull request, unless `main` already opens it. */
  readonly view: ApproveOption | null;
}

export function resolveApproveActions(
  status: VcsStatusResult | null,
  access: { readonly busy: boolean; readonly canWrite: boolean },
  resolve: MessageResolver = mSource,
): ApproveActions {
  const term = changeRequestTermKind(changeRequestTerminologyFor(status));
  const approvePush = resolve(msg("Approve & push"));
  const approveCommit = resolve(msg("Approve & commit"));
  const only = (main: ApproveOption): ApproveActions => ({ main, newBranch: null, view: null });
  const refuse = (label: string, hint: string) => only({ label, step: null, hint });

  if (!status) return refuse(resolve(msg("Approve")), resolve(msg("Checking Git…")));
  if (!status.isRepo) {
    return refuse(resolve(msg("Approve")), resolve(msg("This project does not use Git yet.")));
  }

  const branch = status.refName;
  const dirty = status.hasWorkingTreeChanges;
  const ahead = status.aheadCount > 0;
  const openPr = status.pr?.state === "open" ? status.pr : null;
  const hostHasPullRequests = status.sourceControlProvider?.kind !== "unknown";

  const actions = ((): ApproveActions => {
    if (branch === null) {
      return refuse(
        resolve(msg("Approve")),
        resolve(msg("No branch is checked out. Choose or create one first.")),
      );
    }
    if (!status.hasPrimaryRemote) {
      return only(
        dirty
          ? {
              label: approveCommit,
              step: { kind: "commit", action: "commit", newBranch: false },
              hint: resolve(
                msg`Commit on ${{ branch }}. This project has no "origin" remote, so nothing is pushed.`,
              ),
            }
          : {
              label: resolve(msg("Publish repository")),
              step: { kind: "publish" },
              hint: resolve(msg('This project has no "origin" remote yet.')),
            },
      );
    }
    const view: ApproveOption | null = openPr && {
      label: resolve(
        msg`View ${select({ term }, { mr: "MR", cr: "change request", other: "PR" })}`,
      ),
      step: { kind: "view", target: "panel", url: openPr.url, number: openPr.number },
      hint: resolve(
        msg`Open the ${select({ term }, { mr: "merge request", cr: "change request", other: "pull request" })} for ${{ branch }}`,
      ),
    };
    if (status.behindCount > 0) {
      const behind = resolve(msg("The remote has newer commits. Pull them before you push."));
      return {
        main: dirty
          ? {
              label: approveCommit,
              step: { kind: "commit", action: "commit", newBranch: false },
              hint: behind,
            }
          : { label: approvePush, step: null, hint: behind },
        newBranch: null,
        view,
      };
    }
    if (openPr && view) {
      if (!dirty && !ahead) return only(view);
      return {
        main: {
          label: resolve(
            msg`Approve & update ${select({ term }, { mr: "MR", cr: "change request", other: "PR" })}`,
          ),
          step: dirty
            ? { kind: "commit", action: "commit_push", newBranch: false }
            : { kind: "run", action: "push" },
          hint: resolve(
            msg`Push to ${{ branch }}, which updates its ${select({ term }, { mr: "merge request", cr: "change request", other: "pull request" })}`,
          ),
        },
        newBranch: null,
        view,
      };
    }
    if (status.isDefaultRef) {
      if (!dirty && !ahead) {
        return refuse(approvePush, resolve(msg`Nothing to commit or push on ${{ branch }}.`));
      }
      const newBranch = hostHasPullRequests
        ? resolve(
            msg`Create a branch & open a ${select({ term }, { mr: "MR", cr: "change request", other: "PR" })}`,
          )
        : resolve(msg("Commit on a new branch"));
      return {
        main: {
          label: approvePush,
          step: dirty
            ? { kind: "commit", action: "commit_push", newBranch: false }
            : { kind: "run", action: "push" },
          hint: dirty
            ? resolve(msg`Commit, then push to ${{ branch }} on the remote`)
            : resolve(msg`Push your commits to ${{ branch }} on the remote`),
        },
        newBranch: dirty
          ? {
              label: newBranch,
              step: {
                kind: "commit",
                action: hostHasPullRequests ? "commit_push_pr" : "commit_push",
                newBranch: true,
              },
              hint: resolve(msg`Leaves ${{ branch }} as it is`),
            }
          : {
              label: newBranch,
              step: null,
              hint: resolve(
                msg`Everything is already committed on ${{ branch }}. Create a branch in the branch picker, then approve there.`,
              ),
            },
        view: null,
      };
    }
    if (!hostHasPullRequests) {
      if (!dirty && !ahead) {
        return refuse(approvePush, resolve(msg`Nothing to commit or push on ${{ branch }}.`));
      }
      return only({
        label: approvePush,
        step: dirty
          ? { kind: "commit", action: "commit_push", newBranch: false }
          : { kind: "run", action: "push" },
        hint: resolve(
          msg`Push to ${{ branch }}. Pull requests are not supported for this remote's host.`,
        ),
      });
    }
    const label = resolve(
      msg`Approve & ${select({ term }, { mr: "MR", cr: "change request", other: "PR" })}`,
    );
    if (dirty) {
      return only({
        label,
        step: { kind: "commit", action: "commit_push_pr", newBranch: false },
        hint: resolve(
          msg`Commit and push ${{ branch }}, then open a ${select({ term }, { mr: "merge request", cr: "change request", other: "pull request" })}`,
        ),
      });
    }
    return ahead || (status.aheadOfDefaultCount ?? 0) > 0
      ? only({
          label,
          step: { kind: "run", action: "create_pr" },
          hint: resolve(
            msg`Push ${{ branch }} and open a ${select({ term }, { mr: "merge request", cr: "change request", other: "pull request" })}`,
          ),
        })
      : refuse(label, resolve(msg`Nothing to commit or push on ${{ branch }}.`));
  })();

  const reason = access.busy
    ? resolve(msg("Git action in progress."))
    : access.canWrite
      ? null
      : resolve(msg("This connection cannot change source control."));
  if (reason === null) return actions;
  const hold = (option: ApproveOption): ApproveOption =>
    option.step === null || option.step.kind === "view"
      ? option
      : { ...option, step: null, hint: reason };
  return {
    main: hold(actions.main),
    newBranch: actions.newBranch && hold(actions.newBranch),
    view: actions.view,
  };
}
