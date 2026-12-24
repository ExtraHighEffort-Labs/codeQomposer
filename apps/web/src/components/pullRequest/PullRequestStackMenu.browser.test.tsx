import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({ detail: "", submit: vi.fn() }));

vi.mock(import("~/state/use-atom-command"), async () => {
  const { PullRequestOperationError } = await import("@t3tools/contracts");
  const { Cause } = await import("effect");
  const { AsyncResult } = await import("effect/reactivity");
  return {
    useAtomCommand: (() => async (request: unknown) => {
      state.submit(request);
      return AsyncResult.failure(
        Cause.fail(new PullRequestOperationError({ operation: "runAction", detail: state.detail })),
      );
    }) as never,
  };
});

import "~/index.css";
import { render } from "../../../test/render";
import { ToastProvider } from "../ui/toast";
import { PullRequestStackMenu } from "./PullRequestStackMenu";

function setup(detail: string) {
  state.detail = detail;
  state.submit.mockReset();
}

const HEAD_MOVED = "The stack head moved. Refresh the stack before trying again.";

it.each([{ label: "Merge stack", detail: HEAD_MOVED, description: HEAD_MOVED }])(
  "$label refused with $detail shows $description",
  async (row) => {
    setup(row.detail);
    await using screen = await render(
      <ToastProvider>
        <PullRequestStackMenu
          environmentId={EnvironmentId.make("environment")}
          reference={{
            projectId: ProjectId.make("project"),
            repository: "owner/repository",
            number: 2,
          }}
          hostLabel="GitHub"
          terminology={sourceControlClients.get("github").changeRequest}
          stack={{
            id: "stack",
            revision: "reviewed",
            number: 1,
            url: "https://github.com/owner/repository/stack/1",
            base: "main",
            layers: [{ number: 2, headBranch: "feature", headSha: "abc123", state: "open" }],
          }}
          canMerge
          shownHeadSha="shown"
          stale={false}
          canRebase
          canAutoMerge={false}
          preferAutoMerge={false}
          autoMergeArmed={false}
          canCancelAutoMerge={false}
          mergeMethod="squash"
          onActed={() => {}}
        />
      </ToastProvider>,
    );
    if (row.label === "Rebase stack") {
      await screen.getByRole("button", { name: "Stack 1, layer 1 of 1" }).click();
      await page.getByRole("menuitem", { name: row.label }).click();
    } else {
      await screen.getByRole("button", { name: row.label, exact: true }).click();
    }
    await page.getByRole("dialog").getByRole("button", { name: row.label, exact: true }).click();
    await expect.element(page.getByText(row.description, { exact: true })).toBeInTheDocument();
    // The stack's own read can be ahead of the head the reader was shown; a merge lands only that one.
    const sent = state.submit.mock.calls.map(([call]) => call.input);
    expect(sent).toEqual([
      expect.objectContaining(
        row.label === "Merge stack"
          ? { expectedHeadSha: "shown", expectedStackHeads: [{ number: 2, headSha: "abc123" }] }
          : { action: "update-branch" },
      ),
    ]);
    if (row.label !== "Merge stack") expect(sent[0]).not.toHaveProperty("expectedHeadSha");
  },
);

it.each([
  { action: "merge", label: "Merge stack", confirm: "Merge stack" },
  { action: "enable-auto-merge", label: "Auto-merge stack", confirm: "Enable auto-merge" },
])("requires a new $action confirmation after the reviewed stack changes", async (row) => {
  setup(HEAD_MOVED);
  const menu = (base: string) => (
    <ToastProvider>
      <PullRequestStackMenu
        environmentId={EnvironmentId.make("environment")}
        reference={{ projectId: ProjectId.make("project"), repository: "acme/web", number: 2 }}
        hostLabel="GitHub"
        terminology={sourceControlClients.get("github").changeRequest}
        stack={{
          id: "stack",
          number: 50,
          url: "https://github.com/acme/web/stacks/50",
          base,
          revision: `reviewed-${base}`,
          layers: [1, 2, 3].map((number) => ({
            number,
            title: `Title ${number}`,
            headBranch: `branch-${number}`,
            headSha: `sha-${number}`,
            state: "open" as const,
          })),
        }}
        canMerge
        shownHeadSha="sha-2"
        stale={false}
        canRebase
        canAutoMerge={row.action === "enable-auto-merge"}
        preferAutoMerge
        autoMergeArmed={false}
        canCancelAutoMerge={false}
        mergeMethod="squash"
        onActed={() => {}}
      />
    </ToastProvider>
  );
  await using screen = await render(menu("main"));
  const trigger = screen.getByRole("button", { name: row.label, exact: true });
  const dialog = page.getByRole("dialog");
  const submit = dialog.getByRole("button", { name: row.confirm, exact: true });
  const cancel = dialog.getByRole("button", { name: "Cancel" });
  await trigger.click();
  await expect.element(dialog).toBeVisible();
  const summary = dialog.element().textContent;
  expect(summary).toContain("into main using squash");
  expect(summary).toContain("branch-1");
  expect(summary).toContain("branch-2");
  expect(summary).not.toContain("branch-3");
  await cancel.click();
  await expect.element(dialog).not.toBeInTheDocument();
  await trigger.click();
  await screen.rerender(menu("release"));
  await expect.element(submit).toBeDisabled();
  await cancel.click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(state.submit).not.toHaveBeenCalled();
  await trigger.click();
  await submit.click();
  expect(state.submit).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      input: expect.objectContaining({
        action: row.action,
        expectedStackRevision: "reviewed-release",
        expectedHeadSha: "sha-2",
        expectedStackHeads: [
          { number: 1, headSha: "sha-1" },
          { number: 2, headSha: "sha-2" },
        ],
        mergeMethod: "squash",
      }),
    }),
  );
});
