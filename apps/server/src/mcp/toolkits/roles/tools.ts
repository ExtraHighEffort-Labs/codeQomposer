import {
  OrchestratorMcpFailure,
  ProposeRoleHandoffInput,
  RoleCardDraft,
  RoleHandoff,
  ThreadId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import { ThreadManagementService } from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const common = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [McpInvocationContext.McpInvocationContext, ThreadManagementService],
};

export const RolesToolkit = Toolkit.make(
  Tool.make("role_list", {
    ...common,
    description: "Project roles. current is yours.",
    success: Schema.Struct({
      current: Schema.String,
      note: Schema.optionalKey(Schema.String),
      roles: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          name: Schema.String,
          workspaceMode: RoleCardDraft.fields.workspaceMode,
          permissionMode: RoleCardDraft.fields.permissionMode,
          summary: Schema.String,
          /** The role's shared chat, where it works and what its shared turns changed. */
          chat: Schema.optionalKey(
            Schema.Struct({
              threadId: ThreadId,
              status: Schema.String,
              branch: Schema.NullOr(Schema.String),
              worktreePath: Schema.NullOr(Schema.String),
              changedFiles: Schema.Array(
                Schema.Struct({
                  path: Schema.String,
                  added: Schema.Number,
                  removed: Schema.Number,
                }),
              ),
              moreFiles: Schema.optionalKey(Schema.Number),
            }),
          ),
        }),
      ),
    }),
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.OpenWorld, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutRole),
  Tool.make("role_propose_handoff", {
    ...common,
    description:
      "Give self-contained work to a role_list ID. Pending or updated awaits user approval. Cite only known commits, verified Swarm tasks and notes.",
    parameters: ProposeRoleHandoffInput.mapFields(
      Struct.omit(["projectId", "threadId", "designSnapshotId", "designSwarm", "receiptLeadId"]),
    ),
    success: Schema.Struct({
      handoffId: Schema.String,
      targetRoleId: Schema.String,
      status: Schema.Union([RoleHandoff.fields.status, Schema.Literal("updated")]),
    }),
  })
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, false)
    .annotate(Tool.OpenWorld, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutRoleHandoff),
);
