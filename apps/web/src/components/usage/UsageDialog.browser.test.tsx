import "~/index.css";
import {
  buildWorkflowUsage,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type UsageScope,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import type { ProjectFaviconProject } from "../ProjectFavicon";

const fixture = vi.hoisted(() => ({
  read: vi.fn<typeof import("../../state/usageReport").readUsage>(),
  thread: null as unknown,
  project: null as (ProjectFaviconProject & { id: ProjectId }) | null,
}));
vi.mock(import("../../state/usageReport"), () => ({
  readUsage: fixture.read,
  requestWorkflowUsage: vi.fn(),
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useThreadShell: ((ref: unknown) => (ref === null ? null : fixture.thread)) as never,
  useProject: ((ref: unknown) => (ref === null ? null : fixture.project)) as never,
}));
vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: (() => vi.fn()) as never,
}));

import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { closeUsageDialog, openUsageDialog } from "./usageDialogState";
import { UsageDialogHost } from "./UsageDialog";

const environmentId = EnvironmentId.make("env");
const threadId = ThreadId.make("thread:a");
const projectId = ProjectId.make("project:a");
const report = (scope: UsageScope) =>
  buildWorkflowUsage({
    scope,
    environmentId: "env",
    generatedAt: "2026-11-27T10:01:00.000Z",
    threads: [],
    tasks: [],
    records: [],
  });

const ui = (
  <AppAtomRegistryProvider>
    <UsageDialogHost />
  </AppAtomRegistryProvider>
);

function seed() {
  closeUsageDialog();
  fixture.thread = { environmentId, id: threadId, projectId };
  fixture.project = {
    environmentId,
    id: projectId,
    title: "receipts",
    workspaceRoot: "/projects/receipts",
  };
  fixture.read.mockReset();
  fixture.read.mockImplementation(async (_environmentId, scope) => ({
    ok: true,
    usage: report(scope),
  }));
  return { [Symbol.dispose]: closeUsageDialog };
}

it("widens a conversation's report to its project, reading each once and only when shown", async () => {
  await page.viewport(1280, 900);
  using _open = seed();
  await using _view = await render(ui);
  openUsageDialog({
    environmentId,
    scope: { kind: "thread", threadId },
    title: "Ship printable receipts",
    startWithSummary: true,
  });
  const summary = page.getByRole("dialog", { name: "Thread usage" });
  await expect.element(summary).toBeVisible();
  await expect.element(summary.getByText("Requests", { exact: true })).toBeVisible();
  expect(fixture.read.mock.calls).toEqual([[environmentId, { kind: "thread", threadId }]]);
  await summary.getByRole("button", { name: "Show details" }).click();
  const dialog = page.getByRole("dialog", { name: "Usage and timing" });
  await expect.element(dialog).toBeVisible();
  await expect.element(page.getByText("Ship printable receipts")).toBeVisible();
  await expect.element(page.getByLabelText("Workflow totals")).toBeVisible();
  expect(fixture.read.mock.calls).toEqual([[environmentId, { kind: "thread", threadId }]]);

  await page.getByRole("button", { name: "Project", exact: true }).click();
  await vi.waitFor(() =>
    expect(document.querySelector("[data-usage-scope]")?.getAttribute("data-usage-scope")).toBe(
      "project",
    ),
  );
  await expect.element(page.getByText("receipts", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Conversation", exact: true }).click();
  await expect.element(page.getByText("Ship printable receipts")).toBeVisible();
  await page.getByRole("button", { name: "Project", exact: true }).click();
  await expect.element(page.getByText("receipts", { exact: true })).toBeVisible();
  expect(fixture.read.mock.calls).toEqual([
    [environmentId, { kind: "thread", threadId }],
    [environmentId, { kind: "project", projectId }],
  ]);
});

it("offers no other scope for a project's report, or for a conversation whose project is not listed", async () => {
  await page.viewport(390, 844);
  using _open = seed();
  await using _view = await render(ui);
  openUsageDialog({ environmentId, scope: { kind: "project", projectId }, title: "receipts" });
  await expect.element(page.getByLabelText("Workflow totals")).toBeVisible();
  expect(page.getByRole("button", { name: "Conversation", exact: true }).query()).toBeNull();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);

  fixture.project = null;
  openUsageDialog({ environmentId, scope: { kind: "thread", threadId }, title: "Elsewhere" });
  await expect.element(page.getByText("Elsewhere")).toBeVisible();
  await expect.element(page.getByLabelText("Workflow totals")).toBeVisible();
  expect(page.getByRole("button", { name: "Project", exact: true }).query()).toBeNull();
});
