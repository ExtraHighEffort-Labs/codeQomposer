import {
  type OrchestratorMcpTarget,
  type ProjectId,
  type ProjectRole,
  type RoleError,
  type ServerProvider,
  type ServerSettings,
  type ServerSettingsError,
  TicketError,
} from "@t3tools/contracts";
import {
  type LegacyProjectSettingsFields,
  resolveProjectSettings,
} from "@t3tools/shared/projectSettings";
import {
  canReviewSwarm,
  canStandAsReviewer,
  reviewerReadiness,
  standingReviewer,
} from "@t3tools/shared/swarmReviewer";
import { resolveRoleModelSelection } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { ProjectStoreV2Error } from "../orchestration-v2/ProjectStore.ts";
import type { ProjectOperationError } from "../project/ProjectService.ts";
import type { RoleStore } from "../roles/RoleStore.ts";
import type { ServerSettingsService } from "../serverSettings.ts";
import type { TeamReviewers } from "../workflows/TicketStore.ts";

type ProjectFailure = ProjectStoreV2Error | ProjectOperationError;

export interface ReviewerSources {
  readonly roles: Pick<RoleStore["Service"], "team">;
  readonly settings: Pick<ServerSettingsService["Service"], "getSettings" | "managedPolicy">;
  readonly providers: Effect.Effect<readonly ServerProvider[]>;
  readonly project: (
    projectId: ProjectId,
  ) => Effect.Effect<LegacyProjectSettingsFields | null, ProjectFailure>;
}

const unreadable = () =>
  new TicketError({ message: "Could not read the project's team. Retry the request." });

/** The role's saved model, or the one its own chat would start with. Options never come from the Lead. */
const roleTarget = Effect.fn("TicketReviewerRole.target")(function* (
  { settings, providers, project }: ReviewerSources,
  role: ProjectRole,
  current: ServerSettings,
): Effect.fn.Return<OrchestratorMcpTarget | null, ProjectFailure> {
  const { projectId } = role;
  const selection = resolveRoleModelSelection({
    explicitSelection: role.modelSelection,
    providers: yield* providers,
    managedPolicy: settings.managedPolicy,
    settings: resolveProjectSettings(current, projectId, yield* project(projectId)).settings,
    projectId,
    now: DateTime.toEpochMillis(yield* DateTime.now),
  });
  return (
    selection && {
      providerInstanceId: selection.instanceId,
      model: selection.model,
      options: selection.options ?? [],
    }
  );
});

/** Who can review a new Swarm. Undefined when that is unknown, which never stops the Swarm. */
export const teamReviewers = Effect.fn("TicketReviewerRole.team")(
  function* (
    sources: ReviewerSources,
    projectId: ProjectId,
  ): Effect.fn.Return<TeamReviewers | undefined, ProjectFailure | RoleError | ServerSettingsError> {
    const settings = yield* sources.settings.getSettings;
    if (!settings.features.roles) return { roleIds: [] };
    const { roles } = yield* sources.roles.team({ projectId });
    const roleIds = roles.filter(canReviewSwarm).map(({ id }) => id);
    const role = standingReviewer(roles);
    if (!role) return { roleIds };
    const target = yield* roleTarget(sources, role, settings);
    const readiness = reviewerReadiness(
      {
        settings,
        providers: yield* sources.providers,
        managedPolicy: sources.settings.managedPolicy,
      },
      projectId,
      target?.providerInstanceId,
    );
    // Every task would wait for a review this agent refuses to give.
    return canStandAsReviewer(readiness) ? { roleIds, standing: { roleId: role.id } } : { roleIds };
  },
  Effect.catch((error) =>
    Effect.logWarning("Could not check the team for a Swarm reviewer", { error }).pipe(
      Effect.as(undefined),
    ),
  ),
);

/** A saved reviewer may have been archived or changed to a different job. */
export const requireReviewer = Effect.fn("TicketReviewerRole.require")(function* (
  roles: Pick<RoleStore["Service"], "team">,
  projectId: ProjectId,
  roleId: string,
) {
  const team = yield* roles.team({ projectId }).pipe(Effect.mapError(unreadable));
  const role = team.roles.find(({ id }) => id === roleId);
  if (role && canReviewSwarm(role)) return role;
  return yield* new TicketError({
    message: `${role?.name ?? "This Swarm's reviewer"} is no longer eligible to review this Swarm. Ask the user to choose another reviewer on the Swarm board.`,
  });
});

/** The role behind one review, with the model it runs on. */
export const reviewingRole = Effect.fn("TicketReviewerRole.reviewing")(function* (
  sources: ReviewerSources,
  projectId: ProjectId,
  roleId: string,
) {
  const settings = yield* sources.settings.getSettings.pipe(Effect.mapError(unreadable));
  if (!settings.features.roles) {
    return yield* new TicketError({
      message:
        "This Swarm's reviewer is a team role, and Agent Team is off. Ask the user to turn it on or choose another reviewer on the Swarm board.",
    });
  }
  const role = yield* requireReviewer(sources.roles, projectId, roleId);
  const target = yield* roleTarget(sources, role, settings).pipe(Effect.mapError(unreadable));
  if (target) return { role, target };
  return yield* new TicketError({
    message: `${role.name} has no model. Ask the user to choose one for the role or on the Swarm board.`,
  });
});
