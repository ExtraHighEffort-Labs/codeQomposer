import {
  buildWorkflowUsage,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type UsageRequestRecord,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { UsageReport } from "./UsageReport";
import "~/index.css";

const read = vi.hoisted(() => vi.fn<typeof import("../../state/usageReport").readUsage>());
vi.mock(import("../../state/usageReport"), () => ({
  readUsage: read,
  requestWorkflowUsage: vi.fn(),
}));

const environmentId = EnvironmentId.make("env");
const threadId = ThreadId.make("thread:a");
const projectId = ProjectId.make("project:a");
const turn: UsageRequestRecord = {
  id: "turn-a",
  kind: "implementation",
  origin: "application",
  operation: "native_turn",
  threadId,
  projectId,
  taskId: "B",
  revision: 2,
  approvalId: "harness-task:b",
  runId: "run-b",
  attemptId: "attempt-b",
  provider: "codex",
  model: "test-model",
  outcome: "completed",
  result: "succeeded",
  usageStatus: "complete",
  requestedAt: "2026-11-27T10:00:00.000Z",
  startedAt: "2026-11-27T10:00:01.000Z",
  completedAt: "2026-11-27T10:00:05.000Z",
  queueMs: 1000,
  executionMs: 4000,
  inputTokens: 900,
  cachedInputTokens: 400,
  cacheWriteTokens: 10,
  outputTokens: 60,
  reasoningTokens: 5,
  internalTurns: 2,
  otherInputTokens: null,
  otherOutputTokens: null,
  delivery: {
    mode: "oncePerContext",
    form: "reference",
    chars: 312,
    reason: "same_native_context",
    restore: "uncertain",
    restoreChars: 2100,
  },
  serverSteers: 1,
};
const native: UsageRequestRecord = {
  ...turn,
  id: "turn-native",
  origin: "providerNative",
  queueMs: null,
  requestedAt: "2026-11-27T10:00:06.000Z",
  startedAt: "2026-11-27T10:00:06.000Z",
  completedAt: "2026-11-27T10:00:07.000Z",
  executionMs: 1000,
  delivery: null,
  serverSteers: 0,
};
const title: UsageRequestRecord = {
  ...turn,
  id: "helper-title",
  kind: "helper",
  operation: "generateThreadTitle",
  taskId: null,
  revision: null,
  approvalId: null,
  runId: null,
  attemptId: null,
  model: "small-model",
  requestedAt: "2026-11-27T09:59:00.000Z",
  startedAt: "2026-11-27T09:59:00.000Z",
  completedAt: "2026-11-27T09:59:01.000Z",
  queueMs: null,
  executionMs: 1000,
  usageStatus: "unavailable",
  inputTokens: null,
  cachedInputTokens: null,
  cacheWriteTokens: null,
  outputTokens: null,
  reasoningTokens: null,
  internalTurns: null,
  delivery: null,
  serverSteers: 0,
};
const threadUsage = buildWorkflowUsage({
  scope: { kind: "thread", threadId },
  environmentId: "env",
  generatedAt: "2026-11-27T10:01:00.000Z",
  threads: [{ threadId, title: "Archive filter" }],
  tasks: [{ taskId: "B", revision: 2, approvalIds: ["harness-task:b"] }],
  records: [title, turn, native],
});

it("shows each request's origin, model, timing and unconfirmed restore", async () => {
  const onOpenResult = vi.fn();
  await using view = await render(
    <UsageReport
      environmentId={environmentId}
      scope={{ kind: "thread", threadId }}
      read={Promise.resolve({ ok: true, usage: threadUsage })}
      onOpenResult={onOpenResult}
    />,
  );
  const totals = view.getByLabelText("Workflow totals");
  await expect.element(totals).toBeVisible();
  // Requests are what codeQomposer sent; the provider's own turn is counted apart.
  expect(totals.element().textContent).toContain("Requests 2");
  expect(totals.element().textContent).toContain("Provider turns 1");
  expect(totals.element().textContent).toContain("Plan restores 1");
  // A title request that reported nothing keeps the input total marked partial.
  expect(totals.element().textContent).toContain("Input 1,800+");
  expect(view.getByText("Provider usage covers 2 of 3 records.").element()).toBeTruthy();
  // An unconfirmed restore is never shown as delivered.
  const byTask = view.getByRole("table", { name: "By task" });
  expect(byTask.element().textContent).toContain(
    "Reference · 312 chars, full plan after compaction unconfirmed, not counted as delivered",
  );
  const requests = view.getByRole("region", { name: "Requests" });
  const rows = requests.getByRole("listitem").elements();
  // Newest first.
  expect(rows[0]!.textContent).toContain("Continued by the provider");
  expect(rows[2]!.textContent).toContain("Conversation title");
  await requests.getByText("Agent turn").nth(1).click();
  const detail = rows[1]!.textContent ?? "";
  expect(detail).toContain("Sent by codeQomposer · Agent turn");
  expect(detail).toContain("codex · test-model");
  expect(detail).toContain("Task B · Revision 2");
  expect(detail).toContain("Waiting1.0 s");
  expect(detail).toContain("Running4.0 s");
  expect(detail).toContain("Overall5.0 s");
  await requests.getByRole("button", { name: "Open result" }).click();
  expect(onOpenResult).toHaveBeenCalledWith({
    threadId,
    approvalId: "harness-task:b",
    revision: 2,
  });
  // A provider turn has no wait of its own: unknown, never zero.
  await requests.getByText("Agent turn").first().click();
  expect(rows[0]!.textContent).toContain("WaitingNot recorded");
});

it("puts a result's own requests first", async () => {
  await using view = await render(
    <UsageReport
      environmentId={environmentId}
      scope={{ kind: "thread", threadId }}
      read={Promise.resolve({ ok: true, usage: threadUsage })}
      focusApprovalId="harness-task:b"
    />,
  );
  await expect.element(view.getByLabelText("Task B totals")).toBeVisible();
  const rows = view.getByRole("region", { name: "Requests" }).getByRole("listitem").elements();
  expect(rows.map((row) => row.hasAttribute("data-mh-focus"))).toEqual([true, true, false]);
});

it("lists a project's conversations and its helpers without a conversation", async () => {
  const projectHelper: UsageRequestRecord = { ...title, id: "helper-branch", threadId: null };
  const usage = buildWorkflowUsage({
    scope: { kind: "project", projectId },
    environmentId: "env",
    generatedAt: "2026-11-27T10:01:00.000Z",
    threads: [{ threadId, title: "Archive filter" }],
    tasks: [],
    records: [title, turn, projectHelper],
  });
  await using view = await render(
    <UsageReport
      environmentId={environmentId}
      scope={{ kind: "project", projectId }}
      read={Promise.resolve({ ok: true, usage })}
    />,
  );
  const table = view.getByRole("table", { name: "By conversation" });
  await expect.element(table).toBeVisible();
  expect(table.getByRole("row", { name: /Archive filter/ }).element().textContent).toContain("2");
  expect(
    table.getByRole("row", { name: /Project helpers without a conversation/ }).element()
      .textContent,
  ).toContain("1");
});

it("offers a retry when the report cannot be read, keeping the old one while it reads", async () => {
  read.mockResolvedValueOnce({ ok: true, usage: threadUsage });
  await using view = await render(
    <UsageReport
      environmentId={environmentId}
      scope={{ kind: "thread", threadId }}
      read={Promise.resolve({ ok: false })}
    />,
  );
  await expect.element(view.getByRole("alert")).toBeVisible();
  await view.getByRole("button", { name: "Refresh usage" }).click();
  await expect.element(view.getByLabelText("Workflow totals")).toBeVisible();
  expect(read).toHaveBeenCalledWith(environmentId, { kind: "thread", threadId });
});

it("exports exactly the report on screen and fits a phone-width column", async () => {
  await using view = await render(
    <div style={{ width: 390, display: "grid" }} data-testid="phone">
      <UsageReport
        environmentId={environmentId}
        scope={{ kind: "thread", threadId }}
        read={Promise.resolve({ ok: true, usage: threadUsage })}
      />
    </div>,
  );
  await expect.element(view.getByLabelText("Workflow totals")).toBeVisible();
  await view.getByRole("region", { name: "Requests" }).getByText("Agent turn").nth(1).click();
  const panel = view.getByTestId("phone").element();
  expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
  const created: Blob[] = [];
  const createObjectURL = vi
    .spyOn(URL, "createObjectURL")
    .mockImplementation((blob) => (created.push(blob as Blob), "blob:usage"));
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  await view.getByRole("button", { name: "Export JSON" }).click();
  expect(JSON.parse(await created[0]!.text())).toEqual(threadUsage);
  createObjectURL.mockRestore();
  click.mockRestore();
});

const review: UsageRequestRecord = {
  ...turn,
  id: "review-b",
  kind: "review",
  operation: "reviewTaskResult",
  provider: "claude",
  model: "review-model",
  requestedAt: "2026-11-27T10:00:08.000Z",
  startedAt: "2026-11-27T10:00:08.000Z",
  completedAt: "2026-11-27T10:00:10.000Z",
  inputTokens: 300,
  cachedInputTokens: 0,
  outputTokens: 20,
  internalTurns: null,
  delivery: null,
  serverSteers: 0,
};
const usageOf = (records: UsageRequestRecord[]) =>
  buildWorkflowUsage({
    scope: { kind: "thread", threadId },
    environmentId: "env",
    generatedAt: "2026-11-27T10:01:00.000Z",
    threads: [{ threadId, title: "Archive filter" }],
    tasks: [{ taskId: "B", revision: 2, approvalIds: ["harness-task:b"] }],
    records,
  });
const reportOf = (records: UsageRequestRecord[]) => (
  <UsageReport
    environmentId={environmentId}
    scope={{ kind: "thread", threadId }}
    read={Promise.resolve({ ok: true, usage: usageOf(records) })}
  />
);

it("sets implementation beside reviews, with each side's own agent and model", async () => {
  await using view = await render(reportOf([title, turn, native, review]));
  const split = view.getByRole("region", { name: "Implementation and review" });
  await expect.element(split).toBeVisible();
  const [implementation, reviews] = split.element().querySelectorAll(".mh-usage-side");
  // The provider's own turn counts in the tokens and not in the requests codeQomposer sent.
  expect(implementation!.textContent).toContain("ImplementationImplementercodextest-model");
  expect(implementation!.textContent).toContain("Requests 1");
  expect(implementation!.textContent).toContain("Input 1,800");
  expect(reviews!.textContent).toContain("ReviewsReviewerclaudereview-model");
  expect(reviews!.textContent).toContain("Requests 1");
  expect(reviews!.textContent).toContain("Input 300");
  // A reported zero is a zero; a counter the provider never sent is not.
  expect(reviews!.textContent).toContain("Cache read 0");
  expect(reviews!.textContent).toContain("Internal turns Not reported");
  expect(
    split
      .getByText(
        "Of the input tokens reported so far: implementation 86%, reviews 14%. Reviews run in their own isolated session, so they share no cache with the implementer.",
      )
      .element(),
  ).toBeTruthy();
  const [own, other] = split.element().querySelectorAll<HTMLElement>(".mh-usage-split > span");
  expect([own!.style.flexGrow, other!.style.flexGrow]).toEqual(["1800", "300"]);
  expect(view.container.textContent).not.toMatch(/sav(ed|ing|ings)\b|cheaper/i);
});

it("compares nothing when a side reported no input", async () => {
  await using view = await render(
    reportOf([turn, { ...review, inputTokens: null, usageStatus: "partial" }]),
  );
  const split = view.getByRole("region", { name: "Implementation and review" });
  await expect.element(split).toBeVisible();
  const reviews = split.element().querySelectorAll(".mh-usage-side")[1]!;
  expect(reviews.textContent).toContain("Input Not reported");
  expect(split.element().querySelector(".mh-usage-split")).toBeNull();
  expect(split.element().textContent).not.toContain("%");
});

it("keeps a small share from reading as none, and a side with no requests from reading as unreported", async () => {
  await using small = await render(reportOf([{ ...turn, inputTokens: 99_900 }, review]));
  await expect.element(small.getByText(/implementation >99%, reviews <1%/)).toBeVisible();
  await small.unmount();

  await using none = await render(reportOf([turn]));
  const split = none.getByRole("region", { name: "Implementation and review" });
  await expect.element(split).toBeVisible();
  const reviews = split.element().querySelectorAll(".mh-usage-side")[1]!;
  expect(reviews.textContent).toBe("ReviewsRequests 0");
  expect(split.element().textContent).not.toContain("isolated session");
});

it("leaves the split out of a conversation that ran no planned task", async () => {
  await using view = await render(reportOf([title]));
  await expect.element(view.getByLabelText("Workflow totals")).toBeVisible();
  expect(view.getByText("Implementation and review").query()).toBeNull();
});

it("says a request still at work is not final", async () => {
  await using view = await render(
    reportOf([
      {
        ...turn,
        result: "pending",
        outcome: "running",
        usageStatus: "pending",
        completedAt: null,
        executionMs: null,
      },
    ]),
  );
  const row = view.getByRole("region", { name: "Requests" }).getByRole("listitem");
  await expect.element(row).toBeVisible();
  expect(row.element().querySelector("summary")!.textContent).toContain("Not final while running");
});

it("shows Cache write in Implementation and review and per-request token counters in RequestDetail", async () => {
  const reviewWithNullWrite: UsageRequestRecord = {
    ...review,
    cacheWriteTokens: null,
  };
  const partialClaudeHelper: UsageRequestRecord = {
    ...title,
    id: "helper-partial",
    provider: "claudeAgent",
    model: "claude-haiku-5-5",
    usageStatus: "partial",
    inputTokens: 15,
    cachedInputTokens: 5,
    cacheWriteTokens: null,
    outputTokens: 4,
  };
  await using view = await render(reportOf([turn, reviewWithNullWrite, partialClaudeHelper]));
  const split = view.getByRole("region", { name: "Implementation and review" });
  await expect.element(split).toBeVisible();
  const [implementation, reviews] = split.element().querySelectorAll(".mh-usage-side");
  expect(implementation!.textContent).toContain("Cache write 10");
  expect(reviews!.textContent).toContain("Cache write Not reported");

  // Partial status marks summed Input as lower-bound <n>+ even when missing is 0.
  const totals = view.getByLabelText("Workflow totals");
  expect(totals.element().textContent).toContain("Input 1,215+");
  expect(totals.element().querySelector("[data-mh-partial]")?.textContent).toBe("1,215+");

  // Open RequestDetail for each request and verify missing vs 0 vs partial lower-bound.
  const requests = view.getByRole("region", { name: "Requests" });
  const rows = requests.getByRole("listitem").elements();
  // Newest first: partialClaudeHelper (0), reviewWithNullWrite (1), turn (2)
  await requests.getByText("Conversation title").click();
  expect(rows[0]!.textContent).toContain("Input15+");
  expect(rows[0]!.textContent).toContain("Cache read5");
  expect(rows[0]!.textContent).toContain("Cache writeNot reported");
  expect(rows[0]!.textContent).toContain("Output4");

  await requests.getByText("Task review").click();
  expect(rows[1]!.textContent).toContain("Input300");
  expect(rows[1]!.textContent).toContain("Cache read0");
  expect(rows[1]!.textContent).toContain("Cache writeNot reported");
  expect(rows[1]!.textContent).toContain("Output20");

  await requests.getByText("Agent turn").click();
  expect(rows[2]!.textContent).toContain("Input900");
  expect(rows[2]!.textContent).toContain("Cache read400");
  expect(rows[2]!.textContent).toContain("Cache write10");
  expect(rows[2]!.textContent).toContain("Output60");
});

it("renders normalized steered Claude partial turn without exact 0 or 5 on omitted cache counters", async () => {
  const steeredTurn: UsageRequestRecord = {
    ...turn,
    id: "turn-steered-partial",
    provider: "claudeAgent",
    model: "claude-sonnet-5-5",
    usageStatus: "partial",
    inputTokens: 25,
    cachedInputTokens: null,
    cacheWriteTokens: null,
    outputTokens: 6,
    serverSteers: 1,
  };
  await using singleView = await render(reportOf([steeredTurn]));
  const split = singleView.getByRole("region", { name: "Implementation and review" });
  await expect.element(split).toBeVisible();
  const impl = split.element().querySelectorAll(".mh-usage-side")[0]!;
  expect(impl.textContent).toContain("Input 25+");
  expect(impl.textContent).toContain("Cache read Not reported");
  expect(impl.textContent).toContain("Cache write Not reported");
  expect(impl.textContent).toContain("Output 6");

  const requests = singleView.getByRole("region", { name: "Requests" });
  await requests.getByText("Agent turn").click();
  const row = requests.getByRole("listitem").elements()[0]!;
  expect(row.textContent).toContain("Input25+");
  expect(row.textContent).toContain("Cache readNot reported");
  expect(row.textContent).toContain("Cache writeNot reported");
  expect(row.textContent).toContain("Output6");
  await singleView.unmount();

  const completeTurn: UsageRequestRecord = {
    ...turn,
    id: "turn-complete-claude",
    provider: "claudeAgent",
    model: "claude-sonnet-5-5",
    usageStatus: "complete",
    inputTokens: 100,
    cachedInputTokens: 0,
    cacheWriteTokens: 5,
    outputTokens: 20,
    serverSteers: 0,
  };
  await using combinedView = await render(reportOf([completeTurn, steeredTurn]));
  const combinedSplit = combinedView.getByRole("region", { name: "Implementation and review" });
  await expect.element(combinedSplit).toBeVisible();
  const combinedImpl = combinedSplit.element().querySelectorAll(".mh-usage-side")[0]!;
  expect(combinedImpl.textContent).toContain("Input 125+");
  expect(combinedImpl.textContent).toContain("Cache read 0+");
  expect(combinedImpl.textContent).toContain("Cache write 5+");
  expect(combinedImpl.textContent).toContain("Output 26");
});
