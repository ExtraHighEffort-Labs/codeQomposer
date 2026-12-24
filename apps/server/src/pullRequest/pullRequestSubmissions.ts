import {
  PullRequestOperationError,
  type PullRequestSubmitReviewInput,
  type PullRequestThreadReplyInput,
} from "@t3tools/contracts";
import type { PullRequestProviderError } from "@t3tools/source-control-core/server/PullRequestProvider";
import * as Clock from "effect/Clock";
import * as Digest from "effect/crypto/Digest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as KeyValueStore from "effect/persistence/KeyValueStore";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type { SupportedProject } from "./PullRequestService.ts";

const receipts = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Finite));
const encodeSubmission = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const lifetime = Duration.toMillis(Duration.days(1));
const storeKey = "review-submissions-v1";

export const make = Effect.gen(function* () {
  const backing = yield* KeyValueStore.KeyValueStore;
  const digester = yield* Digest.Digest;
  const lock = yield* Semaphore.make(1);
  const digest = (text: string) =>
    digester.digest(Digest.sha256, new TextEncoder().encode(text)).pipe(Effect.map(Hex.encode));

  // Serialize only receipt transitions. A slow host must not hold up other reviews.
  const change = Effect.fn("PullRequestSubmissions.change")(
    function* (
      pending: string,
      confirmed: string | undefined,
      action: "reserve" | "confirm" | "release",
    ) {
      const now = yield* Clock.currentTimeMillis;
      const stored = yield* backing.get(storeKey);
      const entries = yield* Schema.decodeEffect(receipts)(stored ?? "{}");
      const next = Object.fromEntries(Object.entries(entries).filter(([, until]) => until > now));
      if (action === "reserve") {
        if (confirmed && next[confirmed] !== undefined) return "delivered" as const;
        if (next[pending] !== undefined) return "unknown" as const;
        next[pending] = now + lifetime;
      } else {
        delete next[pending];
        if (action === "confirm" && confirmed) next[confirmed] = now + lifetime;
      }
      yield* backing.set(storeKey, yield* Schema.encodeEffect(receipts)(next));
      return "saved" as const;
    },
    Effect.mapError(
      (cause) =>
        new PullRequestOperationError({
          operation: "reviewSubmission",
          detail:
            "Could not verify submission history. Check the pull request before trying again.",
          cause,
        }),
    ),
    Effect.uninterruptible,
    lock.withPermits(1),
  );

  return Effect.fn("PullRequestSubmissions.send")(function* (
    project: SupportedProject,
    input: PullRequestSubmitReviewInput | PullRequestThreadReplyInput,
    send: () => Effect.Effect<void, PullRequestProviderError>,
  ) {
    const operation = "threadId" in input ? "replyToThread" : "submitReview";
    const viewer = yield* project.api.getViewer({
      cwd: project.project.workspaceRoot,
      host: project.host,
    });
    // The same host write can arrive through another project, or without a client id from MCP.
    const pending = yield* encodeSubmission([
      project.api.kind,
      project.host,
      project.repositoryKey ?? project.repository.toLowerCase(),
      viewer,
      input.number,
      operation,
      input.body,
      "threadId" in input
        ? input.threadId
        : [
            input.expectedHeadSha,
            input.verdict,
            input.comments.map(({ path, oldPath, position, startPosition, body }) => [
              path,
              oldPath,
              position,
              startPosition,
              body,
            ]),
          ],
    ]).pipe(
      Effect.mapError(
        (cause) =>
          new PullRequestOperationError({
            operation,
            detail: "Could not identify this submission. Nothing was sent.",
            cause,
          }),
      ),
      Effect.flatMap(digest),
    );
    const confirmed = input.submissionId
      ? yield* digest(`${pending}:${input.submissionId}`)
      : undefined;
    const state = yield* change(pending, confirmed, "reserve");
    if (state === "delivered") return;
    const detail =
      "The host has not confirmed this submission. Check the pull request for existing posts. Identical retries are blocked for 24 hours.";
    if (state === "unknown") return yield* new PullRequestOperationError({ operation, detail });
    // Interruption and an ambiguous host failure both leave the reservation in place.
    const result = yield* Effect.result(send());
    if (result._tag === "Failure") {
      if (result.failure.reason === "failed") {
        return yield* new PullRequestOperationError({ operation, detail, cause: result.failure });
      }
      yield* change(pending, confirmed, "release");
      return yield* result.failure;
    }
    yield* change(pending, confirmed, "confirm");
  });
});
