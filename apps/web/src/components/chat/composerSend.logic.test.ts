import { swarmRequest } from "@t3tools/client-runtime/state/tickets";
import { EnvironmentId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { describe, expect, it } from "vite-plus/test";
import type { ComposerThreadDraftState } from "../../composerDraftStore";
import { threadContextRecord } from "@t3tools/shared/composerContextReferences";
import {
  composerDraftContentChanged,
  hasTicketRequest,
  multipleModelSendBlock,
  resolveFailedSendRecovery,
  environmentsReadingEveryThread,
} from "./composerSend.logic";

const local = EnvironmentId.make("local");
const localThread = threadContextRecord(scopeThreadRef(local, ThreadId.make("a")), "Local");

it("only promotes an explicit request and respects a pause before dispatch", () => {
  for (const prompt of [
    "swarm this",
    "Please split this across subagents.",
    "Can you swarm this?",
    "Swarm this: build the settings page",
    "split this task across 3 sub-agents",
    "Swarm this. Please make a dark theme.",
    "swarm this and redesign the app",
    "Please split this across three subagents",
    "Swarm this: build an approval screen",
  ]) {
    expect(swarmRequest(prompt)).toEqual({ autoDispatch: true });
  }
  for (const prompt of [
    "Swarm this, pause after spec.",
    "Swarm this: do not auto-dispatch.",
    "Swarm this — don’t automatically dispatch anything.",
    "Swarm this: no agents until I approve.",
    "Swarm this: wait for my approval before dispatching.",
    "Please split this across three subagents. Let me review the plan first.",
    "Swarm this! Pause after the spec.",
    "Swarm this and wait for my go-ahead.",
    "Swarm this. Wait to dispatch until approved.",
    "Swarm this: do not use any agents until I confirm.",
    "Swarm this: first get confirmation before dispatching.",
    "Swarm this. Only start after I say go.",
    "Swarm this: hold all tasks for review.",
    "Swarm this: pause once the plan is written.",
    "Swarm this: do not let workers start yet.",
    "Swarm this: ask me before launching the agents.",
    "Swarm this: auto-dispatch off.",
  ]) {
    expect(swarmRequest(prompt), prompt).toEqual({ autoDispatch: false });
  }
  for (const prompt of [
    "",
    "don't swarm this",
    "Explain how to swarm this",
    "‘swarm this’",
    "swarm this weekend",
    "swarm this evening",
    "swarm this. No, do it yourself.",
    "swarm this and that",
    "split this among zero subagents",
    "/side swarm this",
    "Swarm this? No, do it yourself.",
    "Swarm this, but do not dispatch",
    "split this across subagents? Just explain.",
    "swarm this code example",
    "Use a swarm of bees",
  ]) {
    expect(swarmRequest(prompt)).toBeUndefined();
  }
});

it("recognizes only the lead's own explicitly enrolled user turn", () => {
  const threadId = ThreadId.make("lead");
  const other = ThreadId.make("parent");
  const id = MessageId.make("ticket-request");
  const message = {
    id,
    threadId,
    role: "user",
    createdBy: "user",
    creationSource: "web",
    context: { version: 1, records: [], tickets: { autoDispatch: false } },
  } as const;
  const run = { threadId, userMessageId: id };
  expect(hasTicketRequest(threadId, [message], [run])).toBe(true);
  expect(hasTicketRequest(threadId, [{ ...message, context: undefined }], [run])).toBe(false);
  expect(hasTicketRequest(threadId, [{ ...message, threadId: other }], [run])).toBe(false);
  expect(hasTicketRequest(threadId, [{ ...message, senderThreadId: other }], [run])).toBe(false);
  expect(hasTicketRequest(threadId, [{ ...message, creationSource: "mcp" }], [run])).toBe(false);
  expect(hasTicketRequest(threadId, [message], [{ ...run, design: { mode: "design" } }])).toBe(
    false,
  );
  expect(hasTicketRequest(threadId, [message], [])).toBe(false);
});

it("detects draft edits during upload preparation without treating upload metadata as an edit", () => {
  const image = {
    type: "image" as const,
    id: "image",
    name: "a.png",
    mimeType: "image/png",
    sizeBytes: 1,
    previewUrl: "blob:image",
    file: new File(["before"], "a.png", { type: "image/png" }),
  };
  const draft: ComposerThreadDraftState = {
    prompt: "before",
    images: [image],
    files: [
      {
        type: "file",
        id: "file",
        name: "a.pdf",
        mimeType: "application/pdf",
        sizeBytes: 1,
        file: null,
      },
    ],
    nonPersistedImageIds: [],
    persistedAttachments: [],
    terminalContexts: [],
    previewAnnotations: [],
    reviewComments: [],
    threadContexts: [],
    environmentContexts: [],
    replyTo: null,
    modelSelectionByProvider: {},
    activeProvider: null,
    runtimeMode: null,
    interactionMode: null,
  };
  expect(
    composerDraftContentChanged(draft, {
      ...draft,
      knowledge: {
        projectId: ProjectId.make("project"),
        environmentId: local,
        selection: { include: [], exclude: ["vault/rules.md"] },
      },
    }),
  ).toBe(true);
  expect(
    composerDraftContentChanged(draft, {
      ...draft,
      files: [{ ...draft.files[0]!, uploadedAttachmentId: "upload", uploadEnvironmentId: local }],
    }),
  ).toBe(false);
  const tickets = {
    projectId: ProjectId.make("project"),
    environmentId: local,
    autoDispatch: true,
  };
  const enabled = { ...draft, tickets };
  expect(composerDraftContentChanged(enabled, draft)).toBe(true);
  expect(
    composerDraftContentChanged(enabled, {
      ...draft,
      tickets: { ...tickets, autoDispatch: false },
    }),
  ).toBe(true);
  expect(composerDraftContentChanged(draft, { ...draft, prompt: "after" })).toBe(true);
  expect(composerDraftContentChanged(draft, { ...draft, files: [] })).toBe(true);
  expect(composerDraftContentChanged(draft, { ...draft, threadContexts: [localThread] })).toBe(
    true,
  );
  expect(composerDraftContentChanged(draft, { ...draft, images: [{ ...image }] })).toBe(false);
  expect(
    composerDraftContentChanged(draft, {
      ...draft,
      images: [{ ...image, file: new File(["after"], "a.png", { type: "image/png" }) }],
    }),
  ).toBe(true);
});

describe("multipleModelSendBlock", () => {
  const ready = {
    selectionCount: 2,
    capabilities: { requiredWorktreeBootstrap: true, modelComparison: true },
    isLocalDraftThread: true,
    isGitRepo: true,
    branch: "main",
  };

  it("lets a new Git draft with a branch and models start", () => {
    expect(multipleModelSendBlock(ready)).toBeNull();
  });

  it.each([undefined, { requiredWorktreeBootstrap: true }, { modelComparison: true }])(
    "asks for a server update before checking the draft (%o)",
    (capabilities) => {
      expect(
        multipleModelSendBlock({
          ...ready,
          capabilities,
          isGitRepo: false,
        }),
      ).toBe("server-outdated");
    },
  );

  it.each([
    { isLocalDraftThread: false },
    { isGitRepo: false },
    { branch: null },
    { selectionCount: 0 },
  ])("needs a new Git thread with a branch and models (%o)", (override) => {
    expect(multipleModelSendBlock({ ...ready, ...override })).toBe("needs-new-git-thread");
  });
});
describe("resolveFailedSendRecovery", () => {
  const original = { id: "turn-original" };
  const retried = { id: "turn-retried" };
  const onArrived = () => {};

  it("keeps the dispatched turn open on transport loss", () => {
    expect(
      resolveFailedSendRecovery({
        failureMayHaveArrived: true,
        dispatched: { turn: retried, onArrived },
        original: null,
        bootstrapThreadDeleted: false,
      }),
    ).toEqual({
      openSend: { turn: retried, onArrived },
      deliveryUnknown: true,
    });
  });

  it("preserves original uncertainty when a repeat of an uncertain copy is refused", () => {
    expect(
      resolveFailedSendRecovery({
        failureMayHaveArrived: false,
        dispatched: { turn: retried, onArrived },
        original,
        bootstrapThreadDeleted: false,
      }),
    ).toEqual({
      openSend: { turn: original, onArrived },
      deliveryUnknown: true,
    });
  });

  it("clears uncertainty when the bootstrap thread was explicitly deleted or a fresh send was refused", () => {
    expect(
      resolveFailedSendRecovery({
        failureMayHaveArrived: false,
        dispatched: { turn: retried, onArrived },
        original,
        bootstrapThreadDeleted: true,
      }),
    ).toEqual({ openSend: null, deliveryUnknown: false });

    expect(
      resolveFailedSendRecovery({
        failureMayHaveArrived: false,
        dispatched: { turn: retried, onArrived },
        original: null,
        bootstrapThreadDeleted: false,
      }),
    ).toEqual({ openSend: null, deliveryUnknown: false });
  });
});

describe("environmentsReadingEveryThread", () => {
  const remote = EnvironmentId.make("remote");
  const remoteThread = threadContextRecord(scopeThreadRef(remote, ThreadId.make("b")), "Remote");
  const readers = (
    threadContexts: ReadonlyArray<typeof localThread>,
    draftEnvironmentId: EnvironmentId,
    linked: ReadonlyArray<EnvironmentId>,
  ) =>
    environmentsReadingEveryThread({
      threadContexts,
      candidateEnvironmentIds: [local, remote],
      draftEnvironmentId,
      linkedEnvironments: new Map(linked.map((id) => [id, id])),
    });

  it("keeps only a machine holding every thread, even when the draft's machine links to it", () => {
    expect(readers([remoteThread], local, [remote])).toEqual([remote]);
  });

  it("counts the draft's machine through its links when the threads are split", () => {
    expect(readers([localThread, remoteThread], local, [remote])).toEqual([local]);
    expect(readers([localThread, remoteThread], local, [])).toEqual([]);
    expect(readers([localThread, remoteThread], remote, [])).toEqual([]);
  });
});
