import {
  isNamedReviewer,
  type ProjectId,
  type ProjectRole,
  type ProviderInstanceId,
} from "@t3tools/contracts";

import { type ProjectModelSource, runnableProjectProviders } from "./usageLimits.ts";

type Role = Pick<
  ProjectRole,
  "archived" | "instructions" | "name" | "permissionMode" | "slug" | "workspaceMode"
>;

const REVIEWER_NAME = /(?<!p)review|audit|inspect|critic|quality|security|tester|\bqa\b/i;
const REVIEWS_WORK = /(?<!p)review|\baudit|\binspect|\bcritique|\bdefects?\b|\bvulnerabilit/i;

/**
 * Whether a role may be a Swarm's reviewer: it is read-only, or it is called a reviewer and does not
 * lead Swarms itself. The review runs in its own read-only chat, whatever the role's access. A
 * designer needs its own tools.
 */
export const canReviewSwarm = (role: Omit<Role, "instructions">) =>
  !role.archived &&
  role.workspaceMode !== "design" &&
  (role.permissionMode === "read-only" || (role.workspaceMode === "code" && isNamedReviewer(role)));

/**
 * The role that reviews a Swarm unless a person decides otherwise. Projects name their own roles,
 * so its access, name and own words decide. A read-only researcher is left out.
 */
export function standingReviewer<R extends Role>(roles: readonly R[]): R | undefined {
  const able = roles.filter(canReviewSwarm);
  return (
    able.find(isNamedReviewer) ??
    able.find(({ name }) => REVIEWER_NAME.test(name)) ??
    able.find(({ instructions }) => REVIEWS_WORK.test(instructions))
  );
}

export type ReviewerReadiness = "ready" | "checking" | "not-ready" | "not-read-only";

/**
 * Whether an agent can review here, as a read-only delegation decides it. "checking" has not
 * answered yet, so it can still go either way. The other two refuse every review until someone acts.
 */
export function reviewerReadiness(
  source: ProjectModelSource,
  projectId: ProjectId,
  instanceId: ProviderInstanceId | undefined,
): ReviewerReadiness {
  const provider = source.providers.find((candidate) => candidate.instanceId === instanceId);
  if (!provider?.enabled || provider.status === "error" || provider.status === "disabled") {
    return "not-ready";
  }
  // Until its first check, an agent reports a warning and that it is not installed.
  const checking = !provider.installed && provider.status === "warning";
  const checked = checking ? { ...provider, installed: true } : provider;
  if (!runnableProjectProviders({ ...source, providers: [checked] }, projectId).length) {
    return "not-ready";
  }
  const { design, showInteractionModeToggle } = provider;
  if (
    !design ||
    design.protection === "checked" ||
    showInteractionModeToggle === false ||
    provider.supportedRuntimeModes?.includes("approval-required") === false
  ) {
    return "not-read-only";
  }
  if (checking) return "checking";
  return design.available ? "ready" : "not-read-only";
}

/** A new Swarm may count on this agent without someone choosing it. */
export const canStandAsReviewer = (readiness: ReviewerReadiness) =>
  readiness === "ready" || readiness === "checking";
