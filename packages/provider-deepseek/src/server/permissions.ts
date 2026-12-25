import type { ModelSelection } from "@t3tools/contracts";
import type { AcpAdapterFlavor } from "@t3tools/provider-acp/server/adapter";
import {
  type AcpPermissionDisposition,
  acpPermissionDisposition,
  unknownRecord,
} from "@t3tools/provider-acp/server/clientPolicy";
import type { ProviderAdapterRuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";
import { getModelSelectionStringOptionValue } from "@t3tools/shared/model";
import type * as Path from "effect/Path";
import type { RequestPermissionRequest } from "effect-acp/compat";

export const PERMISSIONS_OPTION_ID = "permissions";

/** Harness's presets. `default` is whatever the user's Harness profile says, so it can be any. */
export type HarnessPreset = "read-only" | "workspace-write" | "danger-full-access" | "default";
const RANK = {
  "read-only": 0,
  "workspace-write": 1,
  "danger-full-access": 2,
  default: 2,
} as const satisfies Record<HarnessPreset, number>;

export const isPreset = (value: unknown): value is HarnessPreset =>
  typeof value === "string" && Object.hasOwn(RANK, value);

export const PERMISSION_CHOICES = [
  {
    value: "match",
    label: "Match access mode",
    description:
      "Supervised is read-only, Auto-accept edits writes in the workspace, Full access is not confined.",
    isDefault: true,
  },
  {
    value: "read-only",
    label: "Read-only",
    description: "Harness asks before every write, also in a wider access mode.",
  },
  {
    value: "workspace-write",
    label: "Workspace write",
    description: "Harness writes in the workspace and asks for anything wider.",
  },
  {
    value: "default",
    label: "Harness default",
    description: "The preset in your own Harness profile. Used only with Full access.",
  },
];

/**
 * The widest preset an access mode allows. Supervised is `read-only` because that is the only
 * preset in which Harness asks before it edits a file.
 */
export function presetCeiling(policy: ProviderAdapterRuntimePolicy): HarnessPreset {
  const sandbox = unknownRecord(policy.sandboxPolicy)?.type;
  if (sandbox !== undefined) {
    return sandbox === "workspaceWrite" &&
      (policy.approvalPolicy === "never" || policy.runtimeMode !== "approval-required")
      ? "workspace-write"
      : sandbox === "dangerFullAccess" && policy.runtimeMode === "full-access"
        ? "danger-full-access"
        : "read-only";
  }
  if (policy.approvalPolicy !== undefined && policy.approvalPolicy !== "never") return "read-only";
  switch (policy.runtimeMode) {
    case "full-access":
      return "danger-full-access";
    case "auto":
    case "auto-accept-edits":
      return "workspace-write";
    case "approval-required":
      return "read-only";
  }
}

/** Planning stays read-only in every access mode, so a plan cannot change files by itself. */
export const presetForPolicy = (policy: ProviderAdapterRuntimePolicy): HarnessPreset =>
  policy.interactionMode === "plan" ? "read-only" : presetCeiling(policy);

export function selectedPreset(selection: ModelSelection): HarnessPreset | undefined {
  const value = getModelSelectionStringOptionValue(selection, PERMISSIONS_OPTION_ID);
  return isPreset(value) ? value : undefined;
}

/** The user's own choice can narrow the access mode and never widen it. */
export const narrowPreset = (
  allowed: HarnessPreset,
  selected: HarnessPreset | undefined,
): HarnessPreset =>
  selected !== undefined && RANK[selected] <= RANK[allowed] ? selected : allowed;

export const isPresetWithin = (current: unknown, ceiling: HarnessPreset): boolean =>
  isPreset(current) && RANK[current] <= RANK[ceiling];

/**
 * Harness sends the path as the model wrote it beside the file's full path. An approval lists every
 * path it finds, so one file would look like two.
 */
export function nameFilesOnce(
  request: RequestPermissionRequest,
  cwd: string,
  path: Path.Path,
): RequestPermissionRequest {
  const rawInput = unknownRecord(request.toolCall.rawInput);
  const written = rawInput?.["file_path"];
  if (typeof written !== "string") return request;
  const file = path.resolve(cwd, written);
  const location = request.toolCall.locations?.find(
    (candidate) => path.relative(file, candidate.path) === "",
  );
  return location === undefined
    ? request
    : {
        ...request,
        toolCall: { ...request.toolCall, rawInput: { ...rawInput, file_path: location.path } },
      };
}

const isPlanReview = (request: RequestPermissionRequest) =>
  request.options.some((option) => option.optionId === "approve-plan");

/**
 * A finished plan becomes the app's plan card, which the user reviews without time pressure and
 * starts as a turn of its own. Dismissing Harness's own review ends the turn there, with no
 * further model request. "Keep planning" would send the model back to work.
 */
export const answerableOptions: NonNullable<AcpAdapterFlavor["answerablePermissionOptions"]> = (
  request,
) => (isPlanReview(request) ? [] : request.options);

export function harnessPermissionDisposition(
  policy: ProviderAdapterRuntimePolicy,
  request: RequestPermissionRequest,
): AcpPermissionDisposition {
  if (isPlanReview(request)) return "deny";
  const disposition = acpPermissionDisposition(policy, request);
  const reads = request.toolCall.kind === "read" || request.toolCall.kind === "search";
  return policy.interactionMode === "plan" && disposition === "allow" && !reads
    ? "ask"
    : disposition;
}
