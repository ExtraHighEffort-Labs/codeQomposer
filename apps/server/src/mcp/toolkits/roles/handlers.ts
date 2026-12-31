import { OrchestratorMcpFailure, type ProjectRole, type RoleError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { RoleService } from "../../../roles/RoleService.ts";
import { RoleStore } from "../../../roles/RoleStore.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { roleAccess } from "../../roleAccess.ts";
import { assertLiveCaller, readCaller, unavailable } from "../../threadAccess.ts";
import { RolesToolkit } from "./tools.ts";

const denied = () =>
  new OrchestratorMcpFailure({
    code: "capability_denied",
    message: "This thread cannot use that Agent Team tool.",
  });
const refused = ({ message }: RoleError) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

/** What the roles offered in Team are for. Applies while the role keeps that preset's mode. */
const PRESETS: Record<string, Pick<ProjectRole, "workspaceMode"> & { readonly work: string }> = {
  "lead-dev": { workspaceMode: "swarm", work: "Leads development, with a Swarm for larger work" },
  "product-qa": { workspaceMode: "code", work: "Sets acceptance criteria and tests the product" },
  "ui-designer": { workspaceMode: "design", work: "Designs the interface in Design mode" },
  reviewer: { workspaceMode: "code", work: "Reviews finished work" },
};
const WORK = {
  code: "Works on code in the project",
  design: "Designs UI in Design mode",
  swarm: "Plans and runs work with a Swarm",
} satisfies Record<ProjectRole["workspaceMode"], string>;

/** Built from the role's ID and modes. Its instructions are private to it and never go in. */
function roleSummary({ id, workspaceMode, permissionMode }: ProjectRole) {
  const readOnly = permissionMode === "read-only";
  const preset = Object.hasOwn(PRESETS, id) ? PRESETS[id] : undefined;
  const work =
    preset?.workspaceMode === workspaceMode
      ? preset.work
      : readOnly && workspaceMode === "code"
        ? "Reads code and reports back"
        : WORK[workspaceMode];
  return readOnly ? `${work}. Cannot edit files.` : `${work}.`;
}

const make = Effect.gen(function* () {
  const roles = yield* Effect.serviceOption(RoleStore);
  const service = yield* Effect.serviceOption(RoleService);
  const settings = yield* ServerSettings.ServerSettingsService;

  // Checked again here because the feature, binding or mode can change after the tool was listed.
  const authorize = Effect.fn("RolesToolkit.authorize")(function* (needed: "read" | "propose") {
    const context = yield* readCaller();
    const { scope, caller: thread } = context;
    if (!scope.thread || !thread || Option.isNone(roles)) return yield* denied();
    yield* assertLiveCaller(context);
    const { features } = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
    const role = features.roles ? yield* roleAccess(roles.value, thread, scope.thread) : undefined;
    if (!role?.roleId) return yield* denied();
    if (needed === "propose" && (role.access !== "propose" || thread.activeRunId === null)) {
      return yield* denied();
    }
    return {
      store: roles.value,
      projectId: thread.projectId,
      threadId: thread.id,
      current: role.roleId,
    };
  });

  return {
    role_list: McpToolAccess.readsAsCaller(() =>
      Effect.gen(function* () {
        const { store, projectId, current } = yield* authorize("read");
        const team = yield* store.team({ projectId }).pipe(Effect.mapError(unavailable));
        return {
          current,
          roles: team.roles
            .filter(({ archived }) => !archived)
            .map((role) => ({
              id: role.id,
              name: role.name,
              workspaceMode: role.workspaceMode,
              permissionMode: role.permissionMode,
              summary: roleSummary(role),
            })),
        };
      }),
    ),
    role_propose_handoff: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { projectId, threadId } = yield* authorize("propose");
        if (Option.isNone(service)) return yield* denied();
        const handoff = yield* service.value
          .propose({ ...input, projectId, threadId }, "agent")
          .pipe(Effect.mapError(refused));
        return {
          handoffId: handoff.id,
          targetRoleId: handoff.targetRoleId,
          status: handoff.status,
        };
      }),
    ),
  } satisfies McpToolAccess.Handlers<typeof RolesToolkit.tools>;
});

export const layer = McpToolAccess.toLayer(RolesToolkit, make);
