import { EnvironmentId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  startedTurn: null as ReturnType<typeof deferred<unknown>> | null,
  settled: false,
}));

vi.mock(import("../../state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  readThreadShell: (() =>
    state.settled
      ? {
          settledOverride: "settled",
          archivedAt: null,
          runtime: null,
          lineage: { parentThreadId: null, relationshipToParent: null },
        }
      : null) as never,
}));

vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() => async (value: { readonly input: unknown }) => {
    state.startedTurn?.resolve(value.input);
    return AsyncResult.success(undefined);
  }) as never,
}));

import { render } from "../../../test/render";
import type { ComposerHandleRef } from "../../composerHandleContext";
import { useComposerResume } from "./useComposerResume";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function setup() {
  const startedTurn = deferred<unknown>();
  state.startedTurn = startedTurn;
  state.settled = false;
  return { startedTurn };
}

const threadA = ThreadId.make("thread:a");
const threadAModel = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" };
const threadBModel = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-opus" };

function composerShowing(
  selectedModelSelection: typeof threadAModel,
  roleBlockReason: string | null = null,
) {
  return { getSendContext: () => ({ selectedModelSelection, roleBlockReason }) } as never;
}

function ResumeButton(props: {
  readonly composerRef: ComposerHandleRef;
  readonly persistSettings: () => Promise<AtomCommandResult<void, unknown>>;
  readonly setThreadError?: (threadId: ThreadId | null, error: string | null) => void;
}) {
  const { onResume } = useComposerResume({
    environmentId: EnvironmentId.make("environment:test"),
    routeThreadKey: "environment:test:thread:a",
    currentRouteThreadKeyRef: { current: "environment:test:thread:a" },
    activeThread: { id: threadA } as never,
    resumableRunId: RunId.make("run:interrupted"),
    hasHeldQueuedRuns: false,
    canResume: true,
    isSendBusy: false,
    isRevertingCheckpoint: false,
    threadDetailLoading: false,
    activeEnvironmentUnavailable: false,
    runtimeMode: "full-access",
    localCheckoutBranchMismatch: null,
    composerRef: props.composerRef,
    persistThreadSettingsForNextTurn: props.persistSettings,
    scrollToEnd: () => undefined,
    setThreadError: props.setThreadError ?? (() => undefined),
  });
  return (
    <button type="button" onClick={() => void onResume()}>
      Resume
    </button>
  );
}

it("continues on the resumed thread's model after the composer moves to another thread", async () => {
  const { startedTurn } = setup();
  const settingsPersisted = deferred<AtomCommandResult<void, unknown>>();
  // ChatView keeps one composer across thread routes, so its ref follows navigation.
  const composerRef: ComposerHandleRef = { current: composerShowing(threadAModel) };
  await using screen = await render(
    <ResumeButton composerRef={composerRef} persistSettings={() => settingsPersisted.promise} />,
  );

  await screen.getByRole("button", { name: "Resume" }).click();
  composerRef.current = composerShowing(threadBModel);
  settingsPersisted.resolve(AsyncResult.success(undefined));

  expect(await startedTurn.promise).toMatchObject({
    threadId: threadA,
    manualContinuationOfRunId: "run:interrupted",
    modelSelection: threadAModel,
  });
});

it("resumes a read-only role's chat only once its agent can hold the role", async () => {
  const { startedTurn } = setup();
  const reason = "Antigravity can't keep the project read-only, which this role needs.";
  const composerRef: ComposerHandleRef = { current: composerShowing(threadAModel, reason) };
  const persistSettings = vi.fn(async () => AsyncResult.success(undefined));
  const setThreadError = vi.fn();
  await using screen = await render(
    <ResumeButton
      composerRef={composerRef}
      persistSettings={persistSettings}
      setThreadError={setThreadError}
    />,
  );

  await screen.getByRole("button", { name: "Resume" }).click();
  expect(setThreadError).toHaveBeenLastCalledWith(threadA, reason);
  expect(persistSettings).not.toHaveBeenCalled();

  composerRef.current = composerShowing(threadBModel);
  await screen.getByRole("button", { name: "Resume" }).click();
  expect(await startedTurn.promise).toMatchObject({ modelSelection: threadBModel });
});

it("starts nothing when the chat is settled while its settings save", async () => {
  const { startedTurn } = setup();
  const started = vi.spyOn(startedTurn, "resolve");
  const settingsPersisted = deferred<AtomCommandResult<void, unknown>>();
  const setThreadError = vi.fn();
  await using screen = await render(
    <ResumeButton
      composerRef={{ current: composerShowing(threadAModel) }}
      persistSettings={() => settingsPersisted.promise}
      setThreadError={setThreadError}
    />,
  );

  await screen.getByRole("button", { name: "Resume" }).click();
  state.settled = true;
  settingsPersisted.resolve(AsyncResult.success(undefined));

  await vi.waitFor(() =>
    expect(setThreadError).toHaveBeenLastCalledWith(threadA, "Unsettle this conversation first."),
  );
  expect(started).not.toHaveBeenCalled();
});
