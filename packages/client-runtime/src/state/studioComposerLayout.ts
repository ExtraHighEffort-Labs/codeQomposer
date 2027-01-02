import {
  type FeatureSettings,
  type ProjectRole,
  resolveStudioRecipient,
  type RoleCardDraft,
  type SaveRoleInput,
  studioMessageBody,
} from "@t3tools/contracts";

import { patchRole, type RolePatch } from "./roleCards.ts";

/** Project work the compact composer leads to. The Room decides what each one opens. */
export type StudioBrowseSurface = "design" | "preview" | "pr";

export const studioBrowseSurfaces = ({
  design,
}: Pick<FeatureSettings, "design">): readonly StudioBrowseSurface[] =>
  design ? ["design", "preview", "pr"] : ["preview", "pr"];

export type StudioComposerNotice = "failed" | "problem" | "route";

/**
 * Errors need a line of their own. When typing hides the placeholder, the compact composer
 * keeps a chosen recipient or a running turn's delivery mode visible beside the message.
 */
export function studioComposerNotice({
  failed,
  problem,
  running,
  roles,
  text,
  recipient,
}: {
  readonly failed: boolean;
  /** The message as written reaches nobody, or is too long. */
  readonly problem: boolean;
  /** The recipient is in a turn now. */
  readonly running: boolean;
  readonly roles: readonly ProjectRole[];
  readonly text: string;
  readonly recipient: ProjectRole | null;
}): StudioComposerNotice | null {
  if (failed) return "failed";
  if (problem) return "problem";
  if (!recipient) return null;
  if (running) return "route";
  const byDefault = resolveStudioRecipient(roles, ".");
  const expected = "role" in byDefault && byDefault.role.id === recipient.id;
  const mentioned = studioMessageBody(roles, text) !== text;
  return expected || mentioned ? null : "route";
}

/** What a role can work in. A mode whose feature was turned off stays while the role uses it. */
export const studioRoleModes = (
  current: RoleCardDraft["workspaceMode"],
  features: Pick<FeatureSettings, "design" | "swarm">,
): readonly RoleCardDraft["workspaceMode"][] =>
  (["code", "design", "swarm"] as const).filter(
    (mode) => mode === "code" || mode === current || features[mode],
  );

/** The role as last saved from here, until the team's own update catches up with it. */
export const newestRole = (role: ProjectRole, answered: ProjectRole | null): ProjectRole =>
  answered && answered.id === role.id && answered.revision > role.revision ? answered : role;

/** Pass the role the person was shown, so a save over someone else's edit is refused. */
export const studioRoleSave = (
  role: ProjectRole,
  patch: Pick<RolePatch, "modelSelection" | "workspaceMode">,
): SaveRoleInput => ({
  projectId: role.projectId,
  role: patchRole(role, patch),
  expectedRevision: role.revision,
});
