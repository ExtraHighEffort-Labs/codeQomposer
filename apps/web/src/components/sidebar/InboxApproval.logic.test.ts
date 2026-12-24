import {
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderSessionId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { approvalBackground, type ApprovalSource } from "./InboxApproval.logic";

type Item = OrchestrationV2ProjectedTurnItem["item"];

const AT = DateTime.makeUnsafe("2026-12-17T19:34:00.000Z");
const REQUEST = RuntimeRequestId.make("request");

const base = (id: string, run: string, native?: { driver: string; nativeId: string }) => ({
  id: TurnItemId.make(id),
  threadId: ThreadId.make("thread"),
  runId: RunId.make(run),
  // A request never shares a node with the tool call it is about.
  nodeId: NodeId.make("node:" + id),
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: native
    ? {
        driver: ProviderDriverKind.make(native.driver),
        nativeId: native.nativeId,
        strength: "strong" as const,
      }
    : null,
  parentItemId: null,
  ordinal: 0,
  status: "completed" as const,
  title: null,
  startedAt: AT,
  completedAt: AT,
  updatedAt: AT,
});

type UserMessage = Extract<Item, { type: "user_message" }>;
const typed = (text: string, run = "run", extra: Partial<UserMessage> = {}): UserMessage => ({
  ...base(text, run),
  type: "user_message",
  messageId: MessageId.make(text),
  text,
  attachments: [],
  inputIntent: "turn_start",
  createdBy: "user",
  creationSource: "web",
  ...extra,
});
const reply = (text: string, run = "run"): Item => ({
  ...base(text.trim() || "blank", run),
  type: "assistant_message",
  messageId: MessageId.make(text.trim() || "blank"),
  text,
  streaming: false,
});
type FileChange = Extract<Item, { type: "file_change" }>;
const edit = (fileName: string, run = "run", extra: Partial<FileChange> = {}): FileChange => ({
  ...base(fileName, run),
  type: "file_change",
  fileName,
  ...extra,
});
const approval = (native?: { driver: string; nativeId: string }, run = "run"): Item => ({
  ...base("approval", run, native),
  type: "approval_request",
  status: "waiting",
  requestId: REQUEST,
  requestKind: "command",
  prompt: "May I check that the shop still builds?",
});

const read = (items: ReadonlyArray<Item>, source: Partial<ApprovalSource> = {}) =>
  approvalBackground(
    {
      visibleTurnItems: items.map((item) => ({ item })),
      runtimeRequests: [],
      providerSessions: [],
      ...source,
    },
    REQUEST,
  );

describe("approval background", () => {
  it("names a shell command only when the request belongs to it", () => {
    const call = { driver: "codex", nativeId: "call-2" };
    const shell = (input: string, native?: typeof call): Item => ({
      ...base(input, "run", native),
      type: "command_execution",
      status: "running",
      input,
    });
    const other = shell("git status", { ...call, nativeId: "call-1" });
    const command = "pnpm build -- --filter=shop\n  --force";
    expect(read([other, shell(command, call), approval(call)]).command).toBe(command);
    expect(read([shell(command, call), approval(call, "later")]).command).toBeNull();
    expect(read([shell(command, call), approval()]).command).toBeNull();
    expect(read([shell(command), approval(call)]).command).toBeNull();
    expect(read([shell(command, { ...call, driver: "claudeAgent" }), approval(call)]).command).toBe(
      null,
    );
    const page: Item = { ...base("page", "run", call), type: "web_search", status: "running" };
    expect(read([other, page, approval(call)]).command).toBeNull();
  });

  it("recalls what was asked, steered and answered in this run, in order", () => {
    const { said } = read([
      typed("An older request", "before"),
      reply("An older answer", "before"),
      typed("Add prices, then check the shop builds."),
      reply("Adding them now."),
      typed("Wake up", "run", { createdBy: "agent" }),
      reply("All 12 cards show a price. I'll build once to check."),
      typed("Don't publish anything yet.", "run", { inputIntent: "steer" }),
      typed("Then write the notes", "run", { inputIntent: "queued_turn", status: "pending" }),
      reply("  "),
      approval(),
      reply("Still thinking"),
      typed("Sent afterwards"),
    ]);
    expect(said.map(({ mine, text }) => [mine, text])).toEqual([
      [true, "Add prices, then check the shop builds."],
      [false, "All 12 cards show a price. I'll build once to check."],
      [true, "Don't publish anything yet."],
    ]);
    expect(said[0]?.at).toBe("2026-12-17T19:34:00.000Z");
  });

  it("falls back to the user's last message when the run was started for them", () => {
    const { said } = read([
      typed("Ship the plan when it is ready.", "before"),
      reply("The plan is ready.", "before"),
      typed("Implement the approved task", "run", { messageId: MessageId.make("harness-task:7") }),
      approval(),
    ]);
    expect(said.map((one) => one.text)).toEqual(["Ship the plan when it is ready."]);
  });

  it("lists files this run has finished changing, latest first", () => {
    const change = (path: string) => ({ operation: "update", path });
    const { files } = read([
      edit("old.ts", "before"),
      edit("cards.css"),
      edit("bouquets.ts"),
      edit("2 files", "run", { changes: [change("Card.tsx"), change("cards.css")] }),
      edit("refused.ts", "run", { toolNonExecutionKind: "permission_denied" }),
      edit("failed.ts", "run", { status: "failed" }),
      edit("proposed.ts", "run", { status: "running" }),
      approval(),
      edit("later.ts"),
    ]);
    expect(files).toEqual(["Card.tsx", "cards.css", "bouquets.ts"]);
  });

  it("uses the folder of the session that asked, and nothing from an unknown request", () => {
    const asking = ProviderSessionId.make("asking");
    const providerSessions = [
      { id: ProviderSessionId.make("idle"), cwd: "/work/other" },
      { id: asking, cwd: "/work/shop" },
    ];
    const live = { type: "live" as const, providerSessionId: asking };
    const gone = { type: "not_resumable" as const, reason: "restarted" };
    const folder = (responseCapability: typeof live | typeof gone) =>
      read([approval()], {
        providerSessions,
        runtimeRequests: [{ id: REQUEST, responseCapability }],
      }).folder;
    expect(folder(live)).toBe("/work/shop");
    expect(folder(gone)).toBeNull();
    expect(read([typed("Hello"), edit("a.ts")], { providerSessions })).toEqual({
      command: null,
      folder: null,
      said: [],
      files: [],
    });
  });
});
