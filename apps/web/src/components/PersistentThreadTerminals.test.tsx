import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { prerenderToNodeStream } from "react-dom/static";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  PersistentThreadTerminalDrawer,
  PersistentThreadTerminalPanel,
  preloadThreadTerminalDrawer,
  type PersistentTerminalLaunchContext,
} from "./PersistentThreadTerminals";

const fixture = vi.hoisted(() => ({
  drawerProps: [] as Array<{
    mode?: "drawer" | "panel";
    cwd: string;
    worktreePath?: string | null;
    terminalLaunchLocationsById?: ReadonlyMap<
      string,
      { cwd: string; worktreePath: string | null; runtimeEnv: Record<string, string> }
    >;
  }>,
  sessions: [] as Array<{
    target: { environmentId: EnvironmentId; threadId: ThreadId; terminalId: string };
    state: {
      summary: {
        threadId: string;
        terminalId: string;
        cwd: string;
        worktreePath: string | null;
        status: "running";
        pid: number;
        exitCode: null;
        exitSignal: null;
        hasRunningSubprocess: boolean;
        label: string;
        updatedAt: string;
      } | null;
    };
  }>,
  terminalIds: [] as string[],
}));

vi.mock("./ChatView.logic", () => ({
  resolveTerminalWorktreePath: (input: {
    launchContext: { readonly worktreePath: string | null } | null;
    summary: { readonly worktreePath: string | null } | null;
    threadWorktreePath: string | null;
  }) => {
    if (input.launchContext !== null) return input.launchContext.worktreePath;
    if (input.summary !== null) return input.summary.worktreePath;
    return input.threadWorktreePath;
  },
}));
vi.mock("gt-react", () => ({
  msg: (value: string) => value,
  useMessages: () => (value: unknown) => String(value),
}));
vi.mock("@t3tools/shared/terminalLabelsCopy", () => ({
  resolveTerminalSessionLabel: (terminalId: string) => terminalId,
}));
vi.mock("./ThreadTerminalDrawer", () => ({
  default: (props: (typeof fixture.drawerProps)[number]) => {
    fixture.drawerProps.push(props);
    return null;
  },
}));
vi.mock("./terminal/TerminalWorkspace", () => ({
  TerminalWorkspace: ({ children }: { children: unknown }) => children,
}));
vi.mock("./terminal/useThreadTerminalActions", () => ({
  useThreadTerminalActions: () => ({
    canWrite: () => true,
    launchTerminal: () => null,
    closeTerminalSession: () => {},
  }),
}));
vi.mock("../composerDraftStore", () => ({
  useComposerDraftStore: () => null,
}));
vi.mock("../rightPanelStore", () => ({
  selectThreadRightPanelState: () => ({ surfaces: [] }),
  useRightPanelStore: (select: (state: { byThreadKey: Record<string, never> }) => unknown) =>
    select({ byThreadKey: {} }),
}));
vi.mock("../state/entities", () => ({
  useProject: () => ({
    id: ProjectId.make("project-1"),
    workspaceRoot: "/repo",
  }),
  useThreadWorkspace: () => ({
    environmentId: EnvironmentId.make("env-1"),
    projectId: ProjectId.make("project-1"),
    worktreePath: null,
  }),
}));
vi.mock("../state/session", () => ({
  useEnvironmentScope: () => true,
}));
vi.mock("../state/terminalSessions", () => ({
  useKnownTerminalSessions: () => fixture.sessions,
  useTerminalDrawerSessions: () => ({
    sessions: fixture.sessions,
    snapshotId: "manager-1",
  }),
}));
vi.mock("../terminalUiStateStore", () => {
  const state = {
    terminalUiStateByThreadKey: {},
    setTerminalHeight: () => {},
    splitTerminal: () => {},
    splitTerminalVertical: () => {},
    newTerminal: () => {},
    setActiveTerminal: () => {},
    closeTerminal: () => {},
    reconcileTerminalIds: () => {},
  };
  return {
    selectThreadTerminalUiState: () => ({
      terminalOpen: true,
      terminalHeight: 240,
      terminalIds: fixture.terminalIds,
      activeTerminalId: fixture.terminalIds[0] ?? "",
      terminalGroups: [],
      activeTerminalGroupId: "",
    }),
    useTerminalUiStateStore: (select: (value: typeof state) => unknown) => select(state),
  };
});

async function setup() {
  preloadThreadTerminalDrawer();
  await vi.dynamicImportSettled();
  const environmentId = EnvironmentId.make("env-1");
  const threadId = ThreadId.make("thread-1");
  fixture.drawerProps = [];
  fixture.terminalIds = ["term-existing", "term-new"];
  fixture.sessions = [
    {
      target: { environmentId, threadId, terminalId: "term-existing" },
      state: {
        summary: {
          threadId,
          terminalId: "term-existing",
          cwd: "/repo",
          worktreePath: null,
          status: "running",
          pid: 101,
          exitCode: null,
          exitSignal: null,
          hasRunningSubprocess: true,
          label: "Shell",
          updatedAt: "2026-12-19T00:00:00.000Z",
        },
      },
    },
    {
      target: { environmentId, threadId, terminalId: "term-new" },
      state: { summary: null },
    },
  ];
  return { environmentId, threadId, threadRef: { environmentId, threadId } };
}

describe("PersistentThreadTerminals launch context stability", () => {
  it("keeps existing drawer terminals on their known summary location across launchContext churn", async () => {
    const { threadId, threadRef } = await setup();
    const override: PersistentTerminalLaunchContext = {
      cwd: "/repo/apps/web",
      worktreePath: "/repo-wt",
    };
    for (let cycle = 0; cycle < 100; cycle += 1) {
      const launchContext = cycle % 2 === 0 ? override : null;
      await prerenderToNodeStream(
        <PersistentThreadTerminalDrawer
          threadRef={threadRef}
          threadId={threadId}
          active={launchContext !== null}
          composerHeight={0}
          launchContext={launchContext}
          splitShortcutLabel={undefined}
          splitVerticalShortcutLabel={undefined}
          newShortcutLabel={undefined}
          closeShortcutLabel={undefined}
          toggleShortcutLabel={undefined}
          keybindings={[]}
          onTerminalOpenChange={() => {}}
          onAddTerminalContext={() => {}}
        />,
      );
      const rendered = fixture.drawerProps.at(-1)!;
      expect(rendered.terminalLaunchLocationsById?.get("term-existing")).toMatchObject({
        cwd: "/repo",
        worktreePath: null,
      });
      // Terminals without a server summary still fall back to the active launch context.
      expect(rendered.terminalLaunchLocationsById?.has("term-new")).toBe(false);
      expect(rendered.cwd).toBe(launchContext ? "/repo/apps/web" : "/repo");
      expect(rendered.worktreePath).toBe(launchContext ? "/repo-wt" : null);
    }
  });

  it("keeps existing panel terminals on their known summary location while falling back for new ones", async () => {
    const { threadRef } = await setup();
    const override: PersistentTerminalLaunchContext = {
      cwd: "/repo/apps/web",
      worktreePath: "/repo-wt",
    };
    for (let cycle = 0; cycle < 100; cycle += 1) {
      const launchContext = cycle % 2 === 0 ? override : null;
      await prerenderToNodeStream(
        <PersistentThreadTerminalPanel
          visible={launchContext !== null}
          threadRef={threadRef}
          surface={{
            id: "terminal:term-existing",
            resourceId: "term-existing",
            kind: "terminal",
            terminalIds: ["term-existing", "term-new"],
            activeTerminalId: "term-existing",
            splitDirection: "horizontal",
          }}
          launchContext={launchContext}
          keybindings={[]}
          onAddTerminalContext={() => {}}
          onSplitTerminal={() => {}}
          onSplitTerminalVertical={() => {}}
          onNewTerminal={() => {}}
          onActiveTerminalChange={() => {}}
          onCloseTerminal={() => {}}
        />,
      );
      const rendered = fixture.drawerProps.at(-1)!;
      expect(rendered.terminalLaunchLocationsById?.get("term-existing")).toMatchObject({
        cwd: "/repo",
        worktreePath: null,
      });
      expect(rendered.terminalLaunchLocationsById?.get("term-new")).toMatchObject({
        cwd: launchContext ? "/repo/apps/web" : "/repo",
        worktreePath: launchContext ? "/repo-wt" : null,
      });
    }
  });
});
