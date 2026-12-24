import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import {
  getLocalStorageItem,
  removeLocalStorageItem,
  writeLocalStorageValue,
} from "../../hooks/useLocalStorage";
import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../../terminalUiStateStore";
import {
  applyWorkspaceLayout,
  currentLayout,
  matchesWorkspaceScope,
  resetWorkspaceLayout,
  restoreArrangement,
  SavedArrangements,
} from "./WorkspaceLayout.logic";
import { resolveSettingsScope } from "./settingsScope";

it("applies and resets sizes and tool position without closing files, starting a shell or touching another environment", () => {
  const threadId = ThreadId.make("workspace");
  const ref = scopeThreadRef(EnvironmentId.make("desk"), threadId);
  const remote = scopeThreadRef(EnvironmentId.make("remote"), threadId);
  const sidebar = {
    open: true,
    setOpen(open: boolean) {
      this.open = open;
    },
  };
  const original = currentLayout(sidebar.open, ref);
  const other = currentLayout(sidebar.open, remote);
  const panel = () => selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref);
  const panels = useRightPanelStore.getState();
  const storageKey = "workspace-arrangement-test";
  panels.openFile(ref, "src/editor.ts");
  const file = panel().activeSurfaceId;
  try {
    writeLocalStorageValue(
      storageKey,
      [
        {
          name: "Review",
          layout: {
            projectsWidth: 291,
            projectsOpen: false,
            conversation: { tools: "expanded", width: 685, terminalHeight: 312 },
          },
        },
      ],
      [],
      SavedArrangements,
    );
    const saved = getLocalStorageItem(storageKey, SavedArrangements)![0]!.layout;
    applyWorkspaceLayout(saved, sidebar, ref);
    expect(currentLayout(sidebar.open, ref)).toEqual(saved);
    expect(currentLayout(sidebar.open, remote).conversation).toEqual(other.conversation);
    expect(
      selectThreadTerminalUiState(
        useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
        ref,
      ),
    ).toMatchObject({ terminalOpen: false, terminalIds: [] });
    applyWorkspaceLayout(
      { ...saved, conversation: { ...saved.conversation!, tools: "hidden" } },
      sidebar,
      ref,
    );
    expect(panel()).toMatchObject({ isOpen: false, activeSurfaceId: file });
    const reset = resetWorkspaceLayout(true);
    applyWorkspaceLayout(reset, sidebar, ref);
    expect(currentLayout(sidebar.open, ref)).toEqual(reset);
    expect(panel()).toMatchObject({ isOpen: true, activeSurfaceId: file });
  } finally {
    removeLocalStorageItem(storageKey);
    applyWorkspaceLayout(original, sidebar, ref);
    panels.removeThread(ref);
  }
});

it("only restores the parts available to both the saved and current workspace", () => {
  const device = resetWorkspaceLayout(false);
  const chat = { ...resetWorkspaceLayout(true), projectsOpen: false, projectsWidth: 289 };
  expect(restoreArrangement(device, chat)).toEqual({ ...chat, conversation: null });
  expect(restoreArrangement(chat, device)).toEqual({ ...device, conversation: chat.conversation });
});

it("keeps the originating conversation outside a different machine or missing checkout", () => {
  const machine = EnvironmentId.make("desk");
  const environments = [{ environmentId: machine, label: "Desk" }];
  const ref = scopeThreadRef(EnvironmentId.make("remote"), ThreadId.make("chat"));
  expect(
    matchesWorkspaceScope(resolveSettingsScope({ machine }, [], environments), ref, "project"),
  ).toBe(false);
  expect(
    matchesWorkspaceScope(
      resolveSettingsScope({ checkout: "missing" }, [], environments),
      ref,
      "project",
    ),
  ).toBe(false);
});
