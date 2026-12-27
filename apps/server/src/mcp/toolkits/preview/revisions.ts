import {
  OrchestratorMcpFailure,
  type PreviewAutomationCompareInput,
  type PreviewAutomationFeedbackInput,
  type PreviewAutomationStatus,
  type PreviewAutomationTabTargetInput,
  type PreviewAutomationUpdateInput,
  type PreviewVersion,
  type PreviewVersionError,
} from "@t3tools/contracts";
import {
  collectComposerContextReferences,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import { pinReplies, previewFeedbackPins } from "@t3tools/shared/previewFeedback";
import * as Effect from "effect/Effect";
import { PreviewVersions } from "../../../preview/PreviewVersions.ts";
import { redactMcpSecrets } from "../../GuideProviders.ts";
import {
  type McpThreadInvocationScope,
  requireThreadMcpCapability,
} from "../../McpInvocationContext.ts";
import { PreviewAutomationBroker } from "../../PreviewAutomationBroker.ts";
import { assertLiveCaller, loadCaller, readCaller, unavailable } from "../../threadAccess.ts";

const problem = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const storeError = (error: PreviewVersionError) => problem(error.detail);

const active = Effect.fn("PreviewToolkit.active")(function* (feedback = false) {
  const scope = yield* requireThreadMcpCapability("preview");
  return yield* running(scope, feedback);
});

const running = Effect.fn("PreviewToolkit.running")(function* (
  scope: McpThreadInvocationScope,
  feedback: boolean,
) {
  const caller = yield* feedback ? readCaller() : loadCaller();
  yield* assertLiveCaller(caller);
  const shell = caller.caller;
  if (!shell?.activeRunId || shell.id !== scope.thread.threadId) {
    return yield* problem("This tool requires a running conversation.");
  }
  return { scope, threads: caller.threads, threadId: shell.id, runId: shell.activeRunId };
});

const currentPage = Effect.fn("PreviewToolkit.currentPage")(function* ({
  tabId,
}: PreviewAutomationTabTargetInput) {
  const { scope, threadId, runId } = yield* active();
  const broker = yield* PreviewAutomationBroker;
  const versions = yield* PreviewVersions;
  const status = yield* broker
    .invoke<PreviewAutomationStatus>({
      scope,
      operation: "status",
      input: {},
      updateCurrentTab: false,
      ...(tabId === undefined ? {} : { tabId }),
    })
    .pipe(Effect.mapError(() => problem("Preview is unavailable.")));
  if (
    !status.available ||
    !status.tabId ||
    !status.url ||
    (tabId && status.tabId !== tabId) ||
    status.loading ||
    status.dialog ||
    status.loadError
  ) {
    return yield* problem("Choose a loaded local Preview tab.");
  }
  if (tabId === undefined && (status.tabs?.length ?? 0) > 1) {
    return yield* problem("Several tabs are open. Pass the intended tabId.");
  }
  const control = status.control;
  if (
    !control ||
    (control.owner !== "unclaimed" && !(control.owner === "agent" && control.ownedByCaller))
  ) {
    return yield* problem("Use your own Preview tab or an unclaimed tab.");
  }
  const agent = {
    threadId,
    runId,
    tabId: status.tabId,
    url: status.url,
    providerInstanceId: scope.thread.providerInstanceId,
  };
  return { agent, versions, scope, broker };
});

const filename = (path: string) => {
  const name = path.split("/").at(-1);
  return name && /^[a-z0-9_-][a-z0-9_.-]*\.html?$/i.test(name) ? name : null;
};

export const update = Effect.fn("PreviewToolkit.update")(function* (
  input: typeof PreviewAutomationUpdateInput.Type,
) {
  const { agent, versions, scope, broker } = yield* currentPage(input);
  yield* versions.agentTarget(agent).pipe(Effect.mapError(storeError));
  const url = input.file ? new URL(input.file, agent.url) : new URL(agent.url);
  const result = yield* broker
    .invoke<PreviewAutomationStatus>({
      scope,
      operation: "navigate",
      tabId: agent.tabId,
      input: { url: url.href, readiness: "load" },
    })
    .pipe(
      Effect.mapError(() => problem("Preview navigation failed. Check the page and tab control.")),
    );
  if (
    !result.available ||
    result.tabId !== agent.tabId ||
    result.url !== url.href ||
    result.loading ||
    result.loadError ||
    result.dialog
  ) {
    return yield* problem("The requested Preview page did not finish loading.");
  }
  return { tabId: agent.tabId, file: filename(url.pathname) };
});

const reference = ({
  id,
  version,
  tabId,
  runId,
  createdAt,
  width,
  height,
  route,
}: PreviewVersion) => ({
  id,
  version,
  tabId,
  runId,
  createdAt,
  width,
  height,
  file: filename(route),
});

export const save = Effect.fn("PreviewToolkit.save")(function* (
  input: PreviewAutomationTabTargetInput,
) {
  const { agent, versions } = yield* currentPage(input);
  return reference(yield* versions.saveForAgent(agent).pipe(Effect.mapError(storeError)));
});

const history = Effect.fn("PreviewToolkit.history")(function* (
  input: PreviewAutomationTabTargetInput,
) {
  const { agent, versions } = yield* currentPage(input);
  const siteKey = yield* versions.agentTarget(agent).pipe(Effect.mapError(storeError));
  const saved = yield* versions
    .list({ threadId: agent.threadId })
    .pipe(Effect.mapError(storeError));
  return saved.versions.filter(
    (version) => version.threadId === agent.threadId && version.siteKey === siteKey,
  );
});

export const list = Effect.fn("PreviewToolkit.list")(function* (
  input: PreviewAutomationTabTargetInput,
) {
  return { versions: (yield* history(input)).map(reference) };
});

export const compare = Effect.fn("PreviewToolkit.compare")(function* (
  input: typeof PreviewAutomationCompareInput.Type,
) {
  const saved = yield* history(input);
  const before = saved.find((v) => v.id === input.beforeId.toLowerCase());
  const after = saved.find((v) => v.id === input.afterId.toLowerCase());
  if (!before || !after || before.id === after.id) {
    return yield* problem("Choose two different versions from preview_versions for this site.");
  }
  const versions = yield* PreviewVersions;
  const image = Effect.fn("PreviewToolkit.image")(function* ({
    id,
    threadId,
    width,
    height,
  }: PreviewVersion) {
    const { src } = yield* versions.read({ threadId, id }).pipe(Effect.mapError(storeError));
    const mimeType = src.startsWith("data:image/png;")
      ? ("image/png" as const)
      : ("image/jpeg" as const);
    return { width, height, mimeType, data: src.slice(src.indexOf(",") + 1) };
  });
  return {
    before: reference(before),
    after: reference(after),
    screenshot: yield* image(before),
    afterScreenshot: yield* image(after),
  };
});

const sent = Effect.fn("PreviewToolkit.sent")(function* (
  input: typeof PreviewAutomationFeedbackInput.Type,
  withResponse = false,
) {
  return yield* sentTo(yield* active(true), input, withResponse);
});

const sentTo = Effect.fn("PreviewToolkit.sentTo")(function* (
  caller: Effect.Success<ReturnType<typeof running>>,
  input: typeof PreviewAutomationFeedbackInput.Type,
  withResponse: boolean,
) {
  const { threadId, threads } = caller;
  const runId = input.runId ?? caller.runId;
  const { thread, runs, messages, turnItems } = yield* threads
    .getThreadRecords(
      threadId,
      withResponse ? ["runs", "messages", "turnItems"] : ["runs", "messages"],
      {
        runIds: [runId],
        messageRunIds: [runId],
        messageRoles: withResponse ? ["user", "assistant"] : ["user"],
        turnItemRunIds: [runId],
        turnItemTypes: ["assistant_message"],
      },
    )
    .pipe(Effect.mapError(unavailable));
  const run = runs.find((item) => item.id === runId && item.threadId === threadId);
  if (
    thread.id !== threadId ||
    thread.deletedAt !== null ||
    !run?.startedAt ||
    run.status === "rolled_back" ||
    run.status === "queued"
  ) {
    return yield* problem("No submitted run was found in this conversation.");
  }
  const annotations = messages.flatMap((message) => {
    if (
      message.runId !== runId ||
      message.threadId !== threadId ||
      message.role !== "user" ||
      message.createdBy !== "user" ||
      !message.context
    )
      return [];
    const records = message.context.records;
    const referenced = new Set(
      collectComposerContextReferences(message.text)
        .filter((ref) => ref.kind === "preview-annotation")
        .map((ref) => ref.contextId),
    );
    return records.flatMap((record) => {
      if (
        record.kind !== "preview-annotation" ||
        "payload" in record ||
        !referenced.has(record.contextId) ||
        !/^[a-z0-9_.:-]{1,256}$/i.test(record.annotationId) ||
        redactMcpSecrets(record.annotationId) !== record.annotationId
      )
        return [];
      const image = records.find((candidate) => candidate.contextId === record.screenshotContextId);
      const id =
        image?.kind === "image" &&
        "attachmentId" in image &&
        image.contextId === toKindScopedComposerContextId("image", record.annotationId)
          ? image.attachmentId
          : record.screenshotContextId === undefined
            ? record.annotationId
            : null;
      const screenshot = message.attachments.find(
        (item) => item.type === "image" && item.id === id,
      );
      const pins = previewFeedbackPins(record);
      const sourceVersionId = record.sourceVersionId ?? null;
      const sharePins =
        pins.length > 0 &&
        pins.every((pin) => redactMcpSecrets(pin.id) === pin.id) &&
        (sourceVersionId === null || redactMcpSecrets(sourceVersionId) === sourceVersionId);
      return [
        {
          record,
          note: {
            annotationId: record.annotationId,
            messageId: message.id,
            runId,
            comment: redactMcpSecrets(
              record.comment.replace(/(?:https?:\/\/|\/api\/assets\/)\S+/gi, "[link]"),
            ),
            tags:
              record.elements
                ?.map((element) => element.tagName)
                .filter((tag) => /^[a-z][a-z0-9-]{0,31}$/i.test(tag)) ?? [],
            screenshotAttachmentId: screenshot?.id ?? null,
            ...(sharePins ? { sourceVersionId, pins } : {}),
          },
        },
      ];
    });
  });
  const reply = turnItems?.findLast(
    (item) =>
      item.type === "assistant_message" && item.runId === runId && item.threadId === threadId,
  );
  const response =
    reply?.type === "assistant_message"
      ? reply.text
      : messages.findLast(
          (message) =>
            message.runId === runId &&
            message.threadId === threadId &&
            message.role === "assistant" &&
            message.createdBy === "agent",
        )?.text;
  return {
    annotations: annotations.filter(
      ({ note }) => !input.annotationId || note.annotationId === input.annotationId,
    ),
    numbered: annotations.length === 1,
    response: response ?? "",
    run,
    threadId,
  };
});

export const feedback = Effect.fn("PreviewToolkit.feedback")(function* (
  input: typeof PreviewAutomationFeedbackInput.Type,
) {
  return { feedback: (yield* sent(input)).annotations.map(({ note }) => note) };
});

/** The sent notes that were made on a design, which need no browser access to read. */
export const designNotes = Effect.fn("PreviewToolkit.designNotes")(function* (
  scope: McpThreadInvocationScope,
  input: typeof PreviewAutomationFeedbackInput.Type,
) {
  const { annotations } = yield* sentTo(yield* running(scope, true), input, false);
  return annotations.flatMap(({ record, note }) =>
    record.design === undefined ? [] : [{ record, note, design: record.design }],
  );
});

export const feedbackStatus = Effect.fn("PreviewToolkit.feedbackStatus")(function* (
  input: typeof PreviewAutomationFeedbackInput.Type,
) {
  const { annotations, run, threadId, response, numbered } = yield* sent(input, true);
  const store = yield* PreviewVersions;
  const { versions } = yield* store.list({ threadId }).pipe(Effect.mapError(storeError));
  const result = versions.find((v) => v.threadId === threadId && v.runId === run.id);
  return {
    feedback: annotations.map(({ note }) => {
      const { annotationId, messageId, runId, sourceVersionId, pins } = note;
      const summary = {
        annotationId,
        messageId,
        runId,
        runStatus: run.status,
        resultVersionId: result?.id ?? null,
      };
      if (!pins) return summary;
      const replies = pinReplies(
        response,
        pins.map(({ id }) => id),
        numbered,
      );
      return {
        ...summary,
        sourceVersionId: sourceVersionId ?? null,
        pins: pins.map(({ id, number }, index) => ({
          id,
          number,
          status: replies[index] ? ("answered" as const) : ("pending" as const),
        })),
      };
    }),
  };
});
