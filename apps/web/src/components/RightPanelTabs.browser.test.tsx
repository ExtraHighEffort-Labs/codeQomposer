import "~/index.css";

import { ALL_FEATURES, EnvironmentId, FOCUSED_FEATURES, ThreadId } from "@t3tools/contracts";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import type { RightPanelSurface } from "~/rightPanelStore";
import { act, render } from "../../test/render";
import { RightPanelTabs, type RightPanelTabsProps } from "./RightPanelTabs";
import { subscribePreviewAction } from "./preview/previewActionBus";

const navigateHistory = vi.hoisted(() => vi.fn());
const showContextMenu = vi.hoisted(() => vi.fn());
const featuresOn = vi.hoisted(() => ({ current: true }));
vi.mock(import("~/state/features"), async (original) => ({
  ...(await original()),
  useFeatures: () => (featuresOn.current ? ALL_FEATURES : FOCUSED_FEATURES),
}));
vi.mock("../navigationHistory", () => ({ canNavigateHistory: () => true, navigateHistory }));
vi.mock(import("../localApi"), async (original) => ({
  ...(await original()),
  readLocalApi: () => ({ contextMenu: { show: showContextMenu } }) as never,
}));

const SIDE_CHAT_TITLE = "مراجعة صفحة الإعدادات قبل إطلاق النسخة الجديدة (v2)";
vi.mock(import("../state/threads"), async (original) => {
  const { Atom: EffectAtom } = await import("effect/reactivity");
  const sideChatShellAtom = EffectAtom.make(() => ({
    title: SIDE_CHAT_TITLE,
    lineage: { sideChat: true },
    runtime: null,
  }));
  const emptyShellAtom = EffectAtom.make(null);
  return {
    ...(await original()),
    environmentThreadShells: {
      quietThreadShellAtom: (ref: { readonly threadId: string }) =>
        ref.threadId === "side-chat-1" ? sideChatShellAtom : emptyShellAtom,
    } as never,
  };
});

describe("RightPanelTabs", () => {
  it("shows the full path on hover before activating a same-name file", async () => {
    const file = (relativePath: string): Extract<RightPanelSurface, { kind: "file" }> => ({
      id: `file:${relativePath}`,
      kind: "file",
      relativePath,
      revealLine: null,
      revealRequestId: 1,
    });
    const api = file("src/api/index.ts");
    const app = file("src/app/index.ts");
    const props = panel(api).props as RightPanelTabsProps;
    const activate = vi.fn();
    await using screen = await render(
      <RightPanelTabs {...props} surfaces={[api, app]} onActivate={activate}>
        {null}
      </RightPanelTabs>,
    );
    const tab = screen.getByRole("tab", { name: "app/index.ts", exact: true });
    await userEvent.hover(tab);
    await vi.waitFor(() =>
      expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(
        app.relativePath,
      ),
    );
    expect(activate).not.toHaveBeenCalled();
    await userEvent.click(tab);
    expect(activate).toHaveBeenCalledWith(app);
  });
});
const BROWSER_SURFACE: RightPanelSurface = {
  id: "browser:tab-1",
  kind: "preview",
  resourceId: "tab-1",
};
const DIFF_SURFACE: RightPanelSurface = { id: "diff", kind: "diff" };

function panel(
  activeSurface: RightPanelSurface,
  surfaces: RightPanelSurface[] = [BROWSER_SURFACE, DIFF_SURFACE],
  overrides: Partial<RightPanelTabsProps> = {},
) {
  const noop = () => {};
  const props: RightPanelTabsProps = {
    mode: "inline",
    keybindings: [],
    getShortcutContext: () => ({
      terminalFocus: false,
      terminalOpen: false,
      previewFocus: false,
      previewOpen: true,
      isWeb: true,
      isDesktop: false,
    }),
    surfaces,
    environmentId: EnvironmentId.make("environment-local"),
    activeSurfaceId: activeSurface.id,
    pendingSurfaceIds: new Set(),
    previewSessions: {},
    desktopByTabId: {},
    terminalLabelsById: new Map(),
    onActivate: noop,
    onCloseSurface: noop,
    onCloseSelectedSurfaces: noop,
    onCloseOtherSurfaces: noop,
    onCloseSurfacesToRight: noop,
    onCloseAllSurfaces: noop,
    onCopyFilePath: noop,
    onAddBrowser: noop,
    onAddBrowserInProfile: noop,
    onAddTerminal: noop,
    onAddDiff: noop,
    onAddFiles: noop,
    onAddPullRequest: noop,
    onAddPullRequests: noop,
    onAddDevice: noop,
    browserAvailable: true,
    terminalAvailable: true,
    diffAvailable: true,
    filesAvailable: true,
    pullRequestAvailable: true,
    pullRequestsAvailable: true,
    deviceAvailable: true,
    children: (
      <div data-testid="surface-content">
        {/* Stands in for ServerBrowserSurface, whose page canvas handles thumb buttons itself. */}
        <canvas data-testid="page-canvas" onMouseUp={(event) => event.preventDefault()} />
        <InputGroup>
          <InputGroupInput aria-label="Address" />
          <InputGroupAddon data-testid="address-addon" align="inline-end" />
        </InputGroup>
      </div>
    ),
  };
  return <RightPanelTabs {...props} {...overrides} />;
}

// Chromium focuses on an uncancelled mousedown and runs history back/forward on an
// uncancelled button 3/4 mouseup.
function releaseThumbButton(
  target: Element,
  button: 3 | 4,
): { focusMoved: boolean; routerMoved: boolean } {
  const focused = document.activeElement;
  const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button });
  const up = new MouseEvent("mouseup", { bubbles: true, cancelable: true, button });
  target.dispatchEvent(down);
  target.dispatchEvent(up);
  return {
    focusMoved: !down.defaultPrevented || document.activeElement !== focused,
    routerMoved: !up.defaultPrevented,
  };
}

const STAYS_PUT = { focusMoved: false, routerMoved: false };

describe("right panel thumb buttons", () => {
  it("go back and forward in the active browser tab instead of the app router", async () => {
    const actions: string[] = [];
    using _subscription = { [Symbol.dispose]: subscribePreviewAction((a) => actions.push(a)) };
    await using screen = await render(panel(BROWSER_SURFACE));
    const tabStrip = screen.container.querySelector("[data-right-panel-tabbar]")!;
    const content = screen.getByTestId("surface-content").element();

    expect(releaseThumbButton(tabStrip, 3)).toEqual(STAYS_PUT);
    expect(releaseThumbButton(content, 4)).toEqual(STAYS_PUT);
    // The address addon focuses its input on press; a thumb press must leave focus alone.
    expect(releaseThumbButton(screen.getByTestId("address-addon").element(), 3)).toEqual(STAYS_PUT);
    expect(actions).toEqual(["back", "forward", "back"]);

    // The page canvas already went back in the tab; the panel must not go back a second time.
    releaseThumbButton(screen.getByTestId("page-canvas").element(), 3);
    expect(actions).toEqual(["back", "forward", "back"]);
  });
});

async function pressModT() {
  const event = new KeyboardEvent("keydown", {
    key: "t",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  await act(() => {
    document.body.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

describe("add surface launcher", () => {
  it("keeps menu focus and surface shortcuts working when Mod+T is pressed again while the Add menu is open", async () => {
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const onAddFiles = vi.fn();
    await using _screen = await render(
      <RightPanelTabs
        {...(panel(DIFF_SURFACE).props as RightPanelTabsProps)}
        open
        surfaces={[]}
        activeSurfaceId={null}
        keybindings={DEFAULT_RESOLVED_KEYBINDINGS}
        onAddFiles={onAddFiles}
      >
        {null}
      </RightPanelTabs>,
    );

    expect(await pressModT()).toBe(true);
    const menu = page.getByRole("menu");
    await expect.element(menu).toBeVisible();
    await vi.waitFor(() => {
      expect(menu.element().contains(document.activeElement)).toBe(true);
    });

    expect(await pressModT()).toBe(true);
    await expect.element(menu).toBeVisible();
    await vi.waitFor(() => {
      expect(menu.element().contains(document.activeElement)).toBe(true);
    });

    await userEvent.keyboard("f");
    await vi.waitFor(() => {
      expect(onAddFiles).toHaveBeenCalledTimes(1);
    });
    await expect.element(menu).not.toBeInTheDocument();
  });

  it.each([true, false])("offers Device and Knowledge only while on (%s)", async (on) => {
    featuresOn.current = on;
    using _features = { [Symbol.dispose]: () => void (featuresOn.current = true) };
    const onAddDevice = vi.fn();
    const onAddKnowledge = vi.fn();
    const onAddFiles = vi.fn();
    await using screen = await render(
      <RightPanelTabs
        {...(panel(DIFF_SURFACE).props as RightPanelTabsProps)}
        open
        surfaces={[]}
        activeSurfaceId={null}
        onAddDevice={onAddDevice}
        onAddKnowledge={onAddKnowledge}
        onAddFiles={onAddFiles}
      >
        {null}
      </RightPanelTabs>,
    );

    await expect.element(screen.getByRole("button", { name: /^Files/ })).toBeVisible();
    expect(screen.getByRole("button", { name: /^Device/ }).query() !== null).toBe(on);
    expect(screen.getByRole("button", { name: /^Knowledge/ }).query() !== null).toBe(on);
    await userEvent.keyboard("mkf");
    await vi.waitFor(() => expect(onAddFiles).toHaveBeenCalledTimes(1));
    expect(onAddDevice).toHaveBeenCalledTimes(on ? 1 : 0);
    expect(onAddKnowledge).toHaveBeenCalledTimes(on ? 1 : 0);
  });
});

it("opens, switches and closes every page from one row of tabs by keyboard", async () => {
  const swarm: RightPanelSurface = { id: "tickets", kind: "tickets" };
  const notes: RightPanelSurface = {
    id: "file:docs/notes.md",
    kind: "file",
    relativePath: "docs/notes.md",
    revealLine: null,
    revealRequestId: 1,
  };
  const onActivate = vi.fn();
  const onAddDiff = vi.fn();
  const onCloseSurface = vi.fn();
  const onClosePanel = vi.fn();
  const view = (active: RightPanelSurface, surfaces: RightPanelSurface[]) =>
    panel(active, surfaces, {
      workspace: { branch: null, status: null, terminalRunning: false },
      onAddTickets: vi.fn(),
      onAddKnowledge: vi.fn(),
      onActivate,
      onAddDiff,
      onCloseSurface,
      onClosePanel,
    });
  await using screen = await render(view(swarm, [notes, swarm]));
  const tabs = screen.getByRole("tablist", { name: "Panel tabs" }).getByRole("tab");
  // Open pages come first, then a tab for each tool that has none.
  expect(tabs.elements().map((tab) => tab.textContent)).toEqual([
    "notes.md",
    "Swarm",
    "Preview",
    "PR",
    "Diff",
    "Knowledge",
  ]);
  const tab = (name: string) => screen.getByRole("tab", { name, exact: true });
  await expect.element(tab("Swarm")).toHaveAttribute("aria-selected", "true");

  // The Tab key lands on the selected page. Moving along the row opens nothing by itself.
  await act(() => (tab("Swarm").element() as HTMLElement).focus());
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(tab("notes.md")).toHaveFocus();
  expect(onActivate).not.toHaveBeenCalled();
  await userEvent.keyboard("{Enter}");
  expect(onActivate).toHaveBeenCalledExactlyOnceWith(notes);

  // The tab that had the focus is gone, so the selected one takes it.
  await userEvent.keyboard("{Delete}");
  expect(onCloseSurface).toHaveBeenCalledExactlyOnceWith(notes);
  await screen.rerender(view(swarm, [swarm]));
  await expect.element(tab("Swarm")).toHaveFocus();

  await tab("Diff").click();
  expect(onAddDiff).toHaveBeenCalledOnce();

  // Touch has no Delete key, and closing the panel is a button of its own.
  await screen.getByRole("button", { name: "Add panel surface", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Close Swarm/ }).click();
  expect(onCloseSurface).toHaveBeenLastCalledWith(swarm);
  await screen.getByRole("button", { name: /^Close/ }).click();
  expect(onClosePanel).toHaveBeenCalledOnce();
});

it("keeps an open Role tab out of sight while its feature is off", async () => {
  using _features = { [Symbol.dispose]: () => void (featuresOn.current = true) };
  const role: RightPanelSurface = { id: "role", kind: "role" };
  const content = page.getByTestId("surface-content");
  const tab = page.getByRole("tab", { name: "Role", exact: true });
  featuresOn.current = false;
  {
    await using _off = await render(panel(role, [role, DIFF_SURFACE], { onAddRole: vi.fn() }));
    await expect.element(page.getByRole("tab", { name: "Diff", exact: true })).toBeVisible();
    expect(tab.query()).toBeNull();
    expect(content.query()).toBeNull();
  }
  featuresOn.current = true;
  await using _on = await render(panel(role, [role, DIFF_SURFACE]));
  await expect.element(tab).toBeVisible();
  await expect.element(content).toBeVisible();
});

describe("preview file tab context menu", () => {
  it("offers Keep open on preview file tabs and omits it on kept file tabs", async () => {
    showContextMenu.mockReset();
    const previewFile: RightPanelSurface = {
      id: "file:src/preview.ts",
      kind: "file",
      relativePath: "src/preview.ts",
      revealLine: null,
      revealRequestId: 1,
      tabMode: "preview",
    };
    const keptFile: RightPanelSurface = {
      id: "file:src/kept.ts",
      kind: "file",
      relativePath: "src/kept.ts",
      revealLine: null,
      revealRequestId: 2,
    };
    const onKeepFile = vi.fn();
    await using screen = await render(
      <RightPanelTabs
        {...(panel(previewFile).props as RightPanelTabsProps)}
        surfaces={[previewFile, keptFile]}
        activeSurfaceId={previewFile.id}
        onKeepFile={onKeepFile}
      >
        {null}
      </RightPanelTabs>,
    );

    showContextMenu.mockResolvedValueOnce("keep-open");
    await act(async () => {
      screen
        .getByRole("tab", { name: "preview.ts" })
        .element()
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    await vi.waitFor(() => {
      expect(onKeepFile).toHaveBeenCalledWith("src/preview.ts");
    });
    const previewItems = showContextMenu.mock.calls[0]?.[0] as Array<{ id: string; label: string }>;
    expect(previewItems).toContainEqual({ id: "keep-open", label: "Keep open" });

    showContextMenu.mockResolvedValueOnce(null);
    await act(async () => {
      screen
        .getByRole("tab", { name: "kept.ts" })
        .element()
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    await vi.waitFor(() => {
      expect(showContextMenu).toHaveBeenCalledTimes(2);
    });
    const keptItems = showContextMenu.mock.calls[1]?.[0] as Array<{ id: string; label: string }>;
    expect(keptItems.some((item) => item.id === "keep-open")).toBe(false);
  });
});

describe("side chat tab", () => {
  it("lays a right-to-left title out right to left in its tooltip", async () => {
    const sideChat: RightPanelSurface = {
      id: "thread:side-chat-1",
      kind: "thread",
      threadId: ThreadId.make("side-chat-1"),
    };
    await using screen = await render(panel(sideChat, [sideChat, DIFF_SURFACE]));
    await screen.getByText(SIDE_CHAT_TITLE, { exact: true }).hover();
    await vi.waitFor(() => {
      expect(page.getByText(SIDE_CHAT_TITLE, { exact: true }).all()).toHaveLength(2);
    });
    const tooltipTitle = page.getByText(SIDE_CHAT_TITLE, { exact: true }).last();
    await expect.element(tooltipTitle).toBeVisible();
    expect(tooltipTitle.element().closest("button")).toBeNull();
    expect(tooltipTitle.element().getAttribute("dir")).toBe("rtl");
  });
});

// regression: #19079
it("closes the tab even when the pointer moves past the drag threshold", async () => {
  const onCloseSurface = vi.fn();
  const onMoveSurfaces = vi.fn();
  await using screen = await render(
    panel(BROWSER_SURFACE, undefined, { onCloseSurface, onMoveSurfaces }),
  );
  const close = screen.container.querySelector('[data-active-tab="false"] [data-panel-tab-close]')!;
  const pointer = (type: string, clientX: number) =>
    close.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        isPrimary: true,
        pointerType: "mouse",
        buttons: type === "pointerup" ? 0 : 1,
        clientX,
      }),
    );
  await act(() => {
    pointer("pointerdown", 100);
    pointer("pointermove", 20);
    pointer("pointerup", 20);
    close.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
  expect(onMoveSurfaces).not.toHaveBeenCalled();
  expect(onCloseSurface).toHaveBeenCalledExactlyOnceWith(DIFF_SURFACE);
});
