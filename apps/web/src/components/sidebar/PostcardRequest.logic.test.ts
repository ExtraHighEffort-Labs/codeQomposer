import type {
  PendingThreadRequests,
  ThreadPendingUserInput,
  ThreadUserInputQuestion,
} from "@t3tools/client-runtime/state/thread-requests";
import { RunId, RuntimeRequestId, type OrchestrationV2ThreadShell } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import type { AttentionItem, AttentionKind } from "../../state/attention";
import { makeThreadFixture } from "../../test-fixtures";
import { quickAnswers, readableRequestId, waitingSince } from "./PostcardRequest.logic";

const ASKED = "2026-12-16T10:00:00.000Z";
const FINISHED = "2026-12-16T09:00:00.000Z";
const id = RuntimeRequestId.make("hours");
type Summary = NonNullable<OrchestrationV2ThreadShell["pendingRuntimeRequest"]>;

function row(kind: AttentionKind, request?: Partial<Summary>): AttentionItem {
  const thread = makeThreadFixture();
  const pendingRuntimeRequest = request
    ? { id, kind: "user_input" as const, createdAt: DateTime.makeUnsafe(ASKED), ...request }
    : null;
  return {
    key: kind,
    kind,
    thread: { ...thread, source: { ...thread.source, pendingRuntimeRequest } },
  };
}

function asks(
  question: Partial<ThreadUserInputQuestion> = {},
  ask: Partial<ThreadPendingUserInput> = {},
): PendingThreadRequests {
  return {
    approvals: [],
    userInputs: [
      {
        requestId: id,
        createdAt: ASKED,
        responseCapability: "live",
        dismissible: false,
        questions: [
          {
            id: "close",
            header: "Hours",
            question: "What time should the shop close on Sundays?",
            multiSelect: false,
            options: [
              { label: "5 pm", description: "Same as Saturday" },
              { label: "6 pm", description: "6 pm", value: " 18:00 " },
            ],
            ...question,
          },
        ],
        ...ask,
      },
    ],
  };
}

const image = (preview: string) => ({ options: [{ label: "Jug", description: "Jug", preview }] });

describe("the request a row may load", () => {
  it.each([
    ["its own question", row("question", {}), id],
    ["its own approval", row("approval", { kind: "command" }), id],
    ["a secret or link card", row("question", { userOnly: true }), null],
    ["an approval relayed over its own question", row("approval", {}), null],
    ["a question relayed over its own approval", row("question", { kind: "command" }), null],
    ["a sign-in refresh", row("approval", { kind: "auth_refresh" }), null],
    ["a relayed request with none of its own", row("question"), null],
    ["a guest message beside a question", row("request", {}), null],
    ["a stopped run beside a question", row("failed", {}), null],
  ])("%s", (_, item, expected) => {
    expect(readableRequestId(item)).toBe(expected);
  });

  it("counts from the request, then the stopped run, then the last activity", () => {
    const stopped = makeThreadFixture({
      latestRun: {
        runId: RunId.make("run"),
        status: "failed",
        requestedAt: null,
        startedAt: null,
        completedAt: FINISHED,
        assistantMessageId: null,
      },
    });
    expect(waitingSince(row("question", { userOnly: true }))).toBe(ASKED);
    expect(waitingSince({ key: "failed", kind: "failed", thread: stopped })).toBe(FINISHED);
    expect(waitingSince(row("request", {}))).toBe(stopped.updatedAt);
  });
});

describe("answering from a row", () => {
  it("offers each option with the exact value the provider expects", () => {
    expect(quickAnswers(asks(), id, undefined)).toEqual([
      {
        label: "5 pm",
        description: "Same as Saturday",
        image: null,
        answers: { close: "5 pm" },
      },
      { label: "6 pm", description: null, image: null, answers: { close: " 18:00 " } },
    ]);
  });

  it.each([
    ["several choices", asks({ multiSelect: true })],
    ["a suggested answer to edit", asks({ initialAnswer: "5 pm" })],
    ["typed text only", asks({ options: [] })],
    [
      "more options than a row holds",
      asks({ options: [1, 2, 3, 4, 5].map((n) => ({ label: `${n} pm`, description: "Close" })) }),
    ],
    ["a question longer than a row shows", asks({ question: "Why? ".repeat(60) })],
    [
      "options that send the same answer",
      asks({
        options: [
          { label: "Five", description: "Five", value: "5 pm" },
          { label: "5 pm", description: "Five" },
        ],
      }),
    ],
    [
      "options that read the same",
      asks({
        options: [
          { label: "5 pm", description: "Summer", value: "summer" },
          { label: "5 pm", description: "Winter", value: "winter" },
        ],
      }),
    ],
    ["a written preview to compare", asks(image("| Mon | Tue |"))],
    ["a picture with words around it", asks(image("Before ![Jug](/work/jug.png)"))],
    ["a picture from the internet", asks(image("![Jug](https://example.com/jug.png)"))],
    ["a provider that is gone", asks({}, { responseCapability: "not_resumable" })],
    [
      "a form",
      asks(
        {},
        { questions: [...asks().userInputs, ...asks().userInputs].flatMap((one) => one.questions) },
      ),
    ],
    ["a form with no questions", asks({}, { questions: [] })],
    ["another request than the one listed", asks({}, { requestId: RuntimeRequestId.make("old") })],
    [
      "a second question waiting",
      { approvals: [], userInputs: [...asks().userInputs, ...asks().userInputs] },
    ],
    ["nothing left to answer", { approvals: [], userInputs: [] }],
  ])("leaves %s to the chat", (_, requests) => {
    expect(quickAnswers(requests, id, "/work")).toBeNull();
  });

  it.each([
    ["![Jug](/work/jug.png)", undefined, { _tag: "WorkspaceFile", path: "/work/jug.png" }],
    [String.raw`![Jug](C:\work\jug.png "Tall")`, undefined, { path: "C:/work/jug.png" }],
    ["![Jug](<art/tall jug.png>)", "/work", { path: "/work/art/tall jug.png", relative: true }],
  ])("shows the picture in %s", (preview, root, expected) => {
    expect(quickAnswers(asks(image(preview)), id, root)?.[0]?.image).toMatchObject(expected);
  });
});
