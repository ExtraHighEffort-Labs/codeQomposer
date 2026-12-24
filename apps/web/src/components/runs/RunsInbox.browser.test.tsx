import "~/index.css";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { buildRunGroups } from "./runGroups.logic";
import { RunsInbox } from "./RunsInbox";
import { RunsLive } from "./RunsLive";
import type { RunsView } from "./types";

it("bounds mounted run cards while retaining selection, tab order and distant matches", async () => {
  const environment = EnvironmentId.make("desktop");
  const { thread } = makeThreadProjectionFixture();
  const shells = Array.from({ length: 2_000 }, (_, index) => {
    const id = ThreadId.make(`thread-${index}`);
    return presentThreadShell(environment, {
      ...thread,
      id,
      projectId: ProjectId.make(`project-${Math.floor(index / 40)}`),
      lineage: { ...thread.lineage, rootThreadId: id },
      title: `Build ${index}`,
      latestRunId: RunId.make(`run-${index}`),
      activeRunId: null,
      status: "completed",
      pendingRuntimeRequest: null,
      latestVisibleMessage: null,
      latestUserMessageAt: null,
      hasActionableProposedPlan: false,
      itemCount: 2,
      visibleItemCount: 2,
    });
  });
  const groups = buildRunGroups(
    shells,
    [],
    ({ projectId }) => ({ project: projectId, projectKey: projectId, machine: "desktop" }),
    () => undefined,
  );
  const group = groups[1500]!;
  const view: RunsView = {
    groups,
    group,
    item: group.runs[0]!,
    attempt: null,
    stage: "overview",
    entries: [],
    choice: null,
    busy: false,
    error: null,
    canRetry: false,
    canReview: false,
    onAll: vi.fn(),
    onFollow: vi.fn(),
    onAccounts: vi.fn(),
    onChoice: vi.fn(),
    onConfirm: vi.fn(),
    onResume: vi.fn(),
    onPick: vi.fn(),
    onReview: vi.fn(),
    onCompare: vi.fn(),
    onOpen: vi.fn(),
  };
  await using screen = await render(
    <div style={{ height: 680, width: 520 }}>
      <RunsInbox view={view} />
    </div>,
  );
  const list = screen.container.querySelector<HTMLElement>("[data-ri-list]")!;
  const mounted = () => list.querySelectorAll("[data-ri-run-main]").length;
  expect(screen.container.querySelector('[data-ri-filter="all"] b')?.textContent).toBe("2000");
  expect(mounted()).toBeLessThan(60);
  const current = list.querySelector<HTMLButtonElement>('[aria-current="true"]')!;
  expect(current.textContent).toContain("Build 1500");
  current.focus({ preventScroll: true });
  await userEvent.tab();
  await expect.element(screen.getByRole("button", { name: /Build 1501/ })).toHaveFocus();
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  await expect.element(current).toHaveFocus();

  list.scrollTop = list.scrollHeight / 2;
  await vi.waitFor(() => {
    const bounds = list.getBoundingClientRect();
    const row = Array.from(list.querySelectorAll("[data-ri-run-main]")).find((button) => {
      const box = button.getBoundingClientRect();
      return box.top >= bounds.top && box.bottom <= bounds.bottom;
    });
    expect(row?.textContent).toMatch(/Build (9\d\d|10\d\d)/);
  });
  expect(document.activeElement).toBe(current);
  expect(mounted()).toBeLessThan(60);
  await screen.getByRole("searchbox").fill("Build 1943");
  await screen.getByRole("button", { name: /^Ready\s*1$/ }).click();
  await screen.getByRole("button", { name: /Build 1943/ }).click();
  expect(view.onFollow).toHaveBeenCalledWith(groups[1943]!.runs[0]);

  const open = vi.fn();
  await screen.rerender(
    <div style={{ height: 620, width: 390 }}>
      <RunsLive groups={groups} restored={null} onOpen={open} />
    </div>,
  );
  const live = screen.container.querySelector<HTMLElement>("[data-runs-live]")!;
  const rows = live.querySelectorAll("[data-live-open]");
  expect(rows.length).toBeLessThan(60);
  expect(live.scrollWidth).toBe(live.clientWidth);
  await screen.getByRole("searchbox").fill("Build 1943");
  await screen.getByRole("button", { name: /^Working\b/ }).click();
  await expect.element(screen.getByRole("button", { name: /Build 1943/ })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: /^Completed\b/ }).click();
  await screen.getByRole("button", { name: /Build 1943/ }).click();
  expect(open).toHaveBeenCalledWith(groups[1943], groups[1943]!.runs[0], false);
});
