import {
  CommandId,
  OrchestratorMcpFailure,
  TurnItemId,
  type RunId,
  type ThreadWork,
  type ThreadWorkReference,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { isActiveRun } from "../orchestration-v2/CommandPolicy.ts";
import { PAGE_CHARS } from "./toolkits/work/inputs.ts";
import { assertLiveCaller, type Caller, dispatchFailure, unavailable } from "./threadAccess.ts";
import type { Publication, Read } from "./toolkits/work/inputs.ts";

const problem = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const missing = () =>
  problem(
    "That version is unavailable on this machine in this project. Check threadId, artifactId and version.",
  );
const active = Effect.fn("ThreadWork.active")(function* (context: Caller) {
  yield* assertLiveCaller(context);
  const shell = context.caller;
  if (!shell?.activeRunId) return yield* problem("Open a running conversation first.");
  return { shell, runId: shell.activeRunId };
});
const lookup = Effect.fn("ThreadWork.lookup")(function* (context: Caller, input: typeof Read.Type) {
  const { shell } = yield* active(context);
  const threadId = input.threadId ?? shell.id;
  const target =
    threadId === shell.id
      ? shell
      : yield* context.threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
  if (!target || target.deletedAt !== null || target.projectId !== shell.projectId)
    return yield* missing();
  const records = yield* context.threads
    .getThreadRecords(threadId, ["turnItems"], {
      turnItemTypes: ["proposed_plan", "system_notice"],
      publishedWork: { artifactId: input.artifactId, version: input.version },
    })
    .pipe(Effect.mapError(unavailable));
  if (records.thread.projectId !== shell.projectId || records.thread.id !== threadId)
    return yield* missing();
  let match:
    | { runId: RunId | null; document: ThreadWork & { reference: ThreadWorkReference } }
    | undefined;
  for (const item of records.turnItems) {
    if (
      (item.type !== "proposed_plan" && item.type !== "system_notice") ||
      !item.work ||
      item.work.artifactId !== input.artifactId ||
      (input.version !== undefined && item.work.version !== input.version) ||
      (match && match.document.version >= item.work.version)
    )
      continue;
    const work = item.work;
    match = {
      runId: item.runId,
      document: {
        ...work,
        body: item.type === "proposed_plan" ? item.markdown : work.body,
        reference: { threadId, artifactId: work.artifactId, version: work.version },
      },
    };
  }
  if (!match) return yield* missing();
  return match;
});

const make = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const read = Effect.fn("ThreadWork.read")(function* (
    context: Caller,
    kind: "artifact",
    input: typeof Read.Type,
  ) {
    const { document } = yield* lookup(context, input);
    if (document.kind !== kind) return yield* problem("Choose an artifact reference.");
    const start = input.offset ?? 0;
    const totalChars = document.body.length;
    const splitsCharacter = (at: number) =>
      at > 0 && (document.body.codePointAt(at - 1) ?? 0) > 0xffff;
    if (start > totalChars || splitsCharacter(start))
      return yield* problem("Use the nextOffset from the previous page of this version.");
    let end = Math.min(totalChars, start + (input.limit ?? PAGE_CHARS));
    if (splitsCharacter(end)) end--;
    return {
      ...document,
      body: document.body.slice(start, end),
      totalChars,
      nextOffset: end < totalChars ? end : null,
    };
  });
  const publish = Effect.fn("ThreadWork.publish")(function* (context: Caller, input: Publication) {
    const { shell, runId } = yield* active(context);
    const { runs } = yield* context.threads
      .getThreadRecords(shell.id, ["runs"], { runIds: [runId] })
      .pipe(Effect.mapError(unavailable));
    const run = runs.find((r) => r.id === runId);
    if (
      !run?.rootNodeId ||
      run.providerInstanceId !== shell.providerInstanceId ||
      !isActiveRun(run)
    )
      return yield* problem("The calling turn has ended or changed.");
    const edit = "edit" in input ? input.edit : undefined;
    const source = edit ? yield* lookup(context, { artifactId: edit.artifactId }) : undefined;
    const previous = source?.document;
    if (previous && (previous.kind !== input.kind || previous.version !== edit?.expectedVersion))
      return yield* problem("This draft has changed. Read the latest version before revising it.");
    const reference: ThreadWorkReference = {
      threadId: shell.id,
      artifactId:
        previous?.artifactId ?? Buffer.from(yield* random.randomBytes(9)).toString("base64url"),
      version: (previous?.version ?? 0) + 1,
    };
    const identity = { artifactId: reference.artifactId, version: reference.version };
    let work: ThreadWork;
    if (input.kind === "review" || input.kind === "review_request") {
      const { document: target } = yield* lookup(context, input.data.target);
      if (target.kind !== "artifact") return yield* problem("Choose a saved artifact to review.");
      work = {
        ...identity,
        kind: input.kind,
        target: target.reference,
        title: target.title,
        body: input.data.body,
        format: "markdown",
        ...(input.kind === "review" ? { verdict: input.data.verdict } : {}),
      };
    } else {
      work = {
        ...identity,
        kind: input.kind,
        title: input.data.title,
        body: input.data.body,
        format: input.kind === "artifact" ? input.data.format : "markdown",
      };
    }
    if (!work.body.trim()) return yield* problem("Give the card a non-empty body.");
    yield* context.threads
      .dispatch({
        type: "work.publish",
        commandId: CommandId.make("mcp:" + (yield* random.uuidV4())),
        threadId: shell.id,
        runId,
        nodeId: run.rootNodeId,
        turnItemId: TurnItemId.make("work:" + (yield* random.uuidV4())),
        work,
      })
      .pipe(Effect.mapError(dispatchFailure));
    return {
      reference,
      message:
        work.kind === "review"
          ? "Review shown in chat. Return this reference to the requester. This is not user acceptance."
          : work.kind === "review_request"
            ? "Request shown in chat. No agent contacted. Pass the target to an authorized reviewer."
            : "Shown to the user in chat. Do not repeat it.",
    };
  });
  return { read, publish };
});
export class ThreadWorkService extends Context.Service<
  ThreadWorkService,
  Effect.Success<typeof make>
>()("t3/mcp/ThreadWorkService") {}
export const layer = Layer.effect(ThreadWorkService, make);
