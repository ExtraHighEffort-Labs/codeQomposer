import { ThreadId, type WorktreeSetupSnapshot } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { WorktreeSetupCard } from "./WorktreeSetupCard";

function snapshot(overrides: Partial<WorktreeSetupSnapshot>): WorktreeSetupSnapshot {
  return {
    threadId: ThreadId.make("thread-1"),
    phase: "running",
    startedAt: "2026-10-26T12:00:00.000Z",
    endedAt: null,
    branch: "t3/feature",
    baseRef: "main",
    worktreePath: "/repo/.t3/worktrees/feature",
    setupScript: null,
    stages: [
      {
        id: "fetch",
        status: "done",
        startedAt: "2026-10-26T12:00:00.000Z",
        endedAt: "2026-10-26T12:00:03.000Z",
        percent: null,
        detail: null,
        tail: [],
      },
      {
        id: "checkout",
        status: "running",
        startedAt: "2026-10-26T12:00:03.000Z",
        endedAt: null,
        percent: null,
        detail: null,
        tail: [],
      },
    ],
    error: null,
    sequence: 1,
    ...overrides,
  };
}

it("keeps long failure output scrollable and setup details reachable in a narrow chat", async () => {
  const failed = snapshot({
    phase: "failed",
    endedAt: "2026-10-26T12:00:05.000Z",
    setupScript: {
      name: "Install",
      command: "pnpm install --frozen-lockfile",
      terminalId: "install",
    },
    stages: [
      {
        ...snapshot({}).stages[0]!,
        id: "setup-script",
        status: "failed",
        tail: ["Install failed in " + "nested/".repeat(60) + "client"],
      },
    ],
    error: "Failed to install dependencies.",
  });
  await using screen = await render(
    <div style={{ width: "18rem" }}>
      <WorktreeSetupCard
        snapshot={failed}
        onCancel={vi.fn()}
        onWorkLocally={null}
        onOpenTerminal={vi.fn()}
      />
    </div>,
  );
  const error = screen.getByRole("alert");
  const output = error.getByText(/Install failed in nested/);
  await expect.element(output).toBeVisible();
  await vi.waitFor(() =>
    expect(output.element().scrollWidth).toBeGreaterThan(output.element().clientWidth),
  );
  await expect.element(error.getByRole("button", { name: "Cancel setup" })).not.toBeInTheDocument();
  await expect.element(error.getByRole("button", { name: "Open terminal" })).toBeEnabled();
  await error.getByRole("button", { name: "Details" }).click();
  await expect.element(error.getByText("pnpm install --frozen-lockfile")).toBeVisible();
  await vi.waitFor(() =>
    expect(error.element().scrollWidth).toBeLessThanOrEqual(error.element().clientWidth),
  );
});
