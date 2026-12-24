import { RegistryContext } from "@effect/atom-react";
import type {
  DeleteProjectInput,
  UpdateProjectInput,
} from "@t3tools/client-runtime/state/projects";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type AuthEnvironmentScope,
  type AuthSessionState,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render, type Screen } from "../../../test/render";
import type { Project } from "../../types";

type SessionResult = AsyncResult.AsyncResult<AuthSessionState, Error>;
const state = vi.hoisted(() => ({
  sessions: new Map<EnvironmentId, Atom.Writable<SessionResult>>(),
  projects: [] as Project[],
  update:
    vi.fn<
      (request: {
        environmentId: EnvironmentId;
        input: UpdateProjectInput;
      }) => Promise<AsyncResult.Success<void> | AsyncResult.Failure<void, Error>>
    >(),
  delete:
    vi.fn<
      (request: {
        environmentId: EnvironmentId;
        input: DeleteProjectInput;
      }) => Promise<AsyncResult.Success<void>>
    >(),
  archiveUnavailable: false,
  archivePending: false,
  threads: undefined as unknown as Atom.Writable<ReadonlyArray<EnvironmentThreadShell>>,
  refreshArchive: vi.fn<(id: EnvironmentId) => void>(),
  confirm: vi.fn<() => Promise<boolean>>(),
  releaseUploads: vi.fn(),
  clearDraft: vi.fn(),
  toast: vi.fn(),
  refreshFavicon: vi.fn(),
}));

// Session grants come from the server; each test drives them through these atoms.
vi.mock(import("@t3tools/client-runtime/state/session"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    createEnvironmentSessionAtoms: ((
      ...args: Parameters<typeof actual.createEnvironmentSessionAtoms>
    ) => ({
      ...actual.createEnvironmentSessionAtoms(...args),
      sessionStateAtom: (id: EnvironmentId) => state.sessions.get(id)!,
    })) as typeof actual.createEnvironmentSessionAtoms,
  };
});
vi.mock(import("../../state/assets"), async (original) => ({
  ...(await original()),
  refreshProjectFaviconUrl: state.refreshFavicon,
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: (() => ({ environments })) as never,
  readEnvironment: ((id: EnvironmentId) =>
    environments.find((environment) => environment.environmentId === id) ?? null) as never,
  usePrimaryEnvironmentId: () => primaryId,
}));
// Machines that are still sending their projects.
vi.mock(import("~/state/shell"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  return {
    ...(await original()),
    unsettledShellEnvironmentIdsAtom: Atom.make<ReadonlyArray<EnvironmentId>>([]).pipe(
      Atom.keepAlive,
    ) as never,
  };
});
vi.mock(import("~/lib/archivedThreadsState"), () => ({
  useRemovalArchives: (ids) => ({
    snapshots: [],
    failed: ids.length > 0 && state.archiveUnavailable,
    pending: state.archivePending,
  }),
  refreshArchivedThreadsForEnvironment: state.refreshArchive,
}));
vi.mock(import("~/state/entities"), async (original) => {
  const { useAtomValue } = await import("@effect/atom-react");
  return {
    ...(await original()),
    useProjects: (() => state.projects) as never,
    useThreadShells: () => useAtomValue(state.threads),
    useServerConfigs: (() =>
      new Map(
        environments.map((environment) => [environment.environmentId, environment.serverConfig]),
      )) as never,
    useProjectOrganizationEnvironmentIds: (() =>
      new Set(
        environments
          .filter(
            (environment) =>
              environment.serverConfig?.environment.capabilities.projectOrganization === true,
          )
          .map((environment) => environment.environmentId),
      )) as never,
    waitForProjectRemoval: async () => true,
  };
});
vi.mock(import("~/state/projects"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    projectEnvironment: {
      ...actual.projectEnvironment,
      update: "update",
      delete: "delete",
    } as unknown as typeof actual.projectEnvironment,
  };
});
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: "update" | "delete") => state[command]) as never,
}));
vi.mock(import("~/hooks/useSettings"), async (original) => ({
  ...(await original()),
  useClientSettings: ((selector?: (settings: typeof DEFAULT_CLIENT_SETTINGS) => unknown) =>
    selector ? selector(DEFAULT_CLIENT_SETTINGS) : DEFAULT_CLIENT_SETTINGS) as never,
}));
vi.mock(import("~/localApi"), async (original) => ({
  ...(await original()),
  readLocalApi: (() => ({ dialogs: { confirm: state.confirm } })) as never,
}));
vi.mock(import("~/lib/composerDraftUploads"), async (original) => ({
  ...(await original()),
  releaseProjectDraftUploads: state.releaseUploads,
}));
// No toaster is mounted in these tests; the guard's error toast is read at this seam.
vi.mock(import("../ui/toast"), async (original) => {
  const actual = await original();
  return { ...actual, toastManager: { ...actual.toastManager, add: state.toast } };
});
// These sections have separate data sources and their own tests.
vi.mock(import("./SourceControlAccountSettings"), async (original) => ({
  ...(await original()),
  ProjectSourceControlAccountRow: () => null,
}));
vi.mock(import("./ProjectDefaultsSettings"), async (original) => ({
  ...(await original()),
  ProjectDefaultsSettings: (() => null) as never,
  PlannedWorkSettings: (() => null) as never,
}));
vi.mock(import("./ProjectActionsSettings"), async (original) => ({
  ...(await original()),
  ProjectActionsSettings: (() => <div data-testid="project-actions" />) as never,
}));

vi.mock(import("../files/projectFilesQueryState"), async (original) => ({
  ...(await original()),
  getProjectFileQueryAtom: () => missingProjectFile,
}));

import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { unsettledShellEnvironmentIdsAtom } from "../../state/shell";
import { buildSidebarProjectSnapshots } from "../../sidebarProjectGrouping";
import { ProjectSettingsPanel } from "./ProjectSettingsPanel";
import { ProjectsSettings } from "./ProjectsSettings";
import { SettingsScopeProvider } from "./SettingsScopeContext";
import { validateSettingsScopeSearch, type SettingsScopeSearch } from "./settingsScope";
import { retainSettingsScope, validateSettingsRouteSearch } from "./settingsScopeNavigation";

const primaryId = EnvironmentId.make("primary");
const remoteId = EnvironmentId.make("remote");
const instanceId = ProviderInstanceId.make("codex");
const environments = [primaryId, remoteId].map((environmentId) => ({
  environmentId,
  label: environmentId,
  connection: { phase: "connected" },
  serverConfig: {
    keybindings: DEFAULT_RESOLVED_KEYBINDINGS,
    settings: DEFAULT_SERVER_SETTINGS,
    environment: { platform: { machine: "server" }, capabilities: { projectOrganization: true } },
  },
}));
const session = (scopes: ReadonlyArray<AuthEnvironmentScope>): AuthSessionState => ({
  authenticated: true,
  scopes,
  auth: {
    policy: "remote-reachable",
    bootstrapMethods: ["one-time-token"],
    sessionMethods: ["bearer-access-token"],
    sessionCookieName: "t3_session",
  },
});
const writable = () => AsyncResult.success(session([AuthOrchestrationOperateScope]));
const missingProjectFile = Atom.make(AsyncResult.initial<never, never>());

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function setup() {
  vi.clearAllMocks();
  state.sessions.clear();
  state.archiveUnavailable = false;
  state.archivePending = false;
  state.threads = Atom.make<ReadonlyArray<EnvironmentThreadShell>>([]).pipe(Atom.keepAlive);
  for (const id of [primaryId, remoteId])
    state.sessions.set(id, Atom.make<SessionResult>(writable()).pipe(Atom.keepAlive));
  state.projects = [primaryId, remoteId].map((environmentId) => ({
    id: ProjectId.make(`project-${environmentId}`),
    environmentId,
    title: "Shared repo",
    workspaceRoot: `/work/${environmentId}`,
    repositoryIdentity: {
      canonicalKey: "github.com/example/shared-repo",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://github.com/example/shared-repo.git",
      },
    },
    defaultModelSelection: { instanceId, model: "gpt-5-codex" },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  }));
  state.update.mockImplementation(async ({ environmentId, input }) => {
    const { projectId, ...updates } = input;
    const patch = Object.fromEntries(
      Object.entries(updates).filter(([, value]) => value !== undefined),
    ) as Partial<Project>;
    state.projects = state.projects.map((project) =>
      project.environmentId === environmentId && project.id === projectId
        ? { ...project, ...patch }
        : project,
    );
    return AsyncResult.success(undefined);
  });
  state.delete.mockResolvedValue(AsyncResult.success(undefined));
  state.confirm.mockResolvedValue(true);
  useComposerDraftStore.setState({ clearProjectDraftThreadId: state.clearDraft });
  appAtomRegistry.set(unsettled, []);
}

const unsettled = unsettledShellEnvironmentIdsAtom as unknown as Atom.Writable<
  ReadonlyArray<EnvironmentId>
>;

function projectKey() {
  return buildSidebarProjectSnapshots({
    projects: state.projects,
    settings: DEFAULT_CLIENT_SETTINGS,
    primaryEnvironmentId: primaryId,
    resolveEnvironmentLabel: (id) => id,
  })[0]!.projectKey;
}

async function mountPanel(search: Omit<SettingsScopeSearch, "project"> = {}) {
  const key = projectKey();
  const rootRoute = createRootRoute();
  const settingsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "settings",
    validateSearch: validateSettingsRouteSearch,
    search: { middlewares: [retainSettingsScope] },
  });
  const projectsRoute = createRoute({
    getParentRoute: () => settingsRoute,
    path: "projects",
    component: () => (
      <ProjectSettingsPanel
        projectKey={key}
        environmentId={search.machine ? EnvironmentId.make(search.machine) : null}
        checkoutKey={search.checkout ?? null}
      />
    ),
  });
  const query = new URLSearchParams({ project: key });
  for (const [name, value] of Object.entries(search)) {
    if (value !== undefined) query.set(name, value);
  }
  const router = createRouter({
    routeTree: rootRoute.addChildren([settingsRoute.addChildren([projectsRoute])]),
    history: createMemoryHistory({ initialEntries: [`/settings/projects?${query}`] }),
  });
  await router.load();
  await using stack = new AsyncDisposableStack();
  const screen = stack.use(
    // The panel's own route tree validates settings search params, which the default router lacks.
    await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <RouterProvider router={router} />
      </RegistryContext.Provider>,
      { router: false },
    ),
  );
  await vi.waitFor(() => expect(nameInput(screen)).not.toBeNull());
  stack.move();
  return { ...screen, router };
}

async function mountSettings(search: SettingsScopeSearch) {
  const searchParams = new URLSearchParams(
    Object.entries(search).flatMap(([key, value]) => (value === undefined ? [] : [[key, value]])),
  );
  const route = createRootRoute({
    validateSearch: validateSettingsScopeSearch,
    component: () => (
      <SettingsScopeProvider
        search={route.useSearch()}
        onChange={(next) => void router.navigate({ to: "/settings/projects", search: () => next })}
      >
        <ProjectsSettings />
      </SettingsScopeProvider>
    ),
  });
  const router = createRouter({
    routeTree: route,
    history: createMemoryHistory({
      initialEntries: [`/settings/projects?${searchParams.toString()}`],
    }),
  });
  await router.load();
  // The settings route tree above validates scope search params, which the default router lacks.
  const screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <RouterProvider router={router} />
    </RegistryContext.Provider>,
    { router: false },
  );
  return { ...screen, router };
}

const nameInput = (screen: Screen) =>
  screen.container.querySelector<HTMLInputElement>('[aria-label="Project name"]')!;
const removeCheckout = (screen: Screen, root: string) =>
  screen.container.querySelector<HTMLButtonElement>(`[aria-label="Remove checkout ${root}"]`)!;
const reviewRemoval = () => userEvent.click(page.getByRole("button", { name: "Review removal" }));
const chooseEnvironment = (name: string | RegExp) =>
  userEvent.click(page.getByRole("radio", { name }));
const confirmRemoval = (screen: Screen, label: string) =>
  [...screen.container.querySelectorAll<HTMLButtonElement>(".s2-c08-review button")].find(
    (button) => button.textContent === label,
  )!;
const removalStatus = (screen: Screen) =>
  screen.container.querySelector(".s2-c08-status")?.textContent;

async function grant(id: EnvironmentId, result: SessionResult) {
  await act(async () => appAtomRegistry.set(state.sessions.get(id)!, result));
}

async function rename(screen: Screen, title: string) {
  await userEvent.fill(nameInput(screen), title);
  await userEvent.keyboard("{Enter}");
}

// The recheck reports the denial by toast; seeing it proves the recheck ran.
async function expectProjectAccessDeniedToast(title: string) {
  await vi.waitFor(() =>
    expect(state.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        title,
        description: "This connection cannot change projects in remote.",
      }),
    ),
  );
  expect(state.toast).toHaveBeenCalledOnce();
}

describe("project organization", () => {
  it("archives the checkout on every machine while one machine is picked", async () => {
    setup();
    await using screen = await mountPanel({ machine: primaryId });
    await userEvent.click(page.getByRole("button", { name: "Archive" }));
    await vi.waitFor(() => expect(state.update).toHaveBeenCalledTimes(2));
    expect(
      state.update.mock.calls.map(([request]) => [request.environmentId, request.input.archived]),
    ).toEqual([
      [primaryId, true],
      [remoteId, true],
    ]);
    // Said once both machines acknowledged it, never before.
    await vi.waitFor(() =>
      expect(removalStatus(screen)).toBe(
        "Archived. Shared repo is hidden from project pickers. Its conversations and files are kept.",
      ),
    );
  });
});

describe("project removal review", () => {
  it("removes one machine's registration after listing what goes and what stays", async () => {
    setup();
    await using screen = await mountPanel();
    await reviewRemoval();
    await expect
      .element(page.getByText("Choose which environment to remove it from."))
      .toBeVisible();
    expect(confirmRemoval(screen, "Remove checkouts").getAttribute("aria-disabled")).toBe("true");

    await chooseEnvironment(/^remote/);
    const [removed, kept] = screen.container.querySelectorAll(".s2-c08-effects");
    expect(removed!.textContent).toContain("/work/remote");
    expect(removed!.textContent).not.toContain("/work/primary");
    expect(kept!.textContent).toContain("/work/primary");
    expect(kept!.textContent).toContain("Files and folders on disk");

    await userEvent.click(confirmRemoval(screen, "Remove from remote"));
    await vi.waitFor(() =>
      expect(removalStatus(screen)).toBe(
        "Removed Shared repo from remote. Files on disk were not touched.",
      ),
    );
    expect(state.delete).toHaveBeenCalledExactlyOnceWith({
      environmentId: remoteId,
      input: {
        projectId: state.projects[1]!.id,
        force: false,
        reviewedThreads: { threadIds: [], olderSettledCount: 0 },
      },
    });
  });

  it("keeps the confirmed review as its conversations are deleted, then names them to the server", async () => {
    setup();
    const deleted = deferred<AsyncResult.Success<void>>();
    state.delete.mockReturnValue(deleted.promise);
    const shells = ["one", "two"].map(
      (id) =>
        ({
          id: ThreadId.make(id),
          environmentId: remoteId,
          projectId: state.projects[1]!.id,
          lineage: { relationshipToParent: null },
          runtime: null,
        }) as unknown as EnvironmentThreadShell,
    );
    appAtomRegistry.set(state.threads, shells);
    await using screen = await mountPanel();
    await reviewRemoval();
    await chooseEnvironment(/^remote/);
    const agreed = page.getByRole("checkbox", { name: /Also delete 2 conversations/ });
    await userEvent.click(agreed);
    await userEvent.click(confirmRemoval(screen, "Remove from remote"));
    await vi.waitFor(() => expect(state.delete).toHaveBeenCalledOnce());

    // Each deletion also makes the archive count reload.
    state.archivePending = true;
    await act(async () => appAtomRegistry.set(state.threads, [shells[1]!]));
    await expect.element(page.getByText("2 conversations are deleted")).toBeVisible();
    await expect.element(agreed).toBeChecked();

    await act(async () => deleted.resolve(AsyncResult.success(undefined)));
    await vi.waitFor(() => expect(removalStatus(screen)).toContain("Removed Shared repo"));
    expect(state.delete.mock.calls[0]![0].input).toEqual({
      projectId: state.projects[1]!.id,
      force: true,
      reviewedThreads: { threadIds: ["one", "two"], olderSettledCount: 0 },
    });
  });

  it("requires an archive count before removal and retries only the chosen machine", async () => {
    setup();
    state.archiveUnavailable = true;
    await using screen = await mountPanel();
    await reviewRemoval();
    await chooseEnvironment(/^remote/);
    await expect.element(page.getByText("Could not check archived conversations.")).toBeVisible();
    await expect.element(page.getByText("No conversations to delete")).not.toBeInTheDocument();
    const confirm = confirmRemoval(screen, "Remove from remote");
    expect(confirm.getAttribute("aria-disabled")).toBe("true");
    confirm.focus();
    await userEvent.keyboard("{Enter}");
    expect(state.delete).not.toHaveBeenCalled();
    await userEvent.click(page.getByRole("button", { name: "Try again" }));
    expect(state.refreshArchive.mock.calls.map(([id]) => id)).toEqual([remoteId]);
  });

  it("closes without removing anything, and returns focus to the opener", async () => {
    setup();
    await using screen = await mountPanel();
    await reviewRemoval();
    await expect
      .element(page.getByRole("heading", { level: 3, name: /which environment/ }))
      .toHaveFocus();
    await userEvent.keyboard("{Escape}");
    expect(screen.container.querySelector(".s2-c08-review")).toBeNull();
    await expect.element(page.getByRole("button", { name: "Review removal" })).toHaveFocus();
    expect(state.delete).not.toHaveBeenCalled();
  });
});

describe("project settings permissions", () => {
  it("disables shared edits when any member lacks project access", async () => {
    setup();
    await grant(remoteId, AsyncResult.success(session([AuthSettingsWriteScope])));
    await using screen = await mountPanel();

    expect(nameInput(screen).disabled).toBe(true);
    expect(screen.container.textContent).toContain(
      "Shared settings require permission to change every checkout in this group.",
    );
    await reviewRemoval();
    await chooseEnvironment("All environments");
    await expect
      .element(page.getByText("This connection cannot change this project."))
      .toBeVisible();
    expect(confirmRemoval(screen, "Remove project").getAttribute("aria-disabled")).toBe("true");
    expect(state.update).not.toHaveBeenCalled();
  });

  it("renames every member when all have project access without settings access", async () => {
    setup();
    await using screen = await mountPanel();
    await rename(screen, "Renamed");
    expect(state.update.mock.calls.map(([request]) => request.environmentId)).toEqual([
      primaryId,
      remoteId,
    ]);
    expect(nameInput(screen).value).toBe("Renamed");
  });

  it("stops before the next member if its grant is revoked during an earlier update", async () => {
    setup();
    const firstUpdate = deferred<AsyncResult.Success<void>>();
    state.update.mockReturnValueOnce(firstUpdate.promise);
    await using screen = await mountPanel();
    await rename(screen, "Renamed");
    expect(state.update).toHaveBeenCalledOnce();

    await grant(remoteId, AsyncResult.success(session([])));
    await act(async () => {
      firstUpdate.resolve(AsyncResult.success(undefined));
      await firstUpdate.promise;
    });
    await expectProjectAccessDeniedToast("Failed to rename project");
    expect(state.update).toHaveBeenCalledOnce();
    expect(state.update.mock.calls[0]![0].environmentId).toBe(primaryId);
  });

  it("disables removal for a checkout whose project grant is missing", async () => {
    setup();
    await grant(remoteId, AsyncResult.success(session([])));
    await using screen = await mountPanel();
    expect(removeCheckout(screen, "/work/remote").disabled).toBe(true);
    expect(removeCheckout(screen, "/work/primary").disabled).toBe(false);
  });

  it("removes a writable checkout while removal of the mixed group stays denied", async () => {
    setup();
    await grant(remoteId, AsyncResult.success(session([])));
    await using screen = await mountPanel();
    const initialHref = screen.router.state.location.href;
    await reviewRemoval();
    await chooseEnvironment("All environments");
    expect(confirmRemoval(screen, "Remove project").getAttribute("aria-disabled")).toBe("true");

    await userEvent.click(removeCheckout(screen, "/work/primary"));
    await userEvent.click(confirmRemoval(screen, "Remove checkout"));
    await vi.waitFor(() => expect(state.delete).toHaveBeenCalledOnce());
    expect(state.delete).toHaveBeenCalledWith({
      environmentId: primaryId,
      input: {
        projectId: state.projects[0]!.id,
        force: false,
        reviewedThreads: { threadIds: [], olderSettledCount: 0 },
      },
    });
    await vi.waitFor(() => expect(state.releaseUploads).toHaveBeenCalledOnce());
    expect(state.clearDraft).toHaveBeenCalledOnce();
    expect(screen.router.state.location.href).toBe(initialHref);
  });

  it("moves a draft on the removed checkout to a remaining checkout of the group", async () => {
    setup();
    const draftId = DraftId.make("draft-handed-off");
    const [primaryProject, remoteProject] = state.projects;
    const drafts = useComposerDraftStore.getState();
    drafts.setLogicalProjectDraftThreadId(
      "github.com/example/shared-repo",
      scopeProjectRef(primaryId, primaryProject!.id),
      draftId,
    );
    // "Add to another machine" hands the open draft to the new checkout this way.
    drafts.setDraftThreadContext(draftId, {
      projectRef: scopeProjectRef(remoteId, remoteProject!.id),
      environmentSelection: "manual",
      loadBalancedEnvironmentId: null,
    });
    drafts.setPrompt(draftId, "keep this prompt");
    const groupDraftId = DraftId.make("draft-in-group");
    drafts.setLogicalProjectDraftThreadId(
      "github.com/example/shared-repo",
      scopeProjectRef(remoteId, remoteProject!.id),
      groupDraftId,
      { group: { id: "release", name: "Release work" } },
    );
    drafts.setPrompt(groupDraftId, "keep this group prompt");
    await using screen = await mountPanel();

    await userEvent.click(removeCheckout(screen, "/work/remote"));
    await userEvent.click(confirmRemoval(screen, "Remove checkout"));
    await vi.waitFor(() => expect(state.releaseUploads).toHaveBeenCalledOnce());

    for (const [id, prompt] of [
      [draftId, "keep this prompt"],
      [groupDraftId, "keep this group prompt"],
    ] as const) {
      expect(useComposerDraftStore.getState().getDraftSession(id)).toMatchObject({
        environmentId: primaryId,
        projectId: primaryProject!.id,
      });
      expect(useComposerDraftStore.getState().getComposerDraft(id)?.prompt).toBe(prompt);
    }
  });

  it("rechecks each removal target before deleting it, stopping at a revoked grant", async () => {
    setup();
    const firstDelete = deferred<AsyncResult.Success<void>>();
    state.delete.mockReturnValueOnce(firstDelete.promise);
    await using screen = await mountPanel();
    await reviewRemoval();
    await chooseEnvironment("All environments");
    await userEvent.click(confirmRemoval(screen, "Remove project"));
    expect(state.delete).toHaveBeenCalledOnce();

    await grant(remoteId, AsyncResult.success(session([])));
    await act(async () => {
      firstDelete.resolve(AsyncResult.success(undefined));
      await firstDelete.promise;
    });
    await expectProjectAccessDeniedToast("Failed to remove project");
    expect(state.delete).toHaveBeenCalledOnce();
    expect(state.delete.mock.calls[0]![0].environmentId).toBe(primaryId);
  });

  it("does not save an edit whose grant was revoked mid-edit, and recovers when restored", async () => {
    setup();
    await using screen = await mountPanel();
    await userEvent.fill(nameInput(screen), "Renamed");
    await grant(remoteId, AsyncResult.success(session([])));
    // Chromium takes focus off a newly disabled input without firing blur. Send the
    // focusout so the save attempt runs and hits the same recheck as a real blur.
    await act(async () => {
      nameInput(screen).dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    await expectProjectAccessDeniedToast("Failed to rename project");
    expect(state.update).not.toHaveBeenCalled();
    expect(nameInput(screen).disabled).toBe(true);

    await grant(remoteId, writable());
    expect(nameInput(screen).disabled).toBe(false);
    await rename(screen, "Recovered");
    await vi.waitFor(() => expect(state.update).toHaveBeenCalledTimes(2));
    expect(nameInput(screen).value).toBe("Recovered");
  });

  it.each([
    ["loading", () => AsyncResult.initial<AuthSessionState, Error>(), false],
    [
      "failed",
      () => AsyncResult.failure<AuthSessionState, Error>(Cause.fail(new Error("Disconnected"))),
      false,
    ],
    ["refreshing", () => AsyncResult.waiting(writable()), true],
  ] as const)(
    "uses the current grant while a member's session is %s",
    async (_state, result, allowed) => {
      setup();
      await grant(remoteId, result());
      await using screen = await mountPanel();
      expect(nameInput(screen).disabled).toBe(!allowed);
      if (!allowed) return;
      await rename(screen, "Renamed");
      expect(state.update).toHaveBeenCalledTimes(2);
    },
  );
});

describe("project settings scope", () => {
  it("waits for a connected environment's projects before saying there are none", async () => {
    setup();
    state.projects = [];
    appAtomRegistry.set(unsettled, [remoteId]);
    await using _screen = await mountSettings({});
    await expect.element(page.getByText("Loading projects")).toBeVisible();

    await act(async () => appAtomRegistry.set(unsettled, []));
    await expect.element(page.getByText("No projects yet")).toBeVisible();
  });

  it("waits for a listing environment before calling a linked project unavailable", async () => {
    setup();
    appAtomRegistry.set(unsettled, [primaryId]);
    await using _screen = await mountSettings({ project: "not-listed-yet" });
    await expect.element(page.getByText("Loading projects")).toBeVisible();
    await expect
      .element(page.getByText("This project is no longer available."))
      .not.toBeInTheDocument();

    await act(async () => appAtomRegistry.set(unsettled, []));
    await expect
      .element(page.getByText("This project is no longer available.", { exact: true }))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Show all projects" })).toBeVisible();
  });

  it("shows the environment, project and checkout above the settings", async () => {
    setup();
    await using _screen = await mountSettings({ project: projectKey(), machine: primaryId });
    const summary = page.getByRole("region", { name: "Applies to" });
    for (const label of ["primary", "Connected", "/work/primary", "All checkouts"]) {
      await expect.element(summary.getByText(label, { exact: true })).toBeVisible();
    }
    await expect.element(summary.getByText("remote", { exact: true })).not.toBeInTheDocument();
  });

  it("lists only the selected environment's projects and keeps it when one is opened", async () => {
    setup();
    const [primaryProject, remoteProject] = state.projects;
    state.projects = [
      primaryProject!,
      {
        ...remoteProject!,
        title: "Remote only",
        repositoryIdentity: null,
      },
    ];
    await using screen = await mountSettings({ machine: primaryId });

    await expect.element(page.getByRole("button", { name: /^Shared repo/ })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: /^Remote only/ }))
      .not.toBeInTheDocument();

    await userEvent.click(page.getByRole("button", { name: /^Shared repo/ }));
    await vi.waitFor(() =>
      expect(screen.router.state.location.search).toEqual({
        project: projectKey(),
        machine: primaryId,
      }),
    );
  });

  it("reaches each checkout on one environment and returns to all of them", async () => {
    setup();
    const [first] = state.projects;
    state.projects = [
      { ...first!, id: ProjectId.make("clone-a"), workspaceRoot: "/work/clone-a" },
      { ...first!, id: ProjectId.make("clone-b"), workspaceRoot: "/work/clone-b" },
    ];
    const key = projectKey();
    await using screen = await mountSettings({ project: key, machine: primaryId });

    await userEvent.click(page.getByRole("button", { name: "Checkout scope: All checkouts" }));
    await userEvent.click(page.getByRole("menuitemradio", { name: /clone-b/ }));

    await expect
      .element(page.getByRole("button", { name: "Checkout scope: clone-b" }))
      .toBeVisible();
    expect(screen.router.state.location.search).toMatchObject({
      project: key,
      machine: primaryId,
      checkout: expect.stringContaining("clone-b"),
    });

    await userEvent.click(page.getByRole("button", { name: "Checkout scope: clone-b" }));
    await userEvent.click(page.getByRole("menuitemradio", { name: "All checkouts" }));

    await vi.waitFor(() =>
      expect(screen.router.state.location.search).toEqual({ project: key, machine: primaryId }),
    );
  });
});

it.each([
  ["its only checkout", (projects: Project[]) => [projects[1]!]],
  ["the only checkout on the picked machine", (projects: Project[]) => projects],
])("returns to the project list after removing %s, keeping the environment", async (_, pick) => {
  setup();
  state.projects = pick(state.projects);
  await using screen = await mountPanel({ machine: remoteId, checkout: "remote:/work/remote" });
  await reviewRemoval();
  await userEvent.click(
    confirmRemoval(screen, state.projects.length > 1 ? "Remove from remote" : "Remove project"),
  );

  await vi.waitFor(() => {
    expect(screen.router.state.location.pathname).toBe("/settings/projects");
    expect(screen.router.state.location.search).toEqual({ machine: remoteId });
  });
});

it("says an empty project name is not saved, until a name is entered", async () => {
  setup();
  await using screen = await mountPanel();
  await rename(screen, " ");
  await expect.element(page.getByRole("alert")).toHaveTextContent("Enter a name for this project.");
  await expect.element(nameInput(screen)).toHaveAttribute("aria-invalid", "true");
  expect(state.update).not.toHaveBeenCalled();

  await rename(screen, "Renamed");
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  expect(state.update).toHaveBeenCalledTimes(2);
});
