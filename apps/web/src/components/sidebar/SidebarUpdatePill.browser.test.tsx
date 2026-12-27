import { EnvironmentId, type DesktopUpdateState } from "@t3tools/contracts";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render, stubGlobal } from "../../../test/render";
import { usePendingUserInputAnswers } from "../../questionAttachments";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { SidebarUpdatePill } from "./SidebarUpdatePill";
import type { UpdateEverythingMachine, UpdateEverythingRow } from "./updateEverything.logic";

const mocks = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    version: 0,
    isElectron: true,
    update: null as DesktopUpdateState | null,
    hasUpdates: false,
    rows: [] as ReadonlyArray<UpdateEverythingRow>,
    machines: [] as ReadonlyArray<Partial<UpdateEverythingMachine>>,
    threads: [] as ReadonlyArray<object>,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    notify: () => {
      mocks.version += 1;
      for (const listener of listeners) listener();
    },
  };
});
vi.mock("../../state/desktopUpdate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/desktopUpdate")>()),
  useDesktopUpdateState: (await import("react")).useSyncExternalStore.bind(
    null,
    mocks.subscribe,
    () => mocks.update,
  ),
}));
vi.mock("../../env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../env")>()),
  get isElectron() {
    return mocks.isElectron;
  },
}));
vi.mock("./useUpdateEverything", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useUpdateEverything: () => {
      useSyncExternalStore(mocks.subscribe, () => mocks.version);
      return {
        hasUpdates: mocks.hasUpdates,
        summary: "Update everything",
        version: null,
        providerCount: 0,
        rows: mocks.rows,
        machines: mocks.machines,
        restarts: [],
      };
    },
  };
});

vi.mock("~/state/threads", async (importOriginal) => {
  const original = await importOriginal<typeof import("~/state/threads")>();
  const { Atom } = await import("effect/reactivity");
  return {
    ...original,
    environmentThreadShells: {
      ...original.environmentThreadShells,
      environmentThreadsAtom: Atom.family(() => Atom.make(() => mocks.threads)),
    },
  };
});

function nightlyUpdate(releaseNotes: DesktopUpdateState["releaseNotes"]): DesktopUpdateState {
  return {
    enabled: true,
    status: "available",
    channel: "nightly",
    currentVersion: "0.0.50-nightly.1",
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    availableVersion: "0.0.50-nightly.2",
    downloadedVersion: null,
    releaseNotes,
    omittedReleaseCount: 0,
    downloadPercent: null,
    checkedAt: null,
    message: null,
    errorContext: null,
    canRetry: false,
  };
}

function setup(
  update: DesktopUpdateState | null,
  {
    isElectron = true,
    hasUpdates = false,
    rows = [],
    machines = [],
    threads = [],
  }: {
    isElectron?: boolean;
    hasUpdates?: boolean;
    rows?: ReadonlyArray<UpdateEverythingRow>;
    machines?: typeof mocks.machines;
    threads?: typeof mocks.threads;
  } = {},
) {
  mocks.isElectron = isElectron;
  mocks.update = update;
  mocks.hasUpdates = hasUpdates;
  mocks.rows = rows;
  mocks.machines = machines;
  mocks.threads = threads;
}

describe("SidebarUpdatePill update everything", () => {
  it("checks this app too when it has no update on offer", async () => {
    const upToDate: DesktopUpdateState = {
      ...nightlyUpdate([]),
      status: "up-to-date",
      availableVersion: null,
    };
    const checkForUpdate = vi.fn(async () => ({ checked: true, state: upToDate }));
    using _bridge = stubGlobal("desktopBridge", { checkForUpdate });
    setup(upToDate, { hasUpdates: true });
    await using screen = await render(<SidebarUpdatePill />);
    await userEvent.click(screen.getByRole("button", { name: "Update everything" }));

    await expect.element(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(checkForUpdate).toHaveBeenCalledOnce();
  });

  it("avoids an empty 0-machine table and disables Update when only skipped machines remain", async () => {
    setup(null, {
      hasUpdates: true,
      rows: [
        {
          environmentId: null,
          label: "Remote box",
          app: null,
          skipped: "not connected",
          providers: [],
        },
      ],
    });
    await using screen = await render(<SidebarUpdatePill />);
    await userEvent.click(screen.getByRole("button", { name: "Update everything" }));

    await expect.element(page.getByText("Nothing to update")).toBeVisible();
    await expect.element(page.getByText("1 skipped")).toBeVisible();
    await expect.element(page.getByText("Update 0 machines?")).not.toBeInTheDocument();
    await expect.element(page.getByRole("table")).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Update", exact: true })).toBeDisabled();
  });

  it("still surfaces the update button for remote or provider updates when desktop updates are disabled", async () => {
    const disabled: DesktopUpdateState = {
      ...nightlyUpdate([]),
      enabled: false,
      status: "disabled",
      availableVersion: null,
      message: "Automatic updates on Linux require the AppImage or the .deb package.",
    };
    const checkForUpdate = vi.fn(async () => ({ checked: false, state: disabled }));
    using _bridge = stubGlobal("desktopBridge", { checkForUpdate });
    setup(disabled, { isElectron: true, hasUpdates: true });
    await using screen = await render(<SidebarUpdatePill />);

    const button = screen.getByRole("button", { name: "Update everything" });
    await expect.element(button).toBeVisible();
    await userEvent.click(button);

    await expect.element(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(checkForUpdate).not.toHaveBeenCalled();
  });

  it("counts the working chats a restart stops, and waiting installs nothing", async () => {
    const downloaded: DesktopUpdateState = {
      ...nightlyUpdate([]),
      status: "downloaded",
      channel: "latest",
      currentVersion: "0.1.0",
      availableVersion: "0.1.1",
      downloadedVersion: "0.1.1",
      rollbackUnavailable: true,
    };
    const thread = (status: string, more: object = {}) => ({
      archivedAt: null,
      lineage: { relationshipToParent: "root" },
      status,
      ...more,
    });
    const installUpdate = vi.fn(async () => ({
      accepted: true,
      completed: true,
      state: downloaded,
    }));
    using _bridge = stubGlobal("desktopBridge", { installUpdate, onUpdateState: () => () => {} });
    setup(downloaded, {
      machines: [
        {
          environmentId: EnvironmentId.make("this-computer"),
          connected: true,
          hostedByThisApp: true,
          serverConfig: {
            settings: { continueThreadsAfterServerUpdate: false },
          } as UpdateEverythingMachine["serverConfig"],
        },
      ],
      threads: [
        thread("running"),
        thread("completed", { runningSubagentCount: 1 }),
        thread("running", { lineage: { relationshipToParent: "subagent" } }),
        thread("completed", { pendingBackgroundTasks: [{ kind: "command", awaited: true }] }),
        thread("completed", { pendingBackgroundTasks: [{ kind: "command" }] }),
        thread("completed"),
      ],
    });
    usePendingUserInputAnswers.setState({ request: { question: { customAnswer: "Yes" } } }, true);
    onTestFinished(() => usePendingUserInputAnswers.setState({}, true));
    await using screen = await render(
      <>
        <SidebarUpdatePill />
        <ConfirmDialogHost />
      </>,
    );
    const button = screen.getByRole("button", { name: /0\.1\.1 downloaded/ });
    await userEvent.click(button);
    await expect
      .element(page.getByText(/3 chats are working\. Restarting stops them\./))
      .toBeVisible();
    await expect
      .element(page.getByText(/Unsent answers to a pending question would be lost/))
      .toBeVisible();
    await expect.element(page.getByText(/0\.1\.0 won’t be kept on this PC/)).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Wait" }));
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    expect(installUpdate).not.toHaveBeenCalled();

    await userEvent.click(button);
    await userEvent.click(page.getByRole("button", { name: "Restart now" }));
    await vi.waitFor(() => expect(installUpdate).toHaveBeenCalledWith("0.1.1"));
  });
});
