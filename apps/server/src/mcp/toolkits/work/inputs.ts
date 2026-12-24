import { ThreadWork, ThreadWorkReference } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const { title, format } = ThreadWork.fields;
const { threadId, artifactId, version } = ThreadWorkReference.fields;
const body = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256_000));
export const ArtifactInput = Schema.Struct({ title, format, body });
export const Edit = Schema.Struct({ artifactId, expectedVersion: version });
export const PAGE_CHARS = 16_000;
export const Read = Schema.Struct({
  artifactId,
  threadId: Schema.optionalKey(threadId),
  version: Schema.optionalKey(version),
  offset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(2), Schema.isLessThanOrEqualTo(PAGE_CHARS)),
  ),
});
export const Review = Schema.Struct({ target: ThreadWorkReference, body });
export const Verdict = Schema.Struct({
  ...Review.fields,
  verdict: Schema.Literals(["approved", "changes_requested"]),
});
export const Status = Schema.Struct({ title, body });
export const Receipt = Schema.Struct({ reference: ThreadWorkReference, message: Schema.String });
export const Document = Schema.Struct({
  ...ThreadWork.fields,
  reference: ThreadWorkReference,
  totalChars: Schema.Int,
  nextOffset: Schema.NullOr(Schema.Int),
});

export type Publication =
  | { kind: "artifact"; data: typeof ArtifactInput.Type; edit?: typeof Edit.Type }
  | { kind: "review_request"; data: typeof Review.Type }
  | { kind: "review"; data: typeof Verdict.Type }
  | { kind: "progress" | "blocker"; data: typeof Status.Type };
