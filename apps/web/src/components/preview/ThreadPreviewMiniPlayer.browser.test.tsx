import "~/index.css";

import { RegistryContext } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  createPreviewStreamClient,
  PreviewStreamControl,
  PreviewStreamInput,
} from "@t3tools/client-runtime/preview/server-browser-stream";
import { type DeviceServiceState, type EnvironmentId, RunId, ThreadId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import {
  browserMiniPlayerSource,
  type PreviewMiniPlayerSource,
  selectThreadPreviewMiniPlayer,
  usePreviewMiniPlayerStore,
} from "../../previewMiniPlayerStore";
import { applyPreviewServerSnapshot, clearThreadPreviewState } from "../../previewStateStore";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../../rightPanelStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { deviceEnvironment } from "../../state/device";
import { ChatCanvas } from "../chat/ChatCanvas";
import { createChatCanvasStore } from "../chat/canvasStore";
import {
  PreviewVersionsProvider,
  VersionConversation,
  VersionHistoryButton,
} from "./PreviewVersions";
import { ThreadPreviewMiniPlayer } from "./ThreadPreviewMiniPlayer";
import { userControlsPreview } from "./previewControl";
import { useThreadPreviewCanvasSource } from "./threadPreviewMiniPlayerState";
import { usePreviewVersions } from "./usePreviewVersions";

const stream = vi.hoisted(() => vi.fn<typeof createPreviewStreamClient>());
vi.mock(import("@t3tools/client-runtime/preview/server-browser-stream"), async (original) => ({
  ...(await original()),
  createPreviewStreamClient: stream,
  createPreviewFramePainter: (canvas, onPainted) => ({
    paint: () => {
      // Stopping a stream empties the canvas, and only a painted frame gives it a size again.
      canvas.width = 1280;
      canvas.height = 820;
      onPainted?.();
    },
    stop: () => undefined,
  }),
}));
vi.mock(import("~/state/previewStream"), async (original) => {
  const access = {
    httpBase: "http://preview.test",
    wsBase: "ws://preview.test",
    query: {},
    credentials: false,
  };
  return { ...(await original()), usePreviewStreamAccess: () => access };
});
vi.mock(import("./usePreviewVersions"), () => ({
  usePreviewVersions: vi.fn(),
  usePreviewVersionImage: () => ({ src: null, loading: true, error: null, retry: vi.fn() }),
}));

vi.mock(import("../device/DeviceStreamView"), () => ({
  DeviceStreamView: (({ viewId }: { viewId: string }) => (
    <div data-testid="stream" data-view-id={viewId} />
  )) as never,
}));

const threadRef = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-1"));
const phone: PreviewMiniPlayerSource = {
  kind: "device",
  hostId: "local",
  deviceId: "phone",
  platform: "ios",
  name: "Phone",
};

function Harness() {
  const [store] = useState(createChatCanvasStore);
  const miniPlayer = usePreviewMiniPlayerStore((state) =>
    selectThreadPreviewMiniPlayer(state.byThreadKey, threadRef),
  );
  const preview = useThreadPreviewCanvasSource(threadRef, miniPlayer);
  return (
    <ChatCanvas
      store={store}
      rightPanelOpen={false}
      threadRef={threadRef}
      preview={preview}
      composerOverlayElement={null}
    >
      {miniPlayer ? (
        <ThreadPreviewMiniPlayer threadRef={threadRef} miniPlayer={miniPlayer} />
      ) : null}
    </ChatCanvas>
  );
}

it("takes control in version history and expands the live tab with the keyboard", async () => {
  const send = vi.fn((_input: PreviewStreamInput) => true);
  let control: PreviewStreamControl = {
    canOperate: true,
    controller: "agent",
    generation: 1,
    dialog: null,
  };
  // Like the server, send the page's state to every connection: a player that grows reconnects.
  const sendState = () => {
    const events = stream.mock.calls.at(-1)![1];
    events.onViewport({ width: 1280, height: 820 });
    events.onFrame(new ArrayBuffer(1));
    events.onControl?.(control);
  };
  const giveControl = (controller: PreviewStreamControl["controller"]) =>
    act(() => {
      control = { ...control, controller, generation: control.generation + 1 };
      stream.mock.calls.at(-1)![1].onControl?.(control);
    });
  stream.mockReset().mockImplementation(() => {
    queueMicrotask(sendState);
    return { send, setPaused: vi.fn(), setFrameCap: vi.fn(), stop: vi.fn() };
  });
  const tabId = "page";
  const createdAt = "2026-12-17T12:04:15.618Z";
  vi.mocked(usePreviewVersions)
    .mockReset()
    .mockReturnValue({
      versions: [
        {
          id: "first",
          threadId: threadRef.threadId,
          tabId,
          runtime: "server",
          siteKey: "site",
          root: "",
          route: "/",
          port: 5173,
          runId: RunId.make("run"),
          profileId: null,
          version: 1,
          scrollX: 0,
          scrollY: 0,
          width: 1280,
          height: 820,
          branch: "main",
          checkpoint: null,
          createdAt,
        },
      ],
      loading: false,
      error: null,
      refresh: vi.fn(),
    });
  using cleanup = new DisposableStack();
  cleanup.defer(() => {
    usePreviewMiniPlayerStore.getState().removeThread(threadRef);
    useRightPanelStore.getState().removeThread(threadRef);
    clearThreadPreviewState(threadRef);
  });
  applyPreviewServerSnapshot(threadRef, {
    threadId: threadRef.threadId,
    tabId,
    runtime: "server",
    navStatus: { _tag: "Success", url: "http://localhost:5173/", title: "Site" },
    canGoForward: false,
    canGoBack: false,
    updatedAt: createdAt,
  });
  usePreviewMiniPlayerStore
    .getState()
    .open(threadRef, browserMiniPlayerSource(tabId), { expanded: true });
  const container = document.createElement("div");
  container.style.cssText = "display:flex;position:fixed;inset:0";
  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <PreviewVersionsProvider
        threadRef={threadRef}
        panelSheet={false}
        canOperate
        projectName="Test"
        threadTitle="Site"
        agentLabel={null}
        onFeedback={null}
        onSubmitFeedback={null}
      >
        <VersionConversation
          data-chat-column
          className="flex flex-1 flex-col"
          projection={null}
          machine={null}
        >
          <VersionHistoryButton />
          <Harness />
        </VersionConversation>
      </PreviewVersionsProvider>
    </RegistryContext.Provider>,
    { container },
  );
  await vi.waitFor(() => expect(stream).toHaveBeenCalled());
  await act(sendState);
  const canvas = container.querySelector("canvas")!;
  for (const name of ["Open preview in right panel", "Close floating preview"]) {
    const action = screen.getByRole("button", { name });
    await expect.element(action).toBeVisible();
    const button = action.element();
    const rect = button.getBoundingClientRect();
    expect(
      button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)),
    ).toBe(true);
  }
  expect(userControlsPreview(threadRef, tabId)).toBe(false);
  await giveControl("another-viewer");
  expect(userControlsPreview(threadRef, tabId)).toBe(true);
  await giveControl("agent");
  expect(userControlsPreview(threadRef, tabId)).toBe(false);
  await screen.getByRole("button", { name: "Versions (1)" }).click();
  const history = screen.getByRole("heading", { name: "Version history" });
  await expect.element(history).toBeVisible();
  expect(container.querySelector("canvas")).toBe(canvas);
  expect(canvas.closest("[inert]")).toBeNull();
  await screen.getByRole("button", { name: "Take control" }).click();
  expect(send).toHaveBeenCalledWith({ type: "takeControl" });
  await userEvent.click(canvas);
  expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "mouse", action: "down" }));
  await giveControl("you");
  expect(userControlsPreview(threadRef, tabId)).toBe(true);
  await userEvent.click(canvas);
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: "mouse", action: "down" }));
  await expect.element(history).toBeVisible();
  const expand = screen.getByRole("button", { name: "Expand preview" });
  const button = expand.element();
  const rect = button.getBoundingClientRect();
  expect(
    button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)),
  ).toBe(true);
  if (button instanceof HTMLButtonElement) button.focus();
  await expect.element(expand).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(history).not.toBeInTheDocument();
  expect(userControlsPreview(threadRef, tabId)).toBe(false);
  expect(
    selectThreadPreviewMiniPlayer(usePreviewMiniPlayerStore.getState().byThreadKey, threadRef),
  ).toBeNull();
  expect(
    selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, threadRef),
  ).toMatchObject({
    kind: "preview",
    resourceId: tabId,
  });
});

async function renderPhone() {
  await using stack = new AsyncDisposableStack();
  stack.use(
    vi
      .spyOn(deviceEnvironment, "state")
      .mockReturnValue(
        Atom.make<AsyncResult.AsyncResult<DeviceServiceState>>(AsyncResult.initial()),
      ),
  );
  stack.defer(() => usePreviewMiniPlayerStore.getState().removeThread(threadRef));
  usePreviewMiniPlayerStore.getState().open(threadRef, phone);
  const container = document.createElement("div");
  container.style.cssText = "display:flex;position:fixed;inset:0;width:600px;height:800px";
  const screen = stack.use(
    await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <Harness />
      </RegistryContext.Provider>,
      { container },
    ),
  );
  const owned = stack.move();
  return { screen, [Symbol.asyncDispose]: () => owned.disposeAsync() };
}

it("minimizes instead of covering the chat, and keeps its stream and focus when toggled", async () => {
  await using player = await renderPhone();
  const { screen } = player;
  const stream = screen.getByTestId("stream").element();
  const toggle = screen.getByRole("button", { name: "Show preview" }).element();
  if (toggle instanceof HTMLElement) toggle.focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByRole("button", { name: "Minimize preview" })).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByRole("button", { name: "Show preview" })).toHaveFocus();
  expect(screen.getByTestId("stream").element()).toBe(stream);
});
