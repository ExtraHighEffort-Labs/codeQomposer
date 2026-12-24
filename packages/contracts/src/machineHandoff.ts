import * as Schema from "effect/Schema";
import {
  AuthSessionId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { PreviewTabId } from "./preview.ts";

export const MACHINE_HANDOFF_DRAFT_MAX_LENGTH = 32_000;
const MACHINE_HANDOFF_PATH_MAX_LENGTH = 1_024;
export const MACHINE_HANDOFF_SOURCE_LABEL_MAX_LENGTH = 120;

export const MachineHandoffId = Schema.String.check(Schema.isUUID());
export type MachineHandoffId = typeof MachineHandoffId.Type;

export const MachineHandoffTool = Schema.Literals(["files", "preview", "terminal", "agent"]);
export type MachineHandoffTool = typeof MachineHandoffTool.Type;

const isDotSegment = (segment: string) => segment === "." || segment === "..";

/** Workspace-relative POSIX path with no drive prefix, URL scheme, traversal or control chars. */
export const MachineHandoffFilePath = Schema.String.check(
  Schema.isNonEmpty(),
  Schema.isMaxLength(MACHINE_HANDOFF_PATH_MAX_LENGTH),
  Schema.makeFilter(
    (value: string) =>
      (value.trim().length > 0 &&
        !/[\p{Cc}\\:]/u.test(value) &&
        value.split("/").every((segment) => segment !== "" && !isDotSegment(segment))) ||
      "Use a workspace-relative file path with forward slashes.",
  ),
);
export type MachineHandoffFilePath = typeof MachineHandoffFilePath.Type;

export const MachineHandoffFile = Schema.Struct({
  path: MachineHandoffFilePath,
  line: Schema.NullOr(PositiveInt),
});
export type MachineHandoffFile = typeof MachineHandoffFile.Type;

export const MachineHandoffPreviewTabId = PreviewTabId.check(
  Schema.makeFilter(
    (value: string) =>
      (!/:\/\//.test(value) && !/[\p{Cc}\s]/u.test(value)) || "Use a preview tab id, not a URL.",
  ),
);

export const MachineHandoffDraft = Schema.String.check(
  Schema.isMaxLength(MACHINE_HANDOFF_DRAFT_MAX_LENGTH),
);

export const MachineHandoffSourceLabel = TrimmedNonEmptyString.check(
  Schema.isMaxLength(MACHINE_HANDOFF_SOURCE_LABEL_MAX_LENGTH),
);

export const MachineHandoffInput = Schema.Struct({
  id: MachineHandoffId,
  targetSessionId: AuthSessionId,
  projectId: ProjectId,
  threadId: ThreadId,
  tool: MachineHandoffTool,
  file: Schema.NullOr(MachineHandoffFile),
  previewTabId: Schema.NullOr(MachineHandoffPreviewTabId),
  draft: Schema.NullOr(MachineHandoffDraft),
  sinceMs: NonNegativeInt,
  timeline: Schema.optionalKey(
    Schema.Struct({
      rowId: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
      atEnd: Schema.Boolean,
      offsetWithinRow: Schema.Finite.check(
        Schema.isBetween({ minimum: -1_000_000, maximum: 1_000_000 }),
      ),
      scrollOffset: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000_000 })),
    }),
  ),
});
export type MachineHandoffInput = typeof MachineHandoffInput.Type;

export const MachineHandoff = Schema.Struct({
  ...MachineHandoffInput.fields,
  sentAtMs: NonNegativeInt,
  sourceLabel: MachineHandoffSourceLabel,
});
export type MachineHandoff = typeof MachineHandoff.Type;

export const MachineHandoffInboxInput = Schema.Struct({});
export type MachineHandoffInboxInput = typeof MachineHandoffInboxInput.Type;

export const MachineHandoffDismissInput = Schema.Struct({
  id: MachineHandoffId,
});
export type MachineHandoffDismissInput = typeof MachineHandoffDismissInput.Type;

export const MachineHandoffErrorReason = Schema.Literals([
  "invalid-input",
  "not-found",
  "target-unavailable",
  "conflict",
  "capacity-exceeded",
  "unavailable",
]);
export type MachineHandoffErrorReason = typeof MachineHandoffErrorReason.Type;

export class MachineHandoffError extends Schema.TaggedError<MachineHandoffError>()(
  "MachineHandoffError",
  {
    reason: MachineHandoffErrorReason,
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}
