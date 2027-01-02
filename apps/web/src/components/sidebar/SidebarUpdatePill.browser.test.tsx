import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import { type DesktopBridge, type DesktopUpdateState, EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render, stubGlobal } from "../../../test/render";
import { usePendingUserInputAnswers } from "../../questionAttachments";
import { appAtomRegistry, AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { desktopUpdateStateAtom } from "../../state/desktopUpdate";
import { environmentPresentations } from "../../state/presentation";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { HostUpdateBanner } from "../updates/HostUpdate";
import { SidebarUpdatePill } from "./SidebarUpdatePill";
import type { UpdateEverythingRow } from "./updateEverything.logic";

const mocks = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    version: 0,
    isElectron: true,
    hasUpdates: false,
    rows: [] as ReadonlyArray<UpdateEverythingRow>,
    environments: new Map<string, object>(),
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
vi.mock("../../state/presentation", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../state/presentation")>();
  const { Atom } = await import("effect/reactivity");
  return {
    ...original,
    environmentPresentations: {
      ...original.environmentPresentations,
      presentationsAtom: Atom.make(() => mocks.environments),
    },
  };
});
vi.mock("../../env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../env")>()),
  get isElectron() {
    return mocks.isElectron;
  },
}));
vi.mock("./useUpdateEverything", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    isHostedByThisApp: () => true,
    useUpdateEverything: () => {
      useSyncExternalStore(mocks.subscribe, () => mocks.version);
      return {
        hasUpdates: mocks.hasUpdates,
        summary: "Update everything",
        version: null,
        providerCount: 0,
        rows: mocks.rows,
        machines: [],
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
    environments = new Map(),
    threads = [],
    bridge = {},
  }: {
    isElectron?: boolean;
    hasUpdates?: boolean;
    rows?: ReadonlyArray<UpdateEverythingRow>;
    environments?: typeof mocks.environments;
    threads?: typeof mocks.threads;
    bridge?: Partial<DesktopBridge>;
  } = {},
) {
  mocks.isElectron = isElectron;
  mocks.hasUpdates = hasUpdates;
  mocks.rows = rows;
  mocks.environments = environments;
  mocks.threads = threads;
  const stub = stubGlobal(
    "desktopBridge",
    update && { getUpdateState: async () => update, onUpdateState: () => () => {}, ...bridge },
  );
  // Both outlive a test, and would hand the next one this state.
  appAtomRegistry.refresh(desktopUpdateStateAtom);
  appAtomRegistry.refresh(environmentPresentations.presentationsAtom);
  return stub;
}

describe("SidebarUpdatePill update everything", () => {
  it("checks this app too when it has no update on offer", async () => {
    const upToDate: DesktopUpdateState = {
      ...nightlyUpdate([]),
      status: "up-to-date",
      availableVersion: null,
    };
    const checkForUpdate = vi.fn(async () => ({ checked: true, state: upToDate }));
    using _bridge = setup(upToDate, { hasUpdates: true, bridge: { checkForUpdate } });
    await using screen = await render(
      <AppAtomRegistryProvider>
        <SidebarUpdatePill />
      </AppAtomRegistryProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Update everything" }));

    await expect.element(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(checkForUpdate).toHaveBeenCalledOnce();
  });

  it("avoids an empty 0-machine table and disables Update when only skipped machines remain", async () => {
    using _bridge = setup(null, {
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
    await using screen = await render(
      <AppAtomRegistryProvider>
        <SidebarUpdatePill />
      </AppAtomRegistryProvider>,
    );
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
    using _bridge = setup(disabled, {
      isElectron: true,
      hasUpdates: true,
      bridge: { checkForUpdate },
    });
    await using screen = await render(
      <AppAtomRegistryProvider>
        <SidebarUpdatePill />
      </AppAtomRegistryProvider>,
    );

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
    const environmentId = EnvironmentId.make("this-computer");
    using _bridge = setup(downloaded, {
      bridge: { installUpdate },
      environments: new Map([
        [
          environmentId,
          {
            entry: {
              target: new PrimaryConnectionTarget({
                environmentId,
                label: "This computer",
                httpBaseUrl: "http://localhost:1",
                wsBaseUrl: "ws://localhost:1",
              }),
              profile: Option.none(),
              enabled: true,
            },
            connection: { phase: "connected", error: null, traceId: null },
            serverConfig: { settings: { continueThreadsAfterServerUpdate: false } },
          },
        ],
      ]),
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
      <AppAtomRegistryProvider>
        <SidebarUpdatePill />
        <HostUpdateBanner />
        <ConfirmDialogHost />
      </AppAtomRegistryProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "0.1.1 ready" }));
    const review = page.getByRole("dialog");
    await expect.element(review.getByText("Before updating, back up your data")).toBeVisible();
    await userEvent.click(review.getByRole("button", { name: "Restart & install" }));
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

    await userEvent.click(
      screen
        .getByRole("region", { name: "codeQomposer update" })
        .getByRole("button", { name: "Restart & install" }),
    );
    await userEvent.click(page.getByRole("button", { name: "Restart now" }));
    await vi.waitFor(() => expect(installUpdate).toHaveBeenCalledWith("0.1.1"));
  });
});
