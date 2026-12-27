import type { ChildThreadApproval } from "@t3tools/client-runtime/state/thread-requests";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

const state = vi.hoisted(() => ({
  respond: vi.fn(),
  approvalsAtom: null as unknown,
  canOperate: true,
  connected: true,
  inputs: [] as {
    id: ThreadId;
    environmentId: EnvironmentId;
    title: string;
    hasPendingUserInput: boolean;
  }[],
}));

vi.mock("../../state/presentation", async (original) => ({
  ...(await original<typeof import("../../state/presentation")>()),
  useEnvironmentConnection: (id: EnvironmentId) => ({
    connection: { phase: id !== "child-env" || state.connected ? "connected" : "reconnecting" },
  }),
}));
vi.mock("../../state/session", async (original) => ({
  ...(await original<typeof import("../../state/session")>()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: (environmentId: EnvironmentId) =>
    environmentId === "child-env" && state.canOperate,
}));
vi.mock("../../state/entities", () => ({ useChildThreadInputs: () => state.inputs }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => state.respond }));
vi.mock("../../state/threads", () => ({
  childThreadApprovalsAtom: () => state.approvalsAtom,
  useThreadForPlan: () => false,
  threadEnvironment: { respondToApproval: {} },
}));

import { ChildThreadApprovals } from "./ChildThreadApprovals";

function setup() {
  state.canOperate = true;
  state.connected = true;
  state.inputs = [];
  state.respond.mockReset();
  state.respond
    .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("Child environment offline"))))
    .mockResolvedValueOnce(AsyncResult.success(undefined));
  const thread = {
    environmentId: EnvironmentId.make("child-env"),
    threadId: ThreadId.make("child"),
  };
  state.approvalsAtom = Atom.make<ReadonlyArray<ChildThreadApproval>>([
    {
      thread,
      title: "Compile task",
      approval: {
        requestId: RuntimeRequestId.make("approval"),
        requestKind: "command",
        detail: "Run compiler",
        createdAt: "2026-11-01T00:00:00.000Z",
        responseCapability: "live",
      },
    },
  ]);
  return thread;
}

const parent = {
  environmentId: EnvironmentId.make("parent-env"),
  threadId: ThreadId.make("parent"),
};

it("disables a live approval when the child disconnects with a cached grant", async () => {
  setup();
  state.connected = false;
  await using screen = await render(
    <ChildThreadApprovals threadRef={parent} onOpenThread={vi.fn()} />,
  );
  await expect.element(screen.getByText("Reconnect to respond to this request.")).toBeVisible();
  const allow = screen.getByRole("button", { name: "Allow once", exact: true });
  await expect.element(allow).toBeDisabled();
});

it("checks the child grant at submit and clears a failed decision when the user retries", async () => {
  const thread = setup();
  const onOpenThread = vi.fn();
  await using screen = await render(
    <ChildThreadApprovals threadRef={parent} parentTitle="Build" onOpenThread={onOpenThread} />,
  );
  const allow = screen.getByRole("button", { name: "Allow once", exact: true });
  await screen.getByRole("button", { name: "Open child" }).click();
  expect(onOpenThread).toHaveBeenCalledWith(thread.threadId, thread.environmentId);
  state.canOperate = false;
  await allow.click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  expect(state.respond).not.toHaveBeenCalled();
  state.canOperate = true;
  await allow.click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Child environment offline");
  await allow.click();
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  await expect.element(allow).toBeDisabled();
  expect(state.respond).toHaveBeenLastCalledWith({
    environmentId: thread.environmentId,
    input: { threadId: thread.threadId, requestId: "approval", decision: "accept" },
  });
});

it("hands off a question to its linked environment without deciding on the parent's behalf", async () => {
  const thread = setup();
  state.approvalsAtom = Atom.make([]);
  state.inputs = [
    {
      id: thread.threadId,
      environmentId: thread.environmentId,
      title: "Review",
      hasPendingUserInput: true,
    },
  ];
  const onOpenThread = vi.fn();
  await using screen = await render(
    <ChildThreadApprovals threadRef={parent} parentTitle="Build" onOpenThread={onOpenThread} />,
  );
  await screen.getByRole("button", { name: "Collapse request" }).click();
  await screen.getByRole("button", { name: /Expand request/ }).click();
  await screen.getByRole("button", { name: "Answer in child" }).click();
  expect(onOpenThread).toHaveBeenCalledWith(thread.threadId, thread.environmentId);
  expect(state.respond).not.toHaveBeenCalled();
});
