import "~/index.css";
import { EnvironmentId, NodeId, ProviderDriverKind, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { makeThreadFixture, makeThreadProjectionFixture } from "../../test-fixtures";
import { DockedAgentRuns } from "./AgentRunGroup";
import type { AgentActions, AgentRun } from "./AgentRuns";
import { useLiveRunDetails } from "./LiveRunDetails";

vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useConnectedEnvironmentIds: () => [EnvironmentId.make("environment-test")],
}));

function agents(count: number, onFollow: AgentActions["onFollow"]) {
  const lead = makeThreadFixture({ title: "Lead conversation" });
  const { environmentId, id: threadId } = lead;
  const runs = Array.from({ length: count }, (_, index): AgentRun => {
    const number = index + 1;
    const title = "Worker " + number;
    const childThreadId = ThreadId.make("child-" + number);
    const waiting = count > 2 && number > count - 2;
    const startedAt = lead.source.createdAt;
    const status = waiting ? "waiting" : "running";
    return {
      title,
      ref: { environmentId, threadId: childThreadId },
      status,
      needs: waiting ? "answer" : null,
      detail: waiting ? "Should I include the tablet layout in this check?".repeat(3) : "Checking",
      provider: "Codex",
      taskStartedAt: startedAt,
      latestRunId: null,
      agent: {
        id: NodeId.make("node-" + number),
        threadId,
        runId: null,
        parentNodeId: NodeId.make("root"),
        origin: "app_owned",
        createdBy: "agent",
        driver: ProviderDriverKind.make("codex"),
        providerInstanceId: lead.providerInstanceId,
        providerThreadId: null,
        childThreadId,
        nativeTaskRef: null,
        prompt: "Review layout " + number,
        title,
        model: null,
        status,
        result: null,
        startedAt,
        completedAt: null,
        updatedAt: startedAt,
      },
    };
  });
  const family: AgentActions = {
    main: { environmentId, threadId },
    mainTitle: lead.title,
    runs,
    selected: null,
    lastVisitedId: null,
    onFollow,
    onFollowUp: vi.fn(),
    onMain: vi.fn(),
    onInspect: vi.fn(),
    onSideQuestion: null,
  };
  return { lead, family };
}

function Delegation({ lead, family }: ReturnType<typeof agents>) {
  const details = useLiveRunDetails({
    enabled: true,
    live: true,
    context: null,
    thread: lead,
    runId: null,
    status: "working",
    projection: {
      ...makeThreadProjectionFixture(),
      subagents: family.runs.map((run) => run.agent),
    },
  });
  return (
    <div style={{ width: 320 }}>
      <DockedAgentRuns family={family} runs={family.runs} onViewAll={details.openAgents} />
      {details.renderDetails({ family, onOpenThread: vi.fn(), onDirectLead: () => true })}
    </div>
  );
}

it("keeps multiline lead instructions focused on resize and tabs to Add to composer", async () => {
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height),
  };
  await page.viewport(1440, 900);
  await using screen = await render(<Delegation {...agents(1, vi.fn())} />);
  await screen.getByRole("button", { name: "View all" }).click();
  await page.getByRole("button", { name: /^Lead conversation/ }).click();
  const instructions = page.getByRole("textbox", { name: "Agent instructions" });
  const add = page.getByRole("button", { name: "Add to composer" });
  await instructions.click();
  await userEvent.keyboard("Keep the draft{Enter}Check the files{Enter}Report back");
  await page.viewport(1024, 680);
  await expect.element(instructions).toHaveFocus();
  await expect.element(instructions).toHaveValue("Keep the draft\nCheck the files\nReport back");
  const field = instructions.element() as HTMLTextAreaElement;
  const style = getComputedStyle(field);
  expect(parseFloat(style.paddingInlineStart)).toBeGreaterThan(0);
  expect(parseFloat(style.paddingBlockStart)).toBeGreaterThan(0);
  expect(style.resize).toBe("none");
  expect(style.outlineStyle).toBe("none");
  expect(getComputedStyle(field.form!).outlineStyle).toBe("solid");
  expect(field.getBoundingClientRect().bottom).toBeLessThanOrEqual(
    add.element().getBoundingClientRect().top,
  );
  await userEvent.tab();
  await expect.element(add).toHaveFocus();
});

it("caps the dock at two workers and opens the pending decisions even when collapsed", async () => {
  const follow = vi.fn<AgentActions["onFollow"]>();
  await using screen = await render(<Delegation {...agents(0, follow)} />);
  const dock = () => screen.container.querySelector<HTMLElement>('[data-agent-runs="dock"]');
  expect(dock()).toBeNull();
  await screen.rerender(<Delegation {...agents(2, follow)} />);
  const height = dock()!.offsetHeight;
  expect(height).toBeGreaterThan(0);
  expect(dock()!.querySelectorAll("[data-run-row]")).toHaveLength(2);
  for (const count of [6, 12]) {
    await screen.rerender(<Delegation {...agents(count, follow)} />);
    const rows = dock()!.querySelectorAll("[data-run-row]");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("Worker " + (count - 1));
    expect(rows[1]?.textContent).toContain("Worker " + count);
    expect(dock()!.offsetHeight).toBe(height);
    expect(dock()!.scrollWidth).toBeLessThanOrEqual(dock()!.clientWidth);
  }
  const toggle = screen.getByRole("button", { name: /12 subagents/ });
  await toggle.click();
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  expect(dock()!.offsetHeight).toBeLessThan(height);
  const waiting = screen.getByRole("button", { name: "2 need you" });
  await waiting.click();
  const dialog = page.getByRole("dialog", { name: "Agents" });
  await expect
    .element(dialog.getByRole("button", { name: "Needs you 2" }))
    .toHaveAttribute("aria-pressed", "true");
  const workers = dialog.getByRole("list", { name: "Subagents" });
  expect(workers.element().children).toHaveLength(2);
  await workers.getByRole("button", { name: "Answer Worker 12" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(follow).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ ref: expect.objectContaining({ threadId: "child-12" }) }),
  );
  const viewAll = screen.getByRole("button", { name: "View all" });
  await viewAll.click();
  await expect.element(dialog.getByText("Lead conversation")).toBeVisible();
  expect(workers.element().children).toHaveLength(12);
  expect(workers.element().scrollHeight).toBeGreaterThan(workers.element().clientHeight);
  await dialog.getByRole("searchbox").fill("layout 8");
  const result = workers.getByRole("button", { name: /^Worker 8/ });
  await expect.element(result).toBeVisible();
  expect(workers.element().children).toHaveLength(1);
  await result.click();
  await expect.element(page.getByRole("heading", { name: "Agent activity" })).toBeVisible();
  await page.getByRole("button", { name: "All agents" }).first().click();
  await expect.element(result).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(viewAll).toHaveFocus();
});
