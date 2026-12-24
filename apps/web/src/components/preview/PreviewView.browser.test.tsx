import type {
  createPreviewStreamClient,
  PreviewStreamInput,
} from "@t3tools/client-runtime/preview/server-browser-stream";
import {
  AuthPreviewOperateScope,
  BUILT_IN_BROWSER_PROFILES,
  DEFAULT_BROWSER_PROFILE_ID,
  DEFAULT_PREVIEW_APPEARANCE,
  DEFAULT_PREVIEW_ZOOM_FACTOR,
  EnvironmentId,
  FILL_PREVIEW_VIEWPORT,
  ThreadId,
} from "@t3tools/contracts";
import * as Base64Url from "effect/encoding/Base64Url";
import { type ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";

import type { PreviewableServer } from "./useDiscoveredLocalServers";

const mocks = vi.hoisted(() => ({
  stream: vi.fn<typeof createPreviewStreamClient>(),
  send: vi.fn((_input: PreviewStreamInput) => true),
  access: {
    httpBase: "http://preview.test",
    wsBase: "ws://preview.test",
    query: {},
    credentials: false,
  },
  navigate: vi.fn(async (_tabId: string, _url: string): Promise<void> => undefined),
  refresh: vi.fn(async (_tabId: string): Promise<void> => undefined),
  rememberPreviewUrl: vi.fn(),
  readPreparedConnection: vi.fn(() => ({ httpBaseUrl: "http://172.25.85.75:3773" })),
  readEnvironmentScope: vi.fn((_environmentId?: unknown, _scope?: unknown) => true),
  setAnnotationSendEnabled: vi.fn(async (_tabId: string, _enabled: boolean): Promise<void> => {}),
  cancelPickElement: vi.fn(async (_tabId: string) => undefined),
  openPictureInPicture: vi.fn(async (_tabId: string): Promise<void> => undefined),
  closePictureInPicture: vi.fn(async (_tabId: string): Promise<void> => undefined),
  pickElement: vi.fn(),
  addPreviewAnnotation: vi.fn(),
  addImage: vi.fn(),
  pictureInPicture: false,
  showEmptyState: false,
  idleServerTab: false,
  idleDesktopTab: false,
  idleDesktopOverlay: false,
  loading: false,
  nativeServerTab: false,
  streamedServerTab: false,
  failedServerTab: false,
  serverEpoch: null as string | null,
  servers: [] as PreviewableServer[],
  recordingTabIds: new Set<string>(),
  recordingRuntimeTabId: null as string | null,
  recordVisitForThread: vi.fn(),
  captureScreenshot: vi.fn(),
  stopBrowserRecording: vi.fn(),
  readArtifact: vi.fn(async (_path: string) => new Uint8Array([1, 2, 3])),
}));

const STUB_BROWSER_DEFAULTS = {
  viewport: FILL_PREVIEW_VIEWPORT,
  zoomFactor: DEFAULT_PREVIEW_ZOOM_FACTOR,
  appearance: DEFAULT_PREVIEW_APPEARANCE,
  autoShowFloatingPreview: true,
  profiles: BUILT_IN_BROWSER_PROFILES,
  profileId: DEFAULT_BROWSER_PROFILE_ID,
};

const LOCAL_SCENE = `http://127.0.0.1:3773/api/assets/${Base64Url.encode(
  JSON.stringify({
    kind: "workspace-file",
    workspaceRoot: "/repo",
    baseRelativePath: "scene",
    expiresAt: 4_102_444_800_000,
  }),
)}.test/voxel.html`;

// The desktop bridge only exists inside Electron; the view reads it once at import.
vi.mock(import("./previewBridge"), async (original) => ({
  ...(await original()),
  previewBridge: {
    navigate: mocks.navigate,
    pickElement: mocks.pickElement,
    captureScreenshot: mocks.captureScreenshot,
    readArtifact: mocks.readArtifact,
    revealArtifact: vi.fn(async () => undefined),
    annotationVoice: { onEvent: () => () => {}, update: async () => {} },
    setAnnotationSendEnabled: mocks.setAnnotationSendEnabled,
    cancelPickElement: mocks.cancelPickElement,
    refresh: mocks.refresh,
    goBack: vi.fn(async () => undefined),
    goForward: vi.fn(async () => undefined),
    hardReload: vi.fn(async () => undefined),
    openDevTools: vi.fn(async () => undefined),
    setColorScheme: vi.fn(async () => undefined),
    zoomIn: vi.fn(async () => undefined),
    zoomOut: vi.fn(async () => undefined),
    resetZoom: vi.fn(async () => undefined),
    clearCookies: vi.fn(async () => undefined),
    clearCache: vi.fn(async () => undefined),
    pictureInPicture: {
      open: mocks.openPictureInPicture,
      close: mocks.closePictureInPicture,
    },
    findInPage: vi.fn(async () => undefined),
    stopFindInPage: vi.fn(async () => undefined),
    onFindResult: vi.fn(() => () => undefined),
  } as never,
}));
vi.mock(import("~/browserHistoryStore"), async (original) => ({
  ...(await original()),
  recordVisitForThread: mocks.recordVisitForThread,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  readPreparedConnection: mocks.readPreparedConnection as never,
  readEnvironmentScope: mocks.readEnvironmentScope,
  useEnvironmentScope: mocks.readEnvironmentScope,
}));
vi.mock(import("~/browser/browserDefaults"), async (original) => ({
  ...(await original()),
  useBrowserDefaults: () => STUB_BROWSER_DEFAULTS,
  getBrowserDefaults: () => STUB_BROWSER_DEFAULTS,
}));
vi.mock(import("~/previewStateStore"), async (original) => ({
  ...(await original()),
  rememberPreviewUrl: mocks.rememberPreviewUrl,
  useThreadPreviewState: (() => ({
    activeTabId: "tab-1",
    serverEpoch: mocks.serverEpoch,
    desktopByTabId: {
      "tab-1": {
        hasWebContents: true,
        navStatus: mocks.idleDesktopOverlay
          ? { _tag: "Idle" }
          : { _tag: "Success", url: "http://example.com/", title: "Example" },
        canGoBack: false,
        canGoForward: false,
        loading: mocks.loading,
        zoomFactor: 1,
        pictureInPicture: mocks.pictureInPicture,
        colorScheme: "system",
        audioMuted: false,
        audible: false,
        controller: "none",
      },
    },
    recentlySeenUrls: [],
    sessions: mocks.showEmptyState
      ? {}
      : mocks.idleServerTab || mocks.idleDesktopTab
        ? {
            "tab-1": {
              threadId: "thread-1",
              tabId: "tab-1",
              runtime: mocks.idleDesktopTab ? "desktop" : "server",
              navStatus: { _tag: "Idle" },
              canGoBack: false,
              canGoForward: false,
              updatedAt: "2026-07-13T00:00:00.000Z",
            },
          }
        : {
            "tab-1": {
              threadId: "thread-1",
              tabId: "tab-1",
              runtime: mocks.nativeServerTab || mocks.streamedServerTab ? "server" : "desktop",
              navStatus: mocks.failedServerTab
                ? {
                    _tag: "LoadFailed",
                    url: LOCAL_SCENE,
                    title: "",
                    code: -102,
                    description: "Connection refused",
                  }
                : {
                    _tag: "Success",
                    url: mocks.streamedServerTab ? LOCAL_SCENE : "http://example.com/",
                    title: "Example",
                  },
              canGoBack: false,
              canGoForward: false,
              updatedAt: "2026-07-13T00:00:00.000Z",
            },
          },
  })) as never,
}));
vi.mock(import("~/connection/catalog"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const actual = await original();
  const catalogValueAtom = Atom.make({
    isReady: true,
    entries: new Map([[EnvironmentId.make("environment-1"), { target: { label: "WSL" } }]]),
  });
  return {
    ...actual,
    environmentCatalog: {
      ...actual.environmentCatalog,
      catalogValueAtom: catalogValueAtom as never,
    },
  };
});
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentHttpBaseUrl: () => "http://172.25.85.75:3773",
  usePrimaryEnvironmentId: () => null,
}));
vi.mock(import("~/browser/browserRecording"), async (original) => ({
  ...(await original()),
  findActiveBrowserRecordingRuntimeTabId: () => mocks.recordingRuntimeTabId,
  useActiveBrowserRecordingTabIds: () => mocks.recordingTabIds,
  stopBrowserRecording: mocks.stopBrowserRecording,
}));
vi.mock(import("./useDiscoveredLocalServers"), async (original) => ({
  ...(await original()),
  useDiscoveredLocalServers: () => mocks.servers,
}));
vi.mock(import("./usePreviewSession"), async (original) => ({
  ...(await original()),
  usePreviewSession: () => {},
}));

// Capture toasts belong to the capture's thread and only render while it is open.
vi.mock(import("~/hooks/useThreadRouteTarget"), async (original) => ({
  ...(await original()),
  useThreadRouteTarget: () => ({
    kind: "server" as const,
    threadRef: { environmentId: "environment-1", threadId: "thread-1" } as never,
  }),
}));

vi.mock(import("~/browser/previewRuntime"), async (original) => ({
  ...(await original()),
  useRendersServerTabNatively: () => mocks.nativeServerTab,
}));

vi.mock(import("~/browser/browserViewportActions"), { spy: true });
vi.mock(import("~/state/previewStream"), async (original) => ({
  ...(await original()),
  usePreviewStreamAccess: () => mocks.access,
}));
vi.mock(import("@t3tools/client-runtime/preview/server-browser-stream"), async (original) => ({
  ...(await original()),
  createPreviewStreamClient: mocks.stream,
}));

import { useComposerDraftStore } from "~/composerDraftStore";
import { useBrowserPointerStore } from "~/browser/browserPointerStore";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import { usePreviewMiniPlayerStore } from "~/previewMiniPlayerStore";
import {
  clearQuestionAttachmentDraft,
  questionAttachmentDraftId,
  useTrackOpenQuestionAttachmentDraft,
} from "~/questionAttachments";
import { PreviewView } from "./PreviewView";
import { ToastProvider } from "~/components/ui/toast";
import { ComposerHandleContext } from "~/composerHandleContext";
import type { ChatComposerHandle } from "../chat/ChatComposer";

const TEST_THREAD_REF = {
  environmentId: EnvironmentId.make("environment-1"),
  threadId: ThreadId.make("thread-1"),
} as const;
const TEST_RUNTIME_TAB_ID = previewRuntimeTabId(TEST_THREAD_REF, null, "tab-1");

function view(onSendAnnotation?: ComponentProps<typeof PreviewView>["onSendAnnotation"]) {
  return (
    <PreviewView
      threadRef={TEST_THREAD_REF}
      tabId="tab-1"
      visible
      {...(onSendAnnotation ? { onSendAnnotation } : {})}
    />
  );
}

// The mocked modules and stores are shared by the whole file, so every test starts by
// resetting them.
function setup() {
  vi.clearAllMocks();
  mocks.stream.mockImplementation(() => ({
    send: mocks.send,
    setPaused: vi.fn(),
    setFrameCap: vi.fn(),
    stop: vi.fn(),
  }));
  mocks.readEnvironmentScope.mockReset().mockReturnValue(true);
  mocks.setAnnotationSendEnabled.mockReset().mockResolvedValue(undefined);
  mocks.pickElement.mockReset();
  mocks.pictureInPicture = false;
  mocks.showEmptyState = false;
  mocks.idleServerTab = false;
  mocks.idleDesktopTab = false;
  mocks.idleDesktopOverlay = false;
  mocks.loading = false;
  mocks.nativeServerTab = false;
  mocks.streamedServerTab = false;
  mocks.failedServerTab = false;
  mocks.serverEpoch = null;
  mocks.servers = [];
  mocks.recordingTabIds = new Set();
  mocks.recordingRuntimeTabId = null;
  useComposerDraftStore.setState({
    addPreviewAnnotation: mocks.addPreviewAnnotation,
    addImage: mocks.addImage,
  });
  usePreviewMiniPlayerStore.setState({ byThreadKey: {} });
  useBrowserPointerStore.setState({ byTabId: {} });
}

function desktopGuest() {
  const viewport = document.createElement("div");
  viewport.dataset.previewViewport = TEST_RUNTIME_TAB_ID;
  const canvas = document.createElement("canvas");
  canvas.width = 500;
  canvas.height = 300;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "white";
  context.fillRect(0, 0, 500, 300);
  const capture = vi.fn(async () => ({
    isEmpty: () => false,
    toDataURL: () => canvas.toDataURL(),
  }));
  viewport.append(Object.assign(document.createElement("webview"), { capturePage: capture }));
  document.body.append(viewport);
  return { canvas, capture, [Symbol.dispose]: () => viewport.remove() };
}

function studio(onSend?: ComponentProps<typeof PreviewView>["onSendAnnotation"]) {
  return <div className="flex h-[520px] w-full">{view(onSend)}</div>;
}

const QUESTION_DRAFT = questionAttachmentDraftId(
  TEST_THREAD_REF.environmentId,
  TEST_THREAD_REF.threadId,
  "request",
  "feedback",
);

function StudioWithQuestion({ open }: { open: boolean }) {
  useTrackOpenQuestionAttachmentDraft(
    TEST_THREAD_REF,
    open
      ? { draftId: QUESTION_DRAFT, requestKeys: [QUESTION_DRAFT], maxFileAttachmentBytes: 1024 }
      : null,
  );
  return studio();
}

function button(name: string) {
  return page.getByRole("button", { name, exact: true });
}

describe("PreviewView", () => {
  it("pins a frozen frame, resumes it and attaches the numbered image without sending", async () => {
    setup();
    mocks.addImage.mockReturnValueOnce(true);
    const send = vi.fn();
    using guest = desktopGuest();
    await using screen = await render(studio(send));
    await userEvent.click(button("Pin feedback"));
    const plane = button("Choose a spot on the frame");
    await expect.element(plane).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    const text = page.getByRole("textbox", { name: "Feedback" });
    await expect.element(text).toHaveFocus();
    await text.fill("Keep this control visible");
    const marker = button("Pin 1");
    const pin = marker.element();
    const bounds = plane.element().getBoundingClientRect();
    const pointer = (type: string, dx: number, dy: number) =>
      new PointerEvent(type, {
        bubbles: true,
        pointerId: 7,
        isPrimary: true,
        clientX: bounds.left + bounds.width * (0.5 + dx),
        clientY: bounds.top + bounds.height * (0.5 + dy),
      });
    // Synthetic events have no native pointer to capture.
    using _capture = vi.spyOn(pin, "setPointerCapture").mockImplementation(() => {});
    await act(() => pin.dispatchEvent(pointer("pointerdown", 0, 0)));
    await act(() => pin.dispatchEvent(pointer("pointermove", 0.25, -0.25)));
    await expect.element(marker).toHaveStyle({ left: "75%", top: "25%" });
    await act(() => pin.dispatchEvent(pointer("pointermove", 0, 0)));
    await act(() => pin.dispatchEvent(pointer("lostpointercapture", 0, 0)));
    await expect.element(text).toHaveValue("Keep this control visible");
    marker.element().focus();
    await userEvent.keyboard("{ArrowLeft}");
    await userEvent.keyboard("{Escape}");
    await expect.element(button("Resume notes")).toBeVisible();
    guest.canvas.width = 200;
    await userEvent.click(button("Resume notes"));
    await expect.element(text).toHaveValue("Keep this control visible");
    mocks.readEnvironmentScope.mockReturnValue(false);
    await screen.rerender(studio(send));
    await expect.element(button("Add frame to chat")).toBeDisabled();
    mocks.readEnvironmentScope.mockReturnValue(true);
    await screen.rerender(studio(send));
    await userEvent.click(button("Add frame to chat"));
    await expect.element(button("Compare")).toBeVisible();
    expect(guest.capture).toHaveBeenCalledTimes(1);
    const [ref, note] = mocks.addPreviewAnnotation.mock.calls[0]!;
    expect(ref).toEqual(TEST_THREAD_REF);
    expect(note).toMatchObject({
      comment: "#1 (49%, 50%) Keep this control visible",
      sourceVersionId: null,
      pageUrl: "http://example.com/",
      regions: [{ id: expect.any(String), rect: { x: 245, y: 150, width: 1, height: 1 } }],
      screenshot: { width: 500, height: 300 },
    });
    const attached = mocks.addImage.mock.calls[0]![1];
    expect(attached.id).toBe(note.id);
    expect(attached.previewUrl).toBe(note.screenshot.dataUrl);
    const png = await createImageBitmap(attached.file);
    const output = document.createElement("canvas");
    output.width = png.width;
    output.height = png.height;
    const ctx = output.getContext("2d")!;
    ctx.drawImage(png, 0, 0);
    png.close();
    expect(ctx.getImageData(245, 150, 1, 1).data[0]).toBeLessThan(255);
    expect(send).not.toHaveBeenCalled();
  });

  it("routes pinned feedback to the open question with the keyboard as its availability changes", async () => {
    setup();
    using guest = desktopGuest();
    using _cleanup = { [Symbol.dispose]: () => clearQuestionAttachmentDraft(QUESTION_DRAFT) };
    await using screen = await render(<StudioWithQuestion open={false} />);
    await userEvent.click(button("Pin feedback"));
    await expect.element(button("Choose a spot on the frame")).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    const text = page.getByRole("textbox", { name: "Feedback" });
    await text.fill("Move this button");
    await expect.element(button("Add frame to chat")).toBeEnabled();
    await screen.rerender(<StudioWithQuestion open />);
    await expect.element(button("Add to references")).toBeEnabled();
    await expect.element(text).toHaveFocus();
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await expect.element(button("Pin feedback")).toBeEnabled();
    const draft = useComposerDraftStore.getState().getComposerDraft(QUESTION_DRAFT);
    expect(draft?.images).toHaveLength(1);
    expect(await draft?.files[0]?.file?.text()).toBe("#1 (50%, 50%) Move this button");
    expect(guest.capture).toHaveBeenCalledTimes(1);
    expect(mocks.addImage).not.toHaveBeenCalled();
    expect(mocks.addPreviewAnnotation).not.toHaveBeenCalled();
  });

  it("wipes between independent captures, keeps the new baseline and separates mismatched sizes", async () => {
    setup();
    // Opening the same tab in the panel hides the floating player but keeps its preference.
    usePreviewMiniPlayerStore.getState().open(TEST_THREAD_REF, { kind: "browser", tabId: "tab-1" });
    using guest = desktopGuest();
    await using screen = await render(studio());
    await expect.element(button("Save before")).toBeEnabled();
    mocks.readEnvironmentScope.mockImplementation(
      (_environment, scope) => scope !== AuthPreviewOperateScope,
    );
    await userEvent.click(button("Save before"));
    expect(guest.capture).not.toHaveBeenCalled();
    await screen.rerender(studio());
    await expect.element(button("Save before")).toBeDisabled();
    mocks.readEnvironmentScope.mockReturnValue(true);
    await screen.rerender(studio());
    await userEvent.click(button("Save before"));
    await expect.element(button("Compare")).toBeVisible();
    guest.canvas.getContext("2d")!.clearRect(0, 0, 100, 100);
    await userEvent.click(button("Compare"));
    const wipe = page.getByRole("slider", { name: "Compare frames" });
    await expect.element(wipe).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    const before = page.getByRole("img", { name: "Before" }).element() as HTMLImageElement;
    const after = page.getByRole("img", { name: "After" }).element() as HTMLImageElement;
    expect(before.style.clipPath).toContain("49%");
    expect(before.src).not.toBe(after.src);
    await userEvent.click(button("Keep after"));
    guest.canvas.height = 500;
    await userEvent.click(button("Compare"));
    await expect.element(button("Before")).toBeVisible();
    await expect.element(wipe).not.toBeInTheDocument();
    await userEvent.click(button("Before"));
    expect((page.getByRole("img", { name: "Before" }).element() as HTMLImageElement).src).toBe(
      after.src,
    );
    await userEvent.click(button("Back to live"));
    await userEvent.click(button("Discard baseline"));
    await expect.element(button("Save before")).toBeEnabled();
  });

  it.each(["server restart", "permission loss"])(
    "ignores a pending capture after %s",
    async (cause) => {
      setup();
      using guest = desktopGuest();
      const pending = Promise.withResolvers<Awaited<ReturnType<typeof guest.capture>>>();
      guest.capture.mockReturnValueOnce(pending.promise);
      await using screen = await render(studio());
      await userEvent.click(button("Save before"));
      await expect.element(button("Save before")).toBeDisabled();
      if (cause === "server restart") {
        mocks.serverEpoch = "replacement";
        await screen.rerender(studio());
      } else {
        mocks.readEnvironmentScope.mockReturnValue(false);
      }
      await act(async () => {
        pending.resolve({ isEmpty: () => false, toDataURL: () => guest.canvas.toDataURL() });
        await pending.promise;
      });
      if (cause === "permission loss") {
        await expect.element(button("Pin feedback")).not.toBeInTheDocument();
      }
      await expect.element(button("Compare")).not.toBeInTheDocument();
      mocks.readEnvironmentScope.mockReturnValue(true);
      await screen.rerender(studio());
      await expect.element(button("Save before")).toBeEnabled();
    },
  );

  const savedCapture = (kind: "screenshot" | "recording", sizeBytes = 3) => {
    const artifact =
      kind === "screenshot"
        ? { id: "shot", path: "/artifacts/shot.png", mimeType: "image/png", sizeBytes }
        : { id: "clip", path: "/artifacts/clip.webm", mimeType: "video/webm", sizeBytes };
    if (kind === "recording") {
      mocks.recordingRuntimeTabId = TEST_RUNTIME_TAB_ID;
      mocks.stopBrowserRecording.mockResolvedValue(artifact);
    } else {
      mocks.captureScreenshot.mockResolvedValue(artifact);
    }
    return artifact;
  };

  const renderWithComposer = (handle: Partial<ChatComposerHandle>) =>
    render(
      <ComposerHandleContext value={{ current: handle as ChatComposerHandle }}>
        <ToastProvider timeout={0}>{view()}</ToastProvider>
      </ComposerHandleContext>,
    );

  it.each([
    { kind: "screenshot", capture: "Capture screenshot", saved: "Screenshot saved" },
  ] as const)("stages a saved $kind in its chat from Attach to chat", async (capture) => {
    setup();
    const artifact = savedCapture(capture.kind);
    const attachFilesToThread = vi.fn(async (_threadRef: unknown, _files: File[]) => true);
    const attachmentLimitFor = vi.fn(() => ({ maxBytes: 1024, indirectRoute: null }));
    await using _screen = await renderWithComposer({ attachFilesToThread, attachmentLimitFor });
    await userEvent.click(page.getByRole("button", { name: capture.capture }));
    await expect.element(page.getByText(capture.saved)).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Copy path" })).toBeVisible();
    const copyImage = page.getByRole("button", { name: "Copy image" });
    if (capture.kind === "screenshot") await expect.element(copyImage).toBeVisible();
    else await expect.element(copyImage).not.toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "Attach to chat" }));

    await vi.waitFor(() => expect(attachFilesToThread).toHaveBeenCalledOnce());
    expect(attachmentLimitFor).toHaveBeenCalledWith(TEST_THREAD_REF, {
      name: artifact.path.slice(11),
      type: artifact.mimeType,
    });
    expect(mocks.readArtifact).toHaveBeenCalledWith(artifact.id, 1024);
    const [threadRef, [file]] = attachFilesToThread.mock.calls[0]!;
    expect(threadRef).toBe(TEST_THREAD_REF);
    expect(file).toMatchObject({ name: artifact.path.slice(11), type: artifact.mimeType, size: 3 });

    attachmentLimitFor.mockReturnValue(null as never);
    await userEvent.click(page.getByRole("button", { name: "Attach to chat" }));
    await expect
      .element(page.getByText("Open the chat this capture came from and try again."))
      .toBeVisible();
    expect(mocks.readArtifact).toHaveBeenCalledOnce();
  });
  it("lets the pointer reach a local server card above an idle server-rendered tab", async () => {
    setup();
    mocks.idleServerTab = true;
    mocks.servers = [
      {
        host: "localhost",
        port: 8081,
        url: "http://localhost:8081/",
        requestedUrl: "http://localhost:8081/",
        processName: "python3",
        pid: 4242,
        terminal: null,
        source: "scanner",
      },
    ];
    await using _screen = await render(<ToastProvider timeout={0}>{studio()}</ToastProvider>);
    await vi.waitFor(() => expect(mocks.stream).toHaveBeenCalled());
    const events = mocks.stream.mock.calls.at(-1)![1];
    await act(() =>
      events.onControl?.({ controller: "you", canOperate: true, generation: 1, dialog: null }),
    );
    await expect.element(page.getByText("Release control")).not.toBeVisible();
    await expect.element(page.getByText("You have control")).not.toBeVisible();
    const card = page.getByRole("button", { name: /localhost:8081/ });
    await expect.element(card).toBeVisible();

    const rect = card.element().getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    expect(card.element().contains(hit)).toBe(true);
    await userEvent.click(card);
    expect(mocks.send).toHaveBeenCalledWith({ type: "navigate", url: "http://localhost:8081/" });
  });

  it("keeps handoff reachable while a failed streamed page cannot receive input", async () => {
    setup();
    mocks.streamedServerTab = true;
    mocks.failedServerTab = true;
    await using screen = await render(studio());
    await vi.waitFor(() => expect(mocks.stream).toHaveBeenCalled());
    const events = mocks.stream.mock.calls.at(-1)![1];
    await act(() =>
      events.onControl?.({ controller: "you", canOperate: true, generation: 1, dialog: null }),
    );
    const pageInput = screen.container.querySelector<HTMLTextAreaElement>(
      "textarea[aria-label='Browser page']",
    )!;
    await expect.element(screen.container.querySelector("canvas")!).not.toBeVisible();
    pageInput.focus();
    expect(document.activeElement).not.toBe(pageInput);
    await userEvent.click(button("Release control"));
    expect(mocks.send).toHaveBeenCalledWith({ type: "releaseControl" });
    await act(() =>
      events.onControl?.({
        controller: "unclaimed",
        canOperate: true,
        generation: 2,
        dialog: null,
      }),
    );
    await userEvent.click(button("Take control"));
    expect(mocks.send).toHaveBeenCalledWith({ type: "takeControl" });
  });

  it("saves the painted frame under user control and respects stream access without changing control", async () => {
    setup();
    mocks.streamedServerTab = true;
    usePreviewMiniPlayerStore.getState().open(TEST_THREAD_REF, { kind: "browser", tabId: "tab-1" });
    await using screen = await render(studio());
    await vi.waitFor(() => expect(mocks.stream).toHaveBeenCalled());
    const events = mocks.stream.mock.calls.at(-1)![1];
    const frame = new OffscreenCanvas(320, 180);
    const context = frame.getContext("2d")!;
    context.fillStyle = "red";
    context.fillRect(0, 0, 320, 180);
    events.onFrame(await frame.convertToBlob({ type: "image/jpeg" }));
    await act(() =>
      events.onControl?.({
        controller: "unclaimed",
        canOperate: false,
        generation: 1,
        dialog: null,
      }),
    );
    await vi.waitFor(() => expect(screen.container.querySelector("canvas")?.width).toBe(320));
    await expect.element(button("Save before")).toBeDisabled();
    await act(() =>
      events.onControl?.({ controller: "you", canOperate: true, generation: 2, dialog: null }),
    );
    await expect.element(button("Release control")).toBeVisible();
    await userEvent.click(button("Save before"));
    await expect.element(button("Compare")).toBeVisible();
    const saved = button("Compare").element().querySelector("img")!;
    await saved.decode();
    expect([saved.naturalWidth, saved.naturalHeight]).toEqual([320, 180]);
    context.clearRect(0, 0, 320, 180);
    context.drawImage(saved, 0, 0);
    expect(context.getImageData(0, 0, 1, 1).data[0]).toBeGreaterThan(240);
    expect(
      mocks.send.mock.calls.map(([input]) => input.type).filter((type) => type !== "resize"),
    ).toEqual([]);
  });

  it("offers Float preview over chat on a server tab only once a page loads", async () => {
    setup();
    mocks.idleServerTab = true;
    await using screen = await render(view());
    await vi.waitFor(() => expect(screen.container.querySelector("form")).not.toBeNull());
    await expect
      .element(page.getByRole("button", { name: "Float preview over chat" }))
      .not.toBeInTheDocument();

    mocks.idleServerTab = false;
    mocks.streamedServerTab = true;
    await screen.rerender(view());
    await expect
      .element(page.getByRole("button", { name: "Float preview over chat" }))
      .toBeEnabled();
  });
});
