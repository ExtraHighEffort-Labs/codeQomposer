import type { LegendListRef } from "@legendapp/list/react";
import {
  EnvironmentId,
  MessageId,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { createRef, type ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

const mocked = vi.hoisted(() => ({
  detail: { data: null as unknown, error: null as string | null, isPending: false },
  detailTargets: [] as unknown[],
}));
vi.mock(import("../../state/environments"), async (load) => ({
  ...(await load()),
  useEnvironment: (() => ({
    serverConfig: {
      environment: { capabilities: { planProposals: true, plannedConnectorPolicy: true } },
    },
  })) as never,
}));
vi.mock(import("../../state/queries"), async (load) => ({
  ...(await load()),
  useTurnItemDetail: ((target: unknown) => {
    mocked.detailTargets.push(target);
    return mocked.detail;
  }) as never,
}));

import { render } from "../../../test/render";
import { deriveTimelineEntriesFromVisibleTurnItems } from "../../session-logic";
import { ConversationLayoutContext } from "./conversationLayoutContext";
import { MessagesTimeline } from "./MessagesTimeline";

type TimelineProps = ComponentProps<typeof MessagesTimeline>;
type Entry = TimelineProps["timelineEntries"][number];

const ENVIRONMENT_ID = EnvironmentId.make("environment-local");
const THREAD_ID = ThreadId.make("turns-thread");
const AT = "2026-11-30T10:00:00.000Z";
const RUN_ID = RunId.make("run-1");

function setup() {
  mocked.detail = { data: null, error: null, isPending: false };
  mocked.detailTargets = [];
}

let keys = 0;
function timeline(entries: ReadonlyArray<Entry>, props: Partial<TimelineProps> = {}) {
  return (
    <MessagesTimeline
      isWorking={false}
      listRef={createRef<LegendListRef | null>()}
      latestRun={null}
      turnDiffSummaries={[]}
      runs={[]}
      routeThreadKey={`${ENVIRONMENT_ID}:turns-${keys++}`}
      onOpenTurnDiff={() => {}}
      onOpenThread={() => {}}
      onForkFromRun={async () => {}}
      supportsConversationRollback={false}
      onRevertToTurnCount={() => {}}
      isRevertingCheckpoint={false}
      onImageExpand={() => {}}
      activeThreadEnvironmentId={ENVIRONMENT_ID}
      markdownCwd={undefined}
      resolvedTheme="light"
      timestampFormat="locale"
      workspaceRoot={undefined}
      anchorMessageId={null}
      onAnchorReady={() => {}}
      onAnchorSizeChanged={() => {}}
      contentInsetEndAdjustment={0}
      emptyPlaceholderInset={0}
      liveFollowEnabled
      onIsAtEndChange={() => {}}
      timelineEntries={entries as Entry[]}
      {...props}
    />
  );
}

async function show(entries: ReadonlyArray<Entry>, props: Partial<TimelineProps> = {}) {
  const container = document.createElement("div");
  container.style.cssText = "height: 900px; width: 900px; display: flex; flex-direction: column;";
  return render(timeline(entries, props), { container });
}

function said(
  id: string,
  role: "user" | "assistant",
  runId: string | null,
  text = `Text of ${id}`,
): Entry {
  return {
    id: `entry-${id}`,
    kind: "message",
    createdAt: AT,
    message: {
      id: MessageId.make(id),
      role,
      text,
      runId: runId === null ? null : RunId.make(runId),
      createdAt: AT,
      updatedAt: AT,
      streaming: false,
    },
  };
}

function item(type: string, fields: Record<string, unknown>): OrchestrationV2ProjectedTurnItem {
  const id = TurnItemId.make(type);
  return {
    position: 0,
    visibility: "local",
    sourceThreadId: THREAD_ID,
    sourceItemId: id,
    item: {
      id,
      threadId: THREAD_ID,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: null,
      startedAt: DateTime.makeUnsafe(AT),
      completedAt: DateTime.makeUnsafe(AT),
      updatedAt: DateTime.makeUnsafe(AT),
      type,
      ...fields,
    },
  } as never;
}

/** Work of no run, so nothing folds it away. */
const entriesOf = (...items: OrchestrationV2ProjectedTurnItem[]) =>
  deriveTimelineEntriesFromVisibleTurnItems({ visibleTurnItems: items, optimisticMessages: [] });

const run = (id: string, model: string) =>
  ({
    id: RunId.make(id),
    ordinal: 1,
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model },
  }) as never;

describe("turn heads", () => {
  it("names the model a run recorded and says nothing for a run that is not loaded", async () => {
    setup();
    const entries = [
      said("first", "user", null),
      said("first-answer", "assistant", "run-0"),
      said("second", "user", null),
      said("second-answer", "assistant", "run-1"),
    ];
    const props = { runs: [run("run-1", "recorded-model")] };
    await using screen = await show(entries, props);
    await expect.element(screen.getByText("Text of second-answer")).toBeVisible();
    const heads = [...screen.container.querySelectorAll("[data-turn-agent]")];
    expect(heads.map((head) => head.textContent)).toEqual(["recorded-model"]);
    const head = heads[0]!.getBoundingClientRect();
    const answer = screen.getByText("Text of second-answer").element().getBoundingClientRect();
    expect(head.bottom).toBeLessThanOrEqual(answer.top);

    await screen.rerender(
      <ConversationLayoutContext value={true}>
        <div data-chat-page="wide" className="h-full">
          <div data-chat-column className="flex h-full flex-col">
            {timeline(entries, props)}
          </div>
        </div>
      </ConversationLayoutContext>,
    );
    const portrait = screen.getByRole("img", { name: /recorded-model/ });
    await expect.element(portrait).toBeVisible();
    await expect.element(screen.getByText(/recorded-model/)).not.toBeInTheDocument();
    expect(screen.container.querySelectorAll("[data-turn-agent]")).toHaveLength(1);
    await portrait.hover();
    await expect.element(page.getByText(/recorded-model/)).toBeVisible();
  });
});

describe("activity rows", () => {
  it("shows an edit's diff in place, read only once the row is opened", async () => {
    setup();
    mocked.detail.data = {
      item: {
        ...item("file_change", { fileName: "src/notes.js" }).item,
        diffStr: [
          "--- a/src/notes.js",
          "+++ b/src/notes.js",
          "@@ -1,1 +1,3 @@",
          " export const notes = [];",
          "+export const tags = [];",
          "+export const pinned = [];",
          "",
        ].join("\n"),
      },
    };
    const onOpenToolDiff = vi.fn();
    await using screen = await show(entriesOf(item("file_change", { fileName: "src/notes.js" })), {
      onOpenToolDiff,
    });
    const row = screen.getByRole("button", { name: /src\/notes\.js/ });
    await expect.element(row).toHaveAttribute("aria-expanded", "false");
    expect(mocked.detailTargets).toEqual([]);
    expect(screen.container.querySelector(".mh-act-fact")).toBeNull();
    await row.click();
    const stat = () => screen.container.querySelector(".mh-diff-inline-stat")?.textContent;
    await vi.waitFor(() => expect(stat()).toBe("+2-0"));
    await screen.getByRole("button", { name: "Open diff" }).click();
    expect(onOpenToolDiff).toHaveBeenCalledWith(
      expect.objectContaining({ itemId: "file_change", threadId: THREAD_ID }),
    );
  });

  it("invents no counts for an edit whose patch was not recorded", async () => {
    setup();
    mocked.detail.data = { item: item("file_change", { fileName: "src/notes.js" }).item };
    await using screen = await show(entriesOf(item("file_change", { fileName: "src/notes.js" })));
    await screen.getByRole("button", { name: /src\/notes\.js/ }).click();
    await expect
      .element(screen.getByText("No patch available for this selection."))
      .toBeInTheDocument();
    expect(screen.container.querySelector(".mh-diff-inline-stat")).toBeNull();
  });

  it("says how a command ended", async () => {
    setup();
    await using screen = await show(
      entriesOf(
        item("command_execution", {
          input: "npm test",
          exitCode: 1,
          status: "failed",
          completedAt: DateTime.add(DateTime.makeUnsafe(AT), { seconds: 4 }),
        }),
      ),
    );
    await vi.waitFor(() => {
      const fact = screen.container.querySelector(".mh-act-fact");
      expect(fact?.textContent).toContain("exit 1");
      expect(fact?.getAttribute("data-tone")).toBe("bad");
    });
    expect(screen.container.querySelector(".mh-act-verb")?.textContent).toBe("Failed");
    expect(screen.container.querySelector(".mh-act-target")?.textContent).toBe("npm test");
  });

  it("marks an open question as waiting for you, not as work in progress", async () => {
    setup();
    await using screen = await show(
      entriesOf(
        item("user_input_request", {
          runId: RUN_ID,
          requestId: RuntimeRequestId.make("question"),
          status: "waiting",
          completedAt: null,
          questions: [{ id: "q", header: "Archive", question: "Hide them?", options: [] }],
        }),
      ),
      { isWorking: true, runningRunId: RUN_ID, activeTurnStartedAt: AT } as never,
    );
    await expect.element(screen.getByText("Hide them?", { exact: false })).toBeVisible();
    const row = screen.getByText("Input requested").element().closest(".mh-act")!;
    expect(row.querySelector(".fill-you")).not.toBeNull();
    expect(row.querySelector(".mh-glyph-spin")).toBeNull();
    expect(row.querySelector(".mh-act-fact")).toBeNull();
  });
});
