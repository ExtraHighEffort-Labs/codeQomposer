import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { AsyncResult, type Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { act, render, stubGlobal } from "../../../test/render";

const state = vi.hoisted(() => ({
  projects: [] as EnvironmentProject[],
  shells: [] as Array<{ id: string; environmentId: string }>,
  routeParams: {} as Record<string, string>,
  preview: vi.fn(),
  openLink: vi.fn(async () => undefined),
  navigate: vi.fn(async (): Promise<void> => undefined),
  pushPath: vi.fn((_path: string) => undefined),
  openScratchProject: vi.fn(async () => null),
  confirm: vi.fn(async (_message: string) => true),
  connectPairing: vi.fn(async (_input: { pairingUrl: string }) => ({ _tag: "Success" })),
  localEnvironmentDisabled: false,
  primaryPhase: "connected",
}));

// One connected primary environment that can read pull requests. Its project list and
// discovery flag start empty so a test can deliver links before they arrive.
vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: (() => state.navigate) as never,
  useRouter: (() => ({
    navigate: state.navigate,
    history: { push: state.pushPath },
    subscribe: () => () => undefined,
    state: { matches: [{ params: state.routeParams }] },
  })) as never,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: () => "local" as EnvironmentId,
  usePrimaryEnvironment: (() =>
    state.localEnvironmentDisabled
      ? null
      : {
          environmentId: "local",
          connection: { phase: state.primaryPhase },
          serverConfig: {},
        }) as never,
}));
vi.mock(import("../../localEnvironment"), () => ({
  isLocalEnvironmentDisabled: () => state.localEnvironmentDisabled,
}));
vi.mock(import("../../state/server"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const capabilities = { pullRequests: true, threadPullRequests: true };
  return {
    ...(await original()),
    environmentServerConfigsAtom: Atom.make(
      new Map([["local", { environment: { capabilities } }]]),
    ) as never,
  };
});
vi.mock(import("../../state/shell"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  return {
    ...(await original()),
    allReachableShellsLiveAtom: Atom.make(false).pipe(Atom.keepAlive),
  };
});
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  readProjects: () => state.projects,
  readThreadShells: (() => state.shells) as never,
  readThreadShell: (ref: { threadId: string }) =>
    ref.threadId === "thread" ? ({ projectId: "effect", worktreePath: null } as never) : null,
  readProject: () => state.projects[0] ?? null,
}));
vi.mock(import("../../hooks/useScratchProject"), async (original) => ({
  ...(await original()),
  useScratchProject: (() => ({
    scratchEnvironmentId: () => "local",
    scratchWorkspaceRootFor: () => "/scratch",
    openScratchProject: state.openScratchProject,
  })) as never,
}));

vi.mock("../../state/use-atom-query-runner", () => ({
  useAtomQueryRunner: () => state.preview,
}));
vi.mock("../../browser/useOpenLink", () => ({ useOpenLink: () => state.openLink }));
vi.mock(import("../../confirmDialog"), async (original) => ({
  ...(await original()),
  requestConfirmDialog: state.confirm,
}));
vi.mock(import("../../connection/onboarding"), async (original) => ({
  ...(await original()),
  connectPairing: "connectPairing" as never,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useAtomCommand: ((command: unknown, options: never) =>
      command === "connectPairing"
        ? state.connectPairing
        : actual.useAtomCommand(command as never, options)) as never,
  };
});

import { AppAtomRegistryProvider, appAtomRegistry } from "../../rpc/atomRegistry";
import { allReachableShellsLiveAtom } from "../../state/shell";
import { selectThreadDiffPanelSelection, useDiffPanelStore } from "../../diffPanelStore";
import { selectActiveRightPanel, useRightPanelStore } from "../../rightPanelStore";
import { DesktopWebLinkCoordinator } from "./DesktopWebLinkCoordinator";
import { toastManager } from "../ui/toast";

const discoverySettled = allReachableShellsLiveAtom as Atom.Writable<boolean>;
const environmentId = EnvironmentId.make("local");
const projectId = ProjectId.make("effect");
const project = {
  id: projectId,
  workspaceRoot: "/workspace/effect",
  environmentId,
  repositoryIdentity: {
    provider: "github",
    displayName: "Effect-TS/effect",
    canonicalKey: "github.com/effect-ts/effect",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "https://github.com/Effect-TS/effect.git",
    },
  },
} as EnvironmentProject;
const pullRequestUrl = "https://github.com/Effect-TS/effect/pull/9339";
const pullRequestView = {
  to: "/pull-requests",
  search: {
    involvement: "all",
    state: "all",
    repository: "effect-ts/effect",
    number: 9339,
    selectedHost: "github.com",
    selectedProjectId: projectId,
    selectedEnvironmentId: environmentId,
  },
};

const pairingUrl = "https://vps.example.com/pair#token=ABC123";
const pairLink = `t3code://pair?pairingUrl=${encodeURIComponent(pairingUrl)}`;

function setup() {
  vi.clearAllMocks();
  state.confirm.mockResolvedValue(true);
  state.localEnvironmentDisabled = false;
  state.primaryPhase = "connected";
  state.projects = [];
  state.shells = [];
  state.routeParams = {};
  state.preview
    .mockReset()
    .mockResolvedValue(AsyncResult.success({ sources: [{ kind: "commit", headRef: sha }] }));
  useDiffPanelStore.setState({ byThreadKey: {}, branchBaseRefByThreadKey: {} });
  useRightPanelStore.setState({ byThreadKey: {}, userActionRevisionByThreadKey: {} });
  appAtomRegistry.set(discoverySettled, false);
}

/** Mounts the coordinator behind a desktop bridge that hands over `urls` once the renderer is ready. */
async function mount(...urls: string[]) {
  let deliver: ((url: string) => void) | undefined;
  await using stack = new AsyncDisposableStack();
  stack.use(
    stubGlobal("desktopBridge", {
      getClientSettings: async () => null,
      webLinks: {
        onOpen: (listener: (url: string) => void) => {
          deliver = listener;
          return () => undefined;
        },
        setReady: async (ready: boolean) => {
          if (ready) for (const url of urls.splice(0)) deliver?.(url);
        },
      },
    }),
  );
  stack.use(
    await render(
      <AppAtomRegistryProvider>
        <DesktopWebLinkCoordinator />
      </AppAtomRegistryProvider>,
    ),
  );
  return stack.move();
}

it("holds a launch PR link until project discovery settles, then opens the PR view", async () => {
  setup();
  await using _coordinator = await mount(pullRequestUrl);
  expect(state.navigate).not.toHaveBeenCalled();
  expect(state.openScratchProject).not.toHaveBeenCalled();

  state.projects = [project];
  const navigated = new Promise<void>((resolve) => {
    state.navigate.mockImplementationOnce(async () => resolve());
  });
  await act(async () => {
    appAtomRegistry.set(discoverySettled, true);
    await navigated;
  });
  expect(state.navigate).toHaveBeenCalledExactlyOnceWith(pullRequestView);
  expect(state.openScratchProject).not.toHaveBeenCalled();
});

const sha = "a".repeat(40);
const threadRef = scopeThreadRef(environmentId, ThreadId.make("thread"));

it.each([["github.com", "pull/9339/commits"]])(
  "opens a %s/%s commit in the active thread's Diff pane after discovery",
  async (host, path) => {
    setup();
    state.routeParams = { environmentId: "local", threadId: "thread" };
    await using _coordinator = await mount(`https://${host}/Effect-TS/effect/${path}/${sha}`);
    expect(state.preview).not.toHaveBeenCalled();

    state.projects = [
      {
        ...project,
        repositoryIdentity: {
          ...project.repositoryIdentity,
          canonicalKey: `${host}/effect-ts/effect`,
          locator: {
            ...project.repositoryIdentity?.locator,
            remoteUrl: `https://${host}/Effect-TS/effect.git`,
          },
        },
      } as EnvironmentProject,
    ];
    await act(async () => appAtomRegistry.set(discoverySettled, true));
    await vi.waitFor(() => {
      expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, threadRef)).toBe(
        "diff",
      );
    });
    expect(selectThreadDiffPanelSelection(useDiffPanelStore.getState(), threadRef)).toMatchObject({
      kind: "commit",
      sha,
    });
    expect(state.preview).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: expect.objectContaining({ cwd: "/workspace/effect", commitSha: sha }),
    });
    expect(state.navigate).not.toHaveBeenCalled();
    expect(state.openLink).not.toHaveBeenCalled();
  },
);

it("starts a webpage's browser thread on the backend of the thread on screen", async () => {
  setup();
  state.routeParams = { environmentId: "vps", threadId: "remote-thread" };
  await using _coordinator = await mount("https://example.com/docs");
  await vi.waitFor(() => expect(state.openScratchProject).toHaveBeenCalled());
  expect(state.openScratchProject).toHaveBeenCalledExactlyOnceWith("vps", expect.any(String));
});

it("says an incomplete codeqomposer link cannot open, and never browses to it", async () => {
  setup();
  appAtomRegistry.set(discoverySettled, true);
  const toasts = vi.spyOn(toastManager, "add");
  // Neither a conversation, with or without its server, nor a new thread.
  await using _coordinator = await mount("codeqomposer://threads/a/b/c");
  await vi.waitFor(() =>
    expect(toasts).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "This link is incomplete",
        actionProps: expect.objectContaining({ children: "Go to conversations" }),
      }),
    ),
  );
  expect(state.navigate).not.toHaveBeenCalled();
  expect(state.openScratchProject).not.toHaveBeenCalled();
  expect(state.openLink).not.toHaveBeenCalled();
  // Its action leads back to the conversations.
  const toast = toasts.mock.calls.at(-1)![0] as { actionProps: { onClick: () => void } };
  toast.actionProps.onClick();
  expect(state.navigate).toHaveBeenCalledWith({ href: "/" });
  toasts.mockRestore();
});

it("never resolves a link without its server part before discovery, even on one early match", async () => {
  setup();
  // Delivered at launch: this PC has listed the conversation, a second server has not answered.
  state.shells = [{ id: "thread-7", environmentId: "local" }];
  await using _coordinator = await mount("codeqomposer://threads/thread-7?prompt=Ship%20it");
  // Its page waits for discovery and keeps the prompt; nothing opens the early match.
  await vi.waitFor(() =>
    expect(state.navigate).toHaveBeenCalledExactlyOnceWith({
      href: "/link/thread-7?prompt=Ship%20it",
    }),
  );
  expect(state.openScratchProject).not.toHaveBeenCalled();
});

it("hands a link two servers match to its page instead of calling it incomplete", async () => {
  setup();
  appAtomRegistry.set(discoverySettled, true);
  state.shells = [
    { id: "thread-7", environmentId: "local" },
    { id: "thread-7", environmentId: "studio" },
  ];
  const toasts = vi.spyOn(toastManager, "add");
  await using _coordinator = await mount("codeqomposer://threads/thread-7?prompt=Ship%20it");
  await vi.waitFor(() =>
    expect(state.navigate).toHaveBeenCalledExactlyOnceWith({
      href: "/link/thread-7?prompt=Ship%20it",
    }),
  );
  expect(toasts).not.toHaveBeenCalled();
  toasts.mockRestore();
});

it("explains a codeqomposer link too broken to read instead of dropping it", async () => {
  setup();
  appAtomRegistry.set(discoverySettled, true);
  const toasts = vi.spyOn(toastManager, "add");
  // A host the URL parser rejects, then a thread id that cannot be decoded.
  await using _coordinator = await mount(
    "codeqomposer://threads with space/thread-7",
    "codeqomposer://threads/%E0%A4",
  );
  await vi.waitFor(() =>
    expect(
      toasts.mock.calls.filter(([toast]) => toast.title === "This link is incomplete"),
    ).toHaveLength(2),
  );
  expect(state.navigate).not.toHaveBeenCalled();
  expect(state.openScratchProject).not.toHaveBeenCalled();
  expect(state.openLink).not.toHaveBeenCalled();
  toasts.mockRestore();
});

it("opens a conversation link while this machine's server is offline, holding web links", async () => {
  setup();
  state.primaryPhase = "reconnecting";
  await using _coordinator = await mount(
    "https://example.com/docs",
    "codeqomposer://threads/environment-elsewhere/thread-9",
  );
  // The conversation link resolves against its own server; the route explains if it is away.
  await vi.waitFor(() =>
    expect(state.pushPath).toHaveBeenCalledExactlyOnceWith("/environment-elsewhere/thread-9"),
  );
  // A web page opens in this machine's browser panel, so it waits for this machine's server.
  expect(state.openScratchProject).not.toHaveBeenCalled();
  expect(state.openLink).not.toHaveBeenCalled();
});

it("adds the environment from a pairing link after the user confirms its host", async () => {
  setup();
  await using _coordinator = await mount(pairLink);
  await vi.waitFor(() =>
    expect(state.connectPairing).toHaveBeenCalledExactlyOnceWith({ pairingUrl }),
  );
  expect(state.confirm).toHaveBeenCalledExactlyOnceWith(
    "Add the environment at https://vps.example.com?",
  );
  expect(state.navigate).not.toHaveBeenCalled();
});

it("does not spend the pairing token when the user declines", async () => {
  setup();
  const otherPairingUrl = "https://other.example.com/pair#token=XYZ789";
  state.confirm.mockResolvedValueOnce(false);
  await using _coordinator = await mount(
    pairLink,
    `t3code://pair?pairingUrl=${encodeURIComponent(otherPairingUrl)}`,
  );
  await vi.waitFor(() => expect(state.connectPairing).toHaveBeenCalled());
  expect(state.confirm).toHaveBeenCalledTimes(2);
  expect(state.connectPairing).toHaveBeenCalledExactlyOnceWith({ pairingUrl: otherPairingUrl });
});
