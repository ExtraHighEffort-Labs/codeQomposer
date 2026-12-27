import * as Schema from "effect/Schema";

import { NonNegativeInt, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { RuntimeMode } from "./providerPolicy.ts";

export const ProjectAgentSetupInput = Schema.Struct({ projectId: ProjectId });
export type ProjectAgentSetupInput = typeof ProjectAgentSetupInput.Type;

const scope = Schema.Literals(["global", "project"]);

export const ProjectAgentSetupItem = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  scope,
  source: Schema.Literals(["managed", "detected"]),
  status: Schema.Literals(["enabled", "disabled", "detected", "error"]),
  // Null means the catalog is unavailable without starting a provider or server.
  tokens: Schema.NullOr(NonNegativeInt),
  toolCount: Schema.optionalKey(NonNegativeInt),
});
export type ProjectAgentSetupItem = typeof ProjectAgentSetupItem.Type;

export const ProjectAgentSetupSnapshot = Schema.Struct({
  projectId: ProjectId,
  instructions: Schema.Array(ProjectAgentSetupItem),
  skills: Schema.Array(ProjectAgentSetupItem),
  mcpServers: Schema.Array(ProjectAgentSetupItem),
  context: Schema.Struct({
    instructions: NonNegativeInt,
    skills: NonNegativeInt,
    tools: NonNegativeInt,
    system: NonNegativeInt,
    knowledgeMap: NonNegativeInt,
    knowledgeBudget: NonNegativeInt,
    total: NonNegativeInt,
  }),
  permissions: Schema.Struct({
    runtimeMode: RuntimeMode,
    runtimeScope: scope,
    browser: Schema.Boolean,
    browserScope: scope,
    device: Schema.Boolean,
    deviceScope: scope,
  }),
  problems: Schema.Array(Schema.String),
});
export type ProjectAgentSetupSnapshot = typeof ProjectAgentSetupSnapshot.Type;

export class ProjectAgentSetupError extends Schema.TaggedError<ProjectAgentSetupError>()(
  "ProjectAgentSetupError",
  { message: Schema.String },
) {}
