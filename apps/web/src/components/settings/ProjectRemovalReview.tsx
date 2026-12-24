import { useId, useRef, useState } from "react";
import { T, useGT, useMessages, plural, part, n } from "gt-react";
import { CircleAlertIcon, FolderIcon, FolderXIcon, LayersIcon, Trash2Icon } from "lucide-react";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  isListedThreadLineage,
  resolveEnvironmentMachineKind,
} from "@t3tools/contracts";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import { mapAtomCommandResult, settlePromise } from "@t3tools/client-runtime/state/runtime";
import {
  scopeProjectRef,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { useEnvironmentsWithScope } from "../../state/session";
import { checkProjectAccess, reportProjectFailure } from "../../hooks/useProjectGroupUpdate";
import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import {
  refreshArchivedThreadsForEnvironment,
  useRemovalArchives,
} from "../../lib/archivedThreadsState";
import { releaseProjectDraftUploads } from "../../lib/composerDraftUploads";
import {
  isProjectOverviewPathname,
  type SidebarProjectGroupMember,
  type SidebarProjectSnapshot,
} from "../../sidebarProjectGrouping";
import { useEnvironments } from "../../state/environments";
import { useThreadShells, waitForProjectRemoval } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { readUnloadedThreadCount } from "../../state/olderSettledShelf";
import { setRemovingThreadKeys } from "../../state/removingThreads";
import { isThreadRoutePathname } from "../../threadRoutes";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Button } from "../ui/button";
import { Dialog, DialogPanel, DialogPopup } from "../ui/dialog";
import { forgetMainAppPages } from "../sidebar/mainAppLocation";
import { planRemovalReview, removalChoices, removalReviewKey } from "./ProjectSettingsPanel.logic";
import { settingsScopeEnvironmentLabels, settingsScopeProjectMachines } from "./settingsScopeAxis";

const focusOnMount = (element: HTMLElement | null) => element?.focus();

interface RemovalReviewState {
  /** The checkout whose own Remove opened the review, or null for the project's. */
  readonly checkoutKey: string | null;
  /** The environment chosen when the project is on several, or every one of them. */
  readonly choice: EnvironmentId | "all" | null;
  /** The checkouts the review listed when it was last read; a change since makes it stale. */
  readonly reviewed: string;
  readonly acknowledged: string | null;
}

export default function ProjectRemovalReview({
  group,
  allMembers: registrations,
  sameNamed,
  checkoutKey = null,
  id,
  onClose: closeReview,
  onRemoved,
  onStatus,
  dialog = false,
}: {
  group: SidebarProjectSnapshot;
  allMembers?: readonly SidebarProjectGroupMember[];
  sameNamed: readonly SidebarProjectSnapshot[];
  checkoutKey?: string | null;
  id?: string;
  onClose: () => void;
  onRemoved: (members: readonly SidebarProjectGroupMember[]) => void | Promise<void>;
  onStatus?: (status: { tone: "busy" | "ok"; text: string } | null) => void;
  dialog?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const allMembers = registrations ?? group.memberProjects;
  const generatedId = useId();
  const reviewId = id ?? generatedId;
  const { environments } = useEnvironments();
  const environmentById = new Map(
    environments.map((environment) => [environment.environmentId, environment]),
  );
  const environmentName = (member: SidebarProjectGroupMember) => {
    const environment = environmentById.get(member.environmentId);
    return environment
      ? settingsScopeEnvironmentLabels(environment, environments).primary
      : (member.environmentLabel ?? member.environmentId);
  };
  const editableIds = useEnvironmentsWithScope(allMembers, AuthOrchestrationOperateScope);
  const threads = useThreadShells();
  const deleteProject = useOrchestrationCommand(projectEnvironment.delete, {
    reportFailure: false,
  });
  const busyRef = useRef(false);
  const choices = removalChoices(group.memberProjects);
  const targetOf = (checkoutKey: string | null, choice: RemovalReviewState["choice"]) =>
    checkoutKey !== null
      ? group.memberProjects.filter((member) => member.physicalProjectKey === checkoutKey)
      : choices.length <= 1 || choice === "all"
        ? group.memberProjects
        : (choices.find((entry) => entry.environmentId === choice)?.members ?? []);
  const [review, setReview] = useState<RemovalReviewState>(() => ({
    checkoutKey,
    choice: null,
    reviewed: removalReviewKey(targetOf(checkoutKey, null)),
    acknowledged: null,
  }));
  const target = targetOf(review.checkoutKey, review.choice);
  const stale = review.reviewed !== "" && review.reviewed !== removalReviewKey(target);
  const targetName = review.checkoutKey ? (target[0]?.workspaceRoot ?? "") : group.displayName;
  const targetPlaces = [...new Set(target.map(environmentName))];
  const offlineMember = target.find(
    (member) => environmentById.get(member.environmentId)?.connection.phase !== "connected",
  );
  const targetThreads = threads.filter((thread) =>
    target.some(
      (member) => member.environmentId === thread.environmentId && member.id === thread.projectId,
    ),
  );
  const archiveIds = [...new Set(target.map((member) => member.environmentId))].filter(
    (id) => editableIds.has(id) && environmentById.get(id)?.connection.phase === "connected",
  );
  const archive = useRemovalArchives(archiveIds);
  const archived = archive.snapshots.flatMap(({ environmentId, snapshot }) =>
    snapshot.threads
      .filter((thread) =>
        target.some(
          (member) => member.environmentId === environmentId && member.id === thread.projectId,
        ),
      )
      .map(({ id, projectId, lineage }) => ({ id, projectId, lineage, environmentId })),
  );
  const reviewedThreads = [
    ...new Map(
      [...archived, ...targetThreads].map(
        (thread) =>
          [scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)), thread] as const,
      ),
    ).values(),
  ];
  const ready = target.length > 0 && !stale && !archive.failed && !archive.pending;
  const plan = planRemovalReview({
    target,
    allMembers,
    threads: reviewedThreads,
    unloadedThreadCount: target.length ? readUnloadedThreadCount(target, threads) : 0,
  });
  const running = targetThreads.some((thread) => threadRuntimeIsActive(thread.runtime));
  const contents = JSON.stringify([
    plan.conversations,
    reviewedThreads.map((thread) => [thread.environmentId, thread.id]).toSorted(),
  ]);
  const acknowledged = plan.conversations > 0 && review.acknowledged === contents;
  const live = {
    name: group.displayName,
    choices,
    needsChoice: review.checkoutKey === null && choices.length > 1,
    target,
    targetName,
    targetPlaces,
    stale,
    ready,
    plan,
    acknowledged,
  };
  // Conversations and checkouts leave the lists one by one while they are deleted, so the
  // review keeps showing what was confirmed until the removal ends.
  const [confirmed, setConfirmed] = useState<{ text: string; review: typeof live } | null>(null);
  const removing = confirmed !== null;
  const shown = confirmed?.review ?? live;
  const blocker = removing
    ? null
    : stale
      ? gt`The checkouts changed after this review opened. Review again before removing anything.`
      : target.length === 0
        ? live.needsChoice
          ? gt`Choose which environment to remove it from.`
          : gt`This checkout is no longer available in the selected project and environment.`
        : !target.every((member) => editableIds.has(member.environmentId))
          ? gt`This connection cannot change this project.`
          : offlineMember
            ? gt`Connect ${{ environment: environmentName(offlineMember) }} and try again.`
            : archive.failed
              ? gt`Could not check archived conversations.`
              : archive.pending
                ? gt`Checking archived conversations…`
                : running
                  ? gt`Stop running threads in this project before deleting it.`
                  : plan.conversations > 0 && !acknowledged
                    ? gt`Confirm above that its conversations are deleted too.`
                    : null;
  /** A member leaves the list only after its machine confirms the deletion. */
  const removeMembers = async (members: ReadonlyArray<SidebarProjectGroupMember>) => {
    if (checkProjectAccess(members, gt`Failed to remove project`, m)) return false;

    const draftStore = useComposerDraftStore.getState();
    const remainingMember = allMembers.find(
      (candidate) =>
        !members.some(
          (member) =>
            member.environmentId === candidate.environmentId && member.id === candidate.id,
        ),
    );
    for (const member of members) {
      if (checkProjectAccess([member], gt`Failed to remove project`, m)) return false;
      const memberThreads = reviewedThreads.filter(
        (thread) => thread.environmentId === member.environmentId && thread.projectId === member.id,
      );
      const olderSettledCount = readUnloadedThreadCount([member], threads);
      const result = mapAtomCommandResult(
        await deleteProject({
          environmentId: member.environmentId,
          input: {
            projectId: member.id,
            force: acknowledged && (memberThreads.length > 0 || olderSettledCount > 0),
            reviewedThreads: {
              threadIds: memberThreads
                .filter((thread) => isListedThreadLineage(thread.lineage))
                .map((thread) => thread.id),
              olderSettledCount,
            },
          },
        }),
        () => undefined,
      );
      if (result._tag === "Failure") {
        reportProjectFailure(gt`Failed to remove "${{ title: member.title }}"`, result, m);
        refreshArchivedThreadsForEnvironment(member.environmentId);
        return false;
      }
      const projectRef = scopeProjectRef(member.environmentId, member.id);
      await waitForProjectRemoval(projectRef);
      releaseProjectDraftUploads(
        projectRef,
        memberThreads.map((thread) => scopeThreadRef(thread.environmentId, thread.id)),
      );
      // A checkout holds its ordinary draft plus one draft per conversation group; move them all.
      if (remainingMember) {
        const drafts = Object.entries(useComposerDraftStore.getState().draftThreadsByThreadKey);
        for (const [draftId, draft] of drafts) {
          if (draft.environmentId !== member.environmentId || draft.projectId !== member.id)
            continue;
          if (draft.promotedTo) continue;
          draftStore.setDraftThreadContext(DraftId.make(draftId), {
            projectRef: scopeProjectRef(remainingMember.environmentId, remainingMember.id),
            environmentSelection: "manual",
            loadBalancedEnvironmentId: null,
          });
        }
      }
      draftStore.clearProjectDraftThreadId(projectRef);
    }
    return true;
  };

  const confirmRemoval = async () => {
    if (blocker || busyRef.current || target.length === 0) return;
    const environment = targetPlaces.join(", ");
    const text = gt`Removing ${{ name: targetName }} from ${{ environment }}. It stays listed until ${{ environment }} confirms.`;
    busyRef.current = true;
    setConfirmed({ text, review: live });
    onStatus?.({ tone: "busy", text });
    setRemovingThreadKeys(
      new Set(
        reviewedThreads.map((thread) =>
          scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
        ),
      ),
    );
    const result = await settlePromise(() => removeMembers(target));
    busyRef.current = false;
    setConfirmed(null);
    if (result._tag === "Failure" || !result.value) {
      if (result._tag === "Failure") reportProjectFailure(gt`Failed to remove project`, result, m);
      onStatus?.(null);
      setRemovingThreadKeys(null);
      return;
    }
    onStatus?.({
      tone: "ok",
      text: gt`Removed ${{ name: targetName }} from ${{ environment }}. Files on disk were not touched.`,
    });
    forgetMainAppPages(
      (pathname) =>
        reviewedThreads.some((thread) =>
          isThreadRoutePathname(pathname, scopeThreadRef(thread.environmentId, thread.id)),
        ) ||
        (plan.leavesProject && isProjectOverviewPathname(pathname, group.projectKey)),
    );
    await onRemoved(target);
    setRemovingThreadKeys(null);
  };
  const confirmLabel = removing
    ? gt`Removing…`
    : shown.plan.leavesProject
      ? dialog
        ? gt`Delete project`
        : gt`Remove project`
      : review.checkoutKey
        ? gt`Remove checkout`
        : shown.targetPlaces.length === 1
          ? gt`Remove from ${{ environment: shown.targetPlaces[0]! }}`
          : gt`Remove checkouts`;
  const keptPlaces = removalChoices(shown.plan.kept);
  const content = (
    <div
      id={reviewId}
      className="s2-c08-review"
      role="group"
      aria-labelledby={`${reviewId}-title`}
      data-stale={shown.stale || undefined}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || removing) return;
        event.preventDefault();
        event.stopPropagation();
        closeReview();
      }}
    >
      <h3 id={`${reviewId}-title`} ref={focusOnMount} tabIndex={-1} className="s2-c08-review-title">
        {shown.needsChoice
          ? gt`Remove ${{ name: shown.targetName }} from which environment?`
          : dialog
            ? gt`Delete ${{ name: shown.targetName }} from ${{ environment: shown.targetPlaces.join(", ") }}?`
            : gt`Remove ${{ name: shown.targetName }} from ${{ environment: shown.targetPlaces.join(", ") }}?`}
      </h3>
      {shown.needsChoice ? (
        <fieldset className="s2-c08-registrations" disabled={removing}>
          <legend className="sr-only">
            <T>Environment to remove it from</T>
          </legend>
          {shown.choices.map((choice) => {
            const environment = environmentById.get(choice.environmentId);
            return (
              <label key={choice.environmentId} className="s2-c08-registration">
                <input
                  type="radio"
                  name={`${reviewId}-choice`}
                  checked={review.choice === choice.environmentId}
                  onChange={() =>
                    setReview({
                      ...review,
                      choice: choice.environmentId,
                      reviewed: removalReviewKey(choice.members),
                      acknowledged: null,
                    })
                  }
                />
                <EnvironmentMachineIcon
                  aria-hidden
                  kind={resolveEnvironmentMachineKind(environment?.serverConfig ?? null)}
                  className="size-4 shrink-0"
                />
                <span className="s2-c08-registration-text">
                  <span>
                    {environmentName(choice.members[0]!)}
                    {environment?.connection.phase !== "connected" ? (
                      <span className="s2-c08-chip">
                        <T>Offline</T>
                      </span>
                    ) : null}
                  </span>
                  {choice.members.map((member) => (
                    <code key={member.physicalProjectKey}>{member.workspaceRoot}</code>
                  ))}
                </span>
              </label>
            );
          })}
          <label className="s2-c08-registration">
            <input
              type="radio"
              name={`${reviewId}-choice`}
              checked={review.choice === "all"}
              onChange={() =>
                setReview({
                  ...review,
                  choice: "all",
                  reviewed: removalReviewKey(group.memberProjects),
                  acknowledged: null,
                })
              }
            />
            <LayersIcon aria-hidden className="size-4 shrink-0" />
            <span className="s2-c08-registration-text">
              <span>{gt`All environments`}</span>
            </span>
          </label>
        </fieldset>
      ) : null}
      {shown.stale ? (
        <div className="s2-c08-stale">
          <p>
            <CircleAlertIcon aria-hidden />
            <span>
              <T>Nothing will be removed from this review.</T>
            </span>
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              setReview({
                ...review,
                reviewed: removalReviewKey(target),
                acknowledged: null,
              })
            }
          >
            <T>Review again</T>
          </Button>
        </div>
      ) : null}
      {archive.failed && !shown.stale && !removing && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => archiveIds.forEach(refreshArchivedThreadsForEnvironment)}
        >
          <T>Try again</T>
        </Button>
      )}
      {shown.ready ? (
        <div className="s2-c08-review-grid">
          <section className="s2-c08-effects" aria-labelledby={`${reviewId}-removed`}>
            <h4 id={`${reviewId}-removed`}>{gt`Will be removed`}</h4>
            <ul>
              {shown.target.map((member) => (
                <li key={member.physicalProjectKey}>
                  <FolderIcon aria-hidden />
                  <span>
                    {environmentName(member)} <code>{member.workspaceRoot}</code>
                  </span>
                </li>
              ))}
              <li>
                <Trash2Icon aria-hidden />
                <span>
                  {shown.plan.conversations === 0
                    ? gt`No conversations to delete`
                    : gt`${plural(
                        { count: shown.plan.conversations },
                        {
                          one: part`${n} conversation is deleted`,
                          other: part`${n} conversations are deleted`,
                        },
                      )}`}
                </span>
              </li>
              {shown.plan.leavesProject ? (
                <li>
                  <FolderXIcon aria-hidden />
                  <span>{gt`${{ name: shown.name }} leaves the sidebar and pickers`}</span>
                </li>
              ) : null}
            </ul>
          </section>
          <section className="s2-c08-effects" data-keep="" aria-labelledby={`${reviewId}-kept`}>
            <h4 id={`${reviewId}-kept`}>{gt`Will be kept`}</h4>
            <ul>
              {keptPlaces.flatMap((place) =>
                place.members.map((member) => (
                  <li key={member.physicalProjectKey}>
                    <EnvironmentMachineIcon
                      aria-hidden
                      kind={resolveEnvironmentMachineKind(
                        environmentById.get(member.environmentId)?.serverConfig ?? null,
                      )}
                    />
                    <span>
                      {environmentName(member)} <code>{member.workspaceRoot}</code>
                    </span>
                  </li>
                )),
              )}
              {sameNamed.map((other) => (
                <li key={other.projectKey}>
                  <FolderIcon aria-hidden />
                  <span>
                    {gt`${{ name: other.displayName }} on ${{ environment: settingsScopeProjectMachines(other, environments).join(", ") }}, a separate project`}
                  </span>
                </li>
              ))}
              <li>
                <FolderIcon aria-hidden />
                <span>
                  <T>Files and folders on disk, and their Git branches</T>
                </span>
              </li>
            </ul>
          </section>
        </div>
      ) : null}
      {shown.ready && shown.plan.conversations > 0 ? (
        <label className="s2-c08-force">
          <input
            type="checkbox"
            checked={shown.acknowledged}
            disabled={removing}
            onChange={(event) =>
              setReview({ ...review, acknowledged: event.currentTarget.checked ? contents : null })
            }
          />
          <span>
            {gt`${plural(
              { count: shown.plan.conversations },
              {
                one: part`Also delete ${n} conversation. This can't be undone.`,
                other: part`Also delete ${n} conversations. This can't be undone.`,
              },
            )}`}
          </span>
        </label>
      ) : null}
      {dialog && confirmed && (
        <p className="s2-c08-status" role="status">
          {confirmed.text}
        </p>
      )}
      <div className="s2-c08-actions">
        <Button size="sm" variant="outline" disabled={removing} onClick={closeReview}>
          {gt`Keep ${{ name: shown.name }}`}
        </Button>
        <Button
          size="sm"
          variant="destructive"
          aria-disabled={blocker !== null || removing || undefined}
          aria-describedby={blocker ? `${reviewId}-blocker` : undefined}
          onClick={() => void confirmRemoval()}
        >
          <Trash2Icon aria-hidden />
          {confirmLabel}
        </Button>
      </div>
      {blocker ? (
        <p id={`${reviewId}-blocker`} className="s2-c08-blocker">
          {blocker}
        </p>
      ) : null}
    </div>
  );
  if (!dialog) return content;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busyRef.current) closeReview();
      }}
    >
      <DialogPopup
        showCloseButton={false}
        aria-labelledby={`${reviewId}-title`}
        initialFocus={false}
      >
        <DialogPanel>{content}</DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
