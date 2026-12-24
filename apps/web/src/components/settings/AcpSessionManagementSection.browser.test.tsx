import {
  AcpRegistryOperationError,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import type { ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";

const commands = vi.hoisted(() => ({
  list: vi.fn(),
  import: vi.fn(),
  delete: vi.fn(),
  listProviders: vi.fn(),
  setProvider: vi.fn(),
  disableProvider: vi.fn(),
  logout: vi.fn(),
}));
const grants = vi.hoisted(() => ({ scopes: new Set<string>() }));
const dialogs = vi.hoisted(() => ({ confirm: vi.fn() }));

vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: ((_id: unknown, scope: string) => grants.scopes.has(scope)) as never,
  readEnvironmentScope: ((_id: unknown, scope: string) => grants.scopes.has(scope)) as never,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => {
  const { serverEnvironment } = await import("../../state/server");
  const byAtom = new Map<unknown, unknown>([
    [serverEnvironment.listAcpRegistrySessions, commands.list],
    [serverEnvironment.importAcpRegistrySession, commands.import],
    [serverEnvironment.deleteAcpRegistrySession, commands.delete],
    [serverEnvironment.listAcpRegistryProviders, commands.listProviders],
    [serverEnvironment.setAcpRegistryProvider, commands.setProvider],
    [serverEnvironment.disableAcpRegistryProvider, commands.disableProvider],
    [serverEnvironment.logoutAcpRegistry, commands.logout],
  ]);
  return {
    ...(await original()),
    useAtomCommand: ((atom: unknown) => byAtom.get(atom)) as never,
  };
});
vi.mock(import("../../localApi"), async (original) => ({
  ...(await original()),
  ensureLocalApi: () => ({ dialogs }) as never,
}));

import { AcpSessionManagementSection } from "./AcpSessionManagementSection";

const environmentId = EnvironmentId.make("remote-device");
const instanceId = ProviderInstanceId.make("acpRegistry_antigravity");
const projectId = ProjectId.make("project-antigravity");
const session = {
  sessionId: "native-session-1",
  cwd: "/workspace/antigravity",
  additionalDirectories: [],
  title: "Native Antigravity session",
  updatedAt: "2026-08-23T00:00:00Z",
  importedThreadId: null,
} as const;
const provider = {
  instanceId,
  driver: ProviderDriverKind.make("acpRegistry"),
  displayName: "Antigravity",
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated", canLogout: true },
  nativeSessions: { canList: true, canLoad: true, canResume: true, canDelete: true },
  configurableProviders: true,
  checkedAt: "2026-08-23T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
} satisfies ServerProvider;

const project = { id: projectId, title: "Antigravity", workspaceRoot: session.cwd };
const replacement = {
  id: ProjectId.make("replacement"),
  title: "Replacement",
  workspaceRoot: "/replacement",
};
type Projects = ComponentProps<typeof AcpSessionManagementSection>["projects"];

async function renderSection(
  options: { canList?: boolean; canLogout?: boolean; projects?: Projects } = {},
) {
  const section = (projects = options.projects ?? [project]) => (
    <AcpSessionManagementSection
      environmentId={environmentId}
      instanceId={instanceId}
      provider={{
        ...provider,
        auth: { ...provider.auth, canLogout: options.canLogout ?? true },
        nativeSessions: { ...provider.nativeSessions, canList: options.canList ?? true },
      }}
      projects={projects}
      readOnly={false}
    />
  );
  const screen = await render(section());
  const button = (label: string) => {
    const found = [...screen.container.querySelectorAll("button")].find(
      (element) => element.textContent === label,
    );
    expect(found, `button ${label}`).toBeDefined();
    return found!;
  };
  return Object.assign(screen, {
    button,
    click: (label: string) => act(async () => button(label).click()),
    setProjects: (projects: Projects) => screen.rerender(section(projects)),
    choose: (title: string) =>
      screen.getByRole("radio", { name: new RegExp(`^${title} `) }).click(),
  });
}

function setup() {
  grants.scopes = new Set(["orchestration:read", "orchestration:operate", "providers:manage"]);
  commands.list.mockReset().mockResolvedValue({
    _tag: "Success",
    value: {
      sessions: [session],
      nextCursor: null,
      canLoad: true,
      canResume: true,
      canDelete: true,
    },
  });
  commands.import.mockReset().mockResolvedValue({
    _tag: "Success",
    value: { threadId: ThreadId.make("thread-imported"), imported: true },
  });
  commands.delete.mockReset().mockResolvedValue({
    _tag: "Success",
    value: { deleted: true },
  });
  commands.listProviders.mockReset().mockResolvedValue({
    _tag: "Success",
    value: {
      providers: [
        {
          providerId: "google",
          supported: ["openai"],
          required: false,
          current: { apiType: "openai", baseUrl: "https://api.example.test/v1" },
        },
      ],
    },
  });
  commands.setProvider.mockReset().mockResolvedValue({
    _tag: "Success",
    value: { configured: true },
  });
  commands.disableProvider.mockReset().mockResolvedValue({
    _tag: "Success",
    value: { disabled: true },
  });
  commands.logout.mockReset().mockResolvedValue({
    _tag: "Success",
    value: { loggedOut: true },
  });
  dialogs.confirm.mockReset().mockResolvedValue(true);
}

it("explains headers that are not JSON instead of saving them", async () => {
  setup();
  await using screen = await renderSection();
  await screen.click("List providers");
  const headers = screen.getByLabelText("google write-only headers JSON");
  const problem = screen.getByRole("alert");

  await userEvent.fill(headers, "Authorization: x");
  await screen.click("Save");
  await expect.element(problem).toBeVisible();
  expect(problem.element().textContent).toMatch(/^Not JSON\. Write it like/);
  await expect.element(headers).toHaveAttribute("aria-invalid", "true");
  expect(commands.setProvider).not.toHaveBeenCalled();

  await userEvent.fill(headers, '{"Authorization":"x"}');
  await expect.element(problem).not.toBeInTheDocument();
  await screen.click("Save");
  expect(commands.setProvider).toHaveBeenCalledTimes(1);
});

it("has no account part for an agent that only sets up its providers", async () => {
  setup();
  commands.listProviders.mockResolvedValue({
    _tag: "Success",
    value: {
      providers: [{ providerId: "google", supported: ["openai"], required: true, current: null }],
    },
  });
  await using screen = await renderSection({ canList: false, canLogout: false });

  expect(screen.container.querySelectorAll("section")).toHaveLength(1);
  expect(screen.getByRole("heading", { name: "Agent account" }).query()).toBeNull();
  await screen.click("List providers");
  await expect.element(screen.getByText("Off, the agent needs it")).toBeVisible();
});

it("imports the chosen sessions in order and retries only the failed one", async () => {
  setup();
  const second = { ...session, sessionId: "native-session-2", title: "Second native session" };
  const inApp = {
    ...session,
    sessionId: "native-session-3",
    title: "Already here",
    importedThreadId: ThreadId.make("thread-3"),
  };
  commands.list.mockResolvedValue({
    _tag: "Success",
    value: { sessions: [session, second, inApp], nextCursor: null },
  });
  commands.import
    .mockResolvedValueOnce({
      _tag: "Success",
      value: { threadId: ThreadId.make("thread-1"), imported: true },
    })
    .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("Agent busy"))));
  await using screen = await renderSection();
  await expect.element(screen.getByRole("radio", { name: /^Antigravity / })).toBeChecked();
  await screen.click("List sessions");

  await expect
    .element(screen.getByRole("heading", { name: "Already in this app 1" }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("checkbox", { name: "Already here" }))
    .not.toBeInTheDocument();
  await screen.getByRole("checkbox", { name: "Select all" }).click();
  await screen.click("Import 2 into Antigravity");

  await expect
    .element(screen.getByText("1 imported. 1 didn't import. Retry only those."))
    .toBeVisible();
  await expect.element(screen.getByText("Didn't import: Agent busy")).toBeVisible();
  expect(commands.import.mock.calls.map(([call]) => call.input.sessionId)).toEqual([
    session.sessionId,
    second.sessionId,
  ]);
  expect(commands.import.mock.calls[0]![0].input.projectId).toBe(projectId);

  await screen.click("Retry the failed one");
  expect(commands.import).toHaveBeenCalledTimes(3);
  expect(commands.import.mock.calls[2]![0].input.sessionId).toBe(second.sessionId);
});

it("keeps Delete off and the import retryable after a failed history copy", async () => {
  setup();
  commands.import.mockResolvedValueOnce(
    AsyncResult.fail(
      new AcpRegistryOperationError({
        reason: "session_import_failed",
        message: "Could not import the ACP session history.",
        threadId: ThreadId.make("thread-history-pending"),
      }),
    ),
  );
  await using screen = await renderSection();
  await screen.click("List sessions");
  await screen.getByRole("checkbox", { name: "Native Antigravity session" }).click();
  await screen.click("Import 1 into Antigravity");
  await expect
    .element(screen.getByRole("button", { name: "Delete from Antigravity" }))
    .toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Retry the failed one" })).toBeEnabled();
});

it.each([true, false])(
  "enables project actions after projects arrive (sessions: %s)",
  async (canList) => {
    setup();
    await using screen = await renderSection({ canList, projects: [] });
    await screen.setProjects([project]);
    const action = screen.getByRole("button", {
      name: canList ? "List sessions" : "List providers",
    });
    await expect.element(action).toBeEnabled();
    if (!canList) {
      await expect.element(screen.getByRole("radio")).not.toBeInTheDocument();
    }
    await action.click();
    if (canList) {
      await expect.element(screen.getByText(session.title)).toBeVisible();
      expect(commands.list).toHaveBeenCalledWith({
        environmentId,
        input: { instanceId, projectId },
      });
    } else {
      await expect
        .element(screen.getByRole("textbox", { name: "google base URL" }))
        .toHaveValue("https://api.example.test/v1");
      expect(commands.listProviders).toHaveBeenCalledWith({
        environmentId,
        input: { instanceId, projectId },
      });
    }
  },
);

it.each([true, false])(
  "keeps the chosen project pinned and asks again when it is gone (sessions: %s)",
  async (canList) => {
    setup();
    const second = { id: ProjectId.make("second"), title: "Second", workspaceRoot: "/second" };
    commands.list.mockResolvedValue({
      _tag: "Success",
      value: { sessions: [session], nextCursor: "page-2" },
    });
    await using screen = await renderSection({ canList, projects: [project, second] });
    await screen.choose("Second");
    if (canList) await screen.getByRole("button", { name: "List sessions" }).click();
    await screen.getByRole("button", { name: "List providers" }).click();
    await userEvent.fill(
      screen.getByRole("textbox", { name: "google base URL" }),
      "https://draft.test",
    );
    await userEvent.fill(
      screen.getByLabelText("google write-only headers JSON"),
      '{"Secret":"draft"}',
    );

    await screen.setProjects([project, replacement, second]);
    await expect.element(screen.getByRole("radio", { name: /^Second / })).toBeChecked();
    await expect
      .element(screen.getByRole("textbox", { name: "google base URL" }))
      .toHaveValue("https://draft.test");
    await screen.getByRole("button", { name: "Save", exact: true }).click();
    expect(commands.setProvider).toHaveBeenLastCalledWith({
      environmentId,
      input: {
        instanceId,
        projectId: second.id,
        providerId: "google",
        apiType: "openai",
        baseUrl: "https://draft.test",
        headers: { Secret: "draft" },
      },
    });

    await screen.setProjects([project, replacement]);
    await expect
      .element(screen.getByText("The project chosen here is gone. Choose another before going on."))
      .toBeVisible();
    await expect.element(screen.getByText(session.title)).not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "Load more" })).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("textbox", { name: "google base URL" }))
      .not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "List providers" })).toBeDisabled();

    await screen.choose("Antigravity");
    await screen.getByRole("button", { name: "List providers" }).click();
    expect(commands.listProviders).toHaveBeenLastCalledWith({
      environmentId,
      input: { instanceId, projectId },
    });
    await expect.element(screen.getByLabelText("google write-only headers JSON")).toHaveValue("");
    await expect
      .element(screen.getByRole("textbox", { name: "google base URL" }))
      .toHaveValue("https://api.example.test/v1");

    await screen.setProjects([]);
    await expect.element(screen.getByRole("button", { name: "List providers" })).toBeDisabled();
    await expect
      .element(screen.getByRole("textbox", { name: "google base URL" }))
      .not.toBeInTheDocument();
  },
);
