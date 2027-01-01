import { useAtomValue } from "@effect/atom-react";
import { isReasoningSelect } from "@t3tools/client-runtime/model-traits";
import type { ProjectRole, TicketReviewer } from "@t3tools/contracts";
import { getProviderOptionCurrentLabel } from "@t3tools/shared/model";
import {
  canReviewSwarm,
  canStandAsReviewer,
  type ReviewerReadiness,
  reviewerReadiness,
  standingReviewer,
} from "@t3tools/shared/swarmReviewer";
import { useGT, useMessages } from "gt-react";
import { ChevronRightIcon, TriangleAlertIcon } from "lucide-react";
import { useId } from "react";

import { useFeatures } from "~/state/features";
import { useManagedPolicy } from "~/state/managedPolicy";
import { formatEnvironmentQueryError } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { ticketEnvironment } from "~/state/tickets";
import { useAtomCommand } from "~/state/use-atom-command";
import { getDisplayModelName } from "../chat/providerIconUtils";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { getTraitsSectionVisibility } from "../chat/TraitsPicker";
import { RoleAvatar } from "../roles/RoleIdentity";
import { RoleRecipient } from "../roles/RoleRecipientSelect";
import { useRoleModel } from "../roles/useRoleModel";
import { useRoles } from "../roles/useRoles";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { TicketModelPicker, useTicketModelChoice } from "./TicketModelPicker";
import type { BoardProps, ModelTarget } from "./TicketsPanel.logic";

/** A role's file name never holds a colon. */
const NO_ROLE = ":none";

/**
 * The team roles that can review, and what the board's own reviewer runs on. Without one, the
 * agent described is the role that would review by default.
 */
function useTeamReviewer({ threadRef, projectId, board }: BoardProps) {
  const { environmentId } = threadRef;
  const supported = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.swarmReviewerRoles === true,
  );
  const features = useFeatures(environmentId);
  const { team } = useRoles({ environmentId, projectId });
  const roleId = board.reviewer?.roleId;
  const role = team?.roles.find(({ id }) => id === roleId);
  const standing = supported && team ? standingReviewer(team.roles) : undefined;
  const described = board.reviewer ? role : standing;
  const { shown } = useRoleModel(environmentId, projectId, described?.modelSelection ?? null);
  const own: ModelTarget | null =
    described && shown
      ? {
          providerInstanceId: shown.instanceId,
          model: shown.model,
          // Without this the picker would show the Lead's options, which a role never takes.
          options: shown.options ?? [],
        }
      : null;
  const target = board.reviewer?.target ?? own;
  const choice = useTicketModelChoice({ threadRef, projectId }, target);
  const managedPolicy = useManagedPolicy(environmentId);
  const { settings, providers, selectedId } = choice;
  const readiness = reviewerReadiness(
    { settings, providers, managedPolicy },
    projectId,
    // Without a model the default role has no agent, and `choice` would describe the Lead's.
    board.reviewer || target ? selectedId : undefined,
  );
  return {
    supported,
    role,
    choice,
    readiness,
    roles: supported ? (team?.roles.filter(canReviewSwarm) ?? []) : [],
    standing,
    target,
    /** The server refuses these. A team that is still loading is not one of them. */
    gone:
      roleId !== undefined &&
      (!features.roles || (team !== null && !(role && canReviewSwarm(role)))),
  };
}

function ReviewerSummary({
  roleId,
  role,
  target,
  choice,
  readiness,
  gone,
}: {
  readonly roleId: string | undefined;
  readonly role: ProjectRole | undefined;
  readonly target: ModelTarget | null;
  readonly choice: ReturnType<typeof useTicketModelChoice>;
  readonly readiness: ReviewerReadiness;
  readonly gone: boolean;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const { entry, model, options } = choice;
  const option = entry?.models.find((item) => item.slug === model);
  const reasoning =
    entry && model
      ? getTraitsSectionVisibility({
          provider: entry.driverKind,
          models: entry.models,
          model,
          modelOptions: options,
          allowPromptInjectedEffort: false,
          resolve,
        }).selectDescriptors.find(isReasoningSelect)
      : undefined;
  const effort =
    entry && model
      ? getProviderOptionCurrentLabel(reasoning, { instanceId: entry.instanceId, model, options })
      : undefined;
  const label = [
    entry?.displayName ?? target?.providerInstanceId ?? target?.driverKind,
    option ? getDisplayModelName(option) : model,
    effort,
  ]
    .filter(Boolean)
    .join(" · ");
  // The Lead's model would be wrong here while the role is unread.
  const known = roleId === undefined || target !== null;
  const checking = known && !gone && readiness === "checking";
  const warning =
    gone || (known && readiness === "not-read-only")
      ? gt`Unavailable`
      : known && !checking && (readiness !== "ready" || !choice.ready)
        ? gt`Not ready`
        : null;
  return (
    <>
      {role && <RoleAvatar role={role} size="xs" />}
      {roleId !== undefined && (
        <bdi className="min-w-0 max-w-1/2 truncate">@{role?.name ?? roleId}</bdi>
      )}
      {known && entry && (
        <ProviderInstanceIcon
          driverKind={entry.driverKind}
          displayName={entry.displayName}
          acpRegistryAgentId={entry.acpRegistryAgentId}
          acpRegistryIconUrl={entry.acpRegistryIconUrl}
          size="compact"
        />
      )}
      {known && (
        <bdi className="min-w-0 truncate text-muted-foreground">{label || gt`Lead's model`}</bdi>
      )}
      {checking && <span className="shrink-0 text-muted-foreground">{gt`Checking…`}</span>}
      {warning && (
        <span className="inline-flex shrink-0 items-center gap-1 text-warning-foreground">
          <TriangleAlertIcon aria-hidden="true" className="size-3.5" />
          {warning}
        </span>
      )}
    </>
  );
}

export function TicketReviewerSetting(props: BoardProps) {
  const { threadRef, projectId, board } = props;
  const gt = useGT();
  const id = useId();
  const { environmentId, threadId } = threadRef;
  const { reviewer } = board;
  const allowed = useAtomValue(ticketEnvironment.reviewer.permissionAtom(environmentId));
  const resolve = useMessages();
  const save = useAtomCommand(ticketEnvironment.reviewer, { reportFailure: false });
  const { supported, role, roles, standing, target, choice, readiness, gone } =
    useTeamReviewer(props);
  if (!allowed && !reviewer) return null;
  // Older servers take a reviewer only once the spec exists.
  if (!board.spec && !supported) return null;
  const roleId = reviewer?.roleId;
  const standingFits = standing !== undefined && canStandAsReviewer(readiness);
  // Why a Swarm that would have started with a reviewer has none. A person's own Off needs no reason.
  const missed = !reviewer && !board.reviewerChosen && !standingFits ? standing : undefined;
  const described = reviewer
    ? !gone && (roleId === undefined || target !== null)
    : missed !== undefined;
  const unsafe = described && readiness === "not-read-only";
  const detail = unsafe ? choice.entry?.snapshot.design?.detail : undefined;

  async function change(next: TicketReviewer | null) {
    const result = await save({ environmentId, input: { threadId, reviewer: next } });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: formatEnvironmentQueryError(result.cause, resolve),
      });
    }
  }

  return (
    <section aria-label={gt`Independent reviewer`} className="rounded-lg border bg-card text-xs">
      <Collapsible>
        <div className="flex items-stretch">
          <CollapsibleTrigger className="group flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-lg ps-3 pe-1 text-start hover:bg-muted/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring pointer-coarse:min-h-11">
            <span className="shrink-0 font-medium">{gt`Reviewer`}</span>
            {reviewer ? (
              <ReviewerSummary
                roleId={roleId}
                role={role}
                target={target}
                choice={choice}
                readiness={readiness}
                gone={gone}
              />
            ) : (
              <span className="min-w-0 truncate text-muted-foreground">
                {missed ? gt`Off · @${{ name: missed.name }} unavailable` : gt`Off`}
              </span>
            )}
            <span className="ms-auto shrink-0">
              <ChevronRightIcon
                aria-hidden="true"
                className="size-3.5 text-muted-foreground motion-chevron group-hover:text-foreground group-data-panel-open:rotate-90 rtl:rotate-180"
              />
            </span>
          </CollapsibleTrigger>
          <label className={`flex items-center ps-2 pe-3 ${allowed ? "cursor-pointer" : ""}`}>
            <Switch
              checked={!!reviewer}
              disabled={!allowed}
              aria-label={gt`Independent reviewer`}
              aria-describedby={`${id}-hint`}
              onCheckedChange={(checked) =>
                void change(checked ? (standingFits ? { roleId: standing.id } : {}) : null)
              }
            />
          </label>
        </div>
        {/* Stays mounted while folded because the switch is described by the hint inside. */}
        <CollapsiblePanel keepMounted>
          <div className="grid grid-cols-1 gap-2 border-t px-3 py-2.5">
            <p id={`${id}-hint`} className="text-muted-foreground">
              {gt`A read-only agent checks each finished task, and every task then needs its pass.`}
            </p>
            {gone && (
              <p role="status" className="text-warning-foreground">
                {gt`This role can no longer review. Choose another reviewer to continue.`}
              </p>
            )}
            {missed && !unsafe && (
              <p className="text-muted-foreground">
                {gt`@${{ name: missed.name }} can't review because its provider isn't ready. Check it in Settings.`}
              </p>
            )}
            {unsafe && (
              <p className="text-warning-foreground">
                {gt`This provider can't keep the project read-only, so it can't review. Choose another model.`}
                {detail && <> {detail}</>}
              </p>
            )}
            {reviewer && (roles.length > 0 || roleId !== undefined) && (
              <div className="flex flex-wrap items-center gap-2">
                <span id={`${id}-role`} className="text-muted-foreground">
                  {gt`Team role`}
                </span>
                <Select
                  value={roleId ?? NO_ROLE}
                  disabled={!allowed}
                  onValueChange={(value) => {
                    if (value) void change(value === NO_ROLE ? {} : { roleId: value });
                  }}
                >
                  <SelectTrigger
                    size="compact"
                    variant="ghost"
                    aria-labelledby={`${id}-role`}
                    aria-describedby={role && !gone ? `${id}-role-hint` : undefined}
                  >
                    <SelectValue>
                      {role ? (
                        <RoleRecipient role={role} />
                      ) : roleId === undefined ? (
                        gt`No role`
                      ) : (
                        <bdi>@{roleId}</bdi>
                      )}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup alignItemWithTrigger={false}>
                    {roles.map((candidate) => (
                      <SelectItem key={candidate.id} value={candidate.id}>
                        <RoleRecipient role={candidate} />
                      </SelectItem>
                    ))}
                    <SelectItem value={NO_ROLE}>{gt`No role`}</SelectItem>
                  </SelectPopup>
                </Select>
                {role && !gone && (
                  <p id={`${id}-role-hint`} className="basis-full text-muted-foreground">
                    {gt`Follows this role's instructions. Its memory and chats stay out of the review.`}
                  </p>
                )}
              </div>
            )}
            {reviewer && described && (
              <div
                role="group"
                aria-labelledby={`${id}-model`}
                className="flex flex-wrap items-center gap-2"
              >
                <span id={`${id}-model`} className="text-muted-foreground">
                  {gt`Reviewer model`}
                </span>
                <TicketModelPicker
                  threadRef={threadRef}
                  projectId={projectId}
                  target={target}
                  disabled={!allowed}
                  unavailableMessage={gt`Reviewer provider isn't ready. Check Settings or choose another provider.`}
                  {...(roleId !== undefined && {
                    reset: reviewer.target ? gt`Use the role's model` : null,
                  })}
                  onPick={(picked) =>
                    void change({
                      ...(roleId !== undefined && { roleId }),
                      ...(picked && { target: picked }),
                    })
                  }
                />
              </div>
            )}
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </section>
  );
}
