import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { PreviewFeedbackElement, PreviewVersionFrame } from "./preview.ts";

export const DesignSnapshotId = Schema.String.check(Schema.isUUID());
export type DesignSnapshotId = typeof DesignSnapshotId.Type;

export const DesignFileName = Schema.Literals(["index.html", "DESIGN.md", "tokens.css"]);
export type DesignFileName = typeof DesignFileName.Type;

/** Zero until something is written. */
export const DesignRevision = NonNegativeInt;
export type DesignRevision = typeof DesignRevision.Type;

export const DESIGN_FILE_MAX_CHARS = 256_000;

const DesignAppearance = Schema.Literals(["light", "dark"]);

export const ThreadDesign = Schema.Struct({ mode: Schema.Literals(["design", "code"]) });
export type ThreadDesign = typeof ThreadDesign.Type;

/** Absent on an ordinary turn. */
export const RunDesign = Schema.Union([
  Schema.Struct({ mode: Schema.Literal("design") }),
  Schema.Struct({
    mode: Schema.Literal("code"),
    referenceSnapshotId: DesignSnapshotId,
    /** The build leads a Swarm. Absent when the agent builds the design itself. */
    swarm: Schema.optionalKey(Schema.Literal(true)),
  }),
]);
export type RunDesign = typeof RunDesign.Type;

/** Whether a turn can lead or edit a Swarm: an ordinary one, or a design build that asked for it. */
export const allowsSwarm = (design: RunDesign | undefined) =>
  design === undefined || (design.mode === "code" && design.swarm === true);

/** Marks pins as made on a design; null is the unsaved draft. */
export const DesignPinSource = Schema.Struct({ number: Schema.NullOr(PositiveInt) });
export type DesignPinSource = typeof DesignPinSource.Type;

/** The value of an element's `data-od-id` attribute. */
export const DesignElementId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/));
export type DesignElementId = typeof DesignElementId.Type;

export const DesignFinding = Schema.Struct({
  rule: TrimmedNonEmptyString,
  severity: Schema.Literals(["error", "warning", "info"]),
  message: TrimmedNonEmptyString,
  designId: Schema.optionalKey(DesignElementId),
});
export type DesignFinding = typeof DesignFinding.Type;

const DesignSnapshotName = TrimmedNonEmptyString.check(Schema.isMaxLength(80));

export const DesignSnapshot = Schema.Struct({
  id: DesignSnapshotId,
  /** D2 is 2. Never reused. */
  number: PositiveInt,
  name: Schema.optionalKey(DesignSnapshotName),
  createdAt: IsoDateTime,
  createdBy: Schema.Literals(["user", "agent"]),
  runId: Schema.NullOr(RunId),
  appearance: DesignAppearance,
  /** Null until its pictures exist, or when no capture browser is available. */
  previewVersionId: Schema.NullOr(Schema.String.check(Schema.isUUID())),
  /** Set on a copy handed to another role's chat: where it was designed, with its details there. */
  source: Schema.optionalKey(
    Schema.Struct({
      threadId: ThreadId,
      number: PositiveInt,
      /** The name it last arrived with. The copy was renamed since when its own name differs. */
      name: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type DesignSnapshot = typeof DesignSnapshot.Type;

export const DesignToken = Schema.Struct({
  name: Schema.String.check(Schema.isPattern(/^--[A-Za-z0-9_-]{1,64}$/)),
  value: Schema.String.check(Schema.isMaxLength(256)),
  kind: Schema.Literals(["color", "length", "font", "other"]),
  /** Whether the page uses it, directly or through another variable. Absent when unknown. */
  used: Schema.optionalKey(Schema.Boolean),
});
export type DesignToken = typeof DesignToken.Type;

/** The whole state on every change; never includes HTML. */
export const DesignState = Schema.Struct({
  threadId: ThreadId,
  revision: DesignRevision,
  /** Identity of the draft files. Undo can return to an earlier value, and metadata edits leave it alone. */
  draftRevision: Schema.optionalKey(DesignRevision),
  files: Schema.Array(Schema.Struct({ file: DesignFileName, bytes: NonNegativeInt })),
  /** Oldest first. */
  snapshots: Schema.Array(DesignSnapshot),
  referenceSnapshotId: Schema.NullOr(DesignSnapshotId),
  tokens: Schema.Array(DesignToken),
  findings: Schema.Array(DesignFinding),
  canUndo: Schema.Boolean,
  canRedo: Schema.Boolean,
  /** Changes when an agent asks to show the tab; a dismissed value stays dismissed. */
  openRequestId: Schema.NullOr(Schema.String),
});
export type DesignState = typeof DesignState.Type;

export const DesignStarterId = Schema.Literals([
  "default",
  "warm-editorial",
  "minimal-saas",
  "dashboard",
]);
export type DesignStarterId = typeof DesignStarterId.Type;

const DesignTokenEdit = Schema.Struct({
  name: DesignToken.fields.name,
  // These characters could end the declaration and add CSS after it.
  value: DesignToken.fields.value.check(Schema.isPattern(/^[^;{}<]*$/)),
});

export const DesignEditAction = Schema.Union([
  Schema.TaggedStruct("set-text", {
    designId: DesignElementId,
    text: Schema.String.check(Schema.isMaxLength(10_000)),
  }),
  Schema.TaggedStruct("set-link", {
    designId: DesignElementId,
    href: Schema.String.check(Schema.isMaxLength(2_048)),
  }),
  /** Moves an element beside another one, or into one that holds no elements yet. */
  Schema.TaggedStruct("move", {
    designId: DesignElementId,
    place: Schema.Literals(["before", "after", "inside"]),
    targetId: DesignElementId,
  }),
  Schema.TaggedStruct("set-tokens", { tokens: Schema.Array(DesignTokenEdit) }),
  Schema.TaggedStruct("start", {
    starter: DesignStarterId,
    /** Takes the starter's style too, in place of the style files already here. */
    replaceStyle: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.TaggedStruct("restore", { snapshotId: DesignSnapshotId }),
  Schema.TaggedStruct("rename-snapshot", {
    snapshotId: DesignSnapshotId,
    name: DesignSnapshotName,
  }),
  Schema.TaggedStruct("delete-snapshot", { snapshotId: DesignSnapshotId }),
  Schema.TaggedStruct("undo", {}),
  Schema.TaggedStruct("redo", {}),
  /** Clears the draft. Snapshots stay, and undo brings the draft back. */
  Schema.TaggedStruct("discard", {}),
]);
export type DesignEditAction = typeof DesignEditAction.Type;

export class DesignError extends Schema.TaggedError<DesignError>()("DesignError", {
  reason: Schema.Literals([
    "not-found",
    "conflict",
    "invalid",
    "too-large",
    "unsupported",
    "storage",
    "capture",
  ]),
  /** One user-facing sentence, shown verbatim. */
  detail: TrimmedNonEmptyString,
}) {
  override get message(): string {
    return this.detail;
  }
}

export const DesignSubscribeInput = Schema.Struct({ threadId: ThreadId });
export type DesignSubscribeInput = typeof DesignSubscribeInput.Type;

export const DesignReadFileInput = Schema.Struct({
  threadId: ThreadId,
  file: DesignFileName,
  /** The working draft when absent. */
  snapshotId: Schema.optionalKey(DesignSnapshotId),
});
export type DesignReadFileInput = typeof DesignReadFileInput.Type;

export const DesignReadFileResult = Schema.Struct({
  content: Schema.String,
  revision: DesignRevision,
});
export type DesignReadFileResult = typeof DesignReadFileResult.Type;

export const DesignEditInput = Schema.Struct({
  threadId: ThreadId,
  expectedRevision: DesignRevision,
  action: DesignEditAction,
});
export type DesignEditInput = typeof DesignEditInput.Type;

export const DesignSnapshotInput = Schema.Struct({
  threadId: ThreadId,
  expectedRevision: DesignRevision,
  name: Schema.optionalKey(DesignSnapshotName),
  appearance: DesignAppearance,
});
export type DesignSnapshotInput = typeof DesignSnapshotInput.Type;

export const DesignCaptureSnapshotInput = Schema.Struct({
  threadId: ThreadId,
  snapshotId: DesignSnapshotId,
});
export type DesignCaptureSnapshotInput = typeof DesignCaptureSnapshotInput.Type;

const DesignFrameSide = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4_096 }));

export const DesignCaptureFrameInput = Schema.Struct({
  threadId: ThreadId,
  /** The working draft when absent. */
  snapshotId: Schema.optionalKey(DesignSnapshotId),
  revision: DesignRevision,
  width: DesignFrameSide,
  height: DesignFrameSide,
  scrollX: Schema.Finite,
  scrollY: Schema.Finite,
  appearance: DesignAppearance,
});
export type DesignCaptureFrameInput = typeof DesignCaptureFrameInput.Type;

export const DesignFrame = Schema.Struct({
  frame: PreviewVersionFrame,
  elements: Schema.Array(
    Schema.Struct({
      tag: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,31}$/)),
      designId: DesignElementId,
      rect: PreviewFeedbackElement.fields.rect,
      styles: PreviewFeedbackElement.fields.styles,
    }),
  ),
});
export type DesignFrame = typeof DesignFrame.Type;

const DesignRepoFile = Schema.Literals(["DESIGN.md", "tokens.css"]);

export const DesignSaveToRepoInput = Schema.Struct({
  threadId: ThreadId,
  revision: DesignRevision,
  files: Schema.Array(DesignRepoFile),
  overwrite: Schema.Boolean,
});
export type DesignSaveToRepoInput = typeof DesignSaveToRepoInput.Type;

export const DesignSaveToRepoResult = Schema.Struct({
  written: Schema.Array(DesignRepoFile),
  /** Files the project already has, left alone because `overwrite` was false. */
  conflicts: Schema.Array(DesignRepoFile),
});
export type DesignSaveToRepoResult = typeof DesignSaveToRepoResult.Type;
