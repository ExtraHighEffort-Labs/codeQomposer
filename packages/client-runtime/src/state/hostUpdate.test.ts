import {
  type DesktopUpdateState,
  EnvironmentId,
  type ManagedPolicySummary,
  type ServerConfig,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import type { ConnectionCatalogEntry } from "../connection/catalog.ts";
import { PrimaryConnectionTarget } from "../connection/model.ts";
import {
  createHostUpdateAtoms,
  desktopUpdateOffer,
  hostUpdateHighlights,
  type HostUpdateOutcome,
  hostUpdateTitle,
  hostUpdateViewOnlyText,
  THIS_APP,
} from "./hostUpdate.ts";
import type { ServerUpdateState } from "./server.ts";

const studio = EnvironmentId.make("studio-pc");
const attic = EnvironmentId.make("attic-pc");

function updateState(changes: Partial<DesktopUpdateState> = {}): DesktopUpdateState {
  return {
    enabled: true,
    status: "available",
    channel: "latest",
    currentVersion: "0.2.2",
    hostArch: "x64",
    appArch: "x64",
    runningUnderArm64Translation: false,
    availableVersion: "0.2.3",
    downloadedVersion: null,
    releaseNotes: [],
    omittedReleaseCount: 0,
    downloadPercent: null,
    checkedAt: null,
    message: null,
    errorContext: null,
    canRetry: false,
    ...changes,
  };
}

const downloaded = (version = "0.2.3") =>
  updateState({ status: "downloaded", availableVersion: version, downloadedVersion: version });

const entry = (environmentId: EnvironmentId, label: string): ConnectionCatalogEntry => ({
  target: new PrimaryConnectionTarget({
    environmentId,
    label,
    httpBaseUrl: "http://localhost:1",
    wsBaseUrl: "ws://localhost:1",
  }),
  profile: Option.none(),
  enabled: true,
});

/** Two desktop hosts seen from a browser, or from the desktop app that runs `servedByThisApp`. */
function setup({
  thisApp = null,
  servedByThisApp,
  stored = null,
}: {
  thisApp?: DesktopUpdateState | null;
  servedByThisApp?: EnvironmentId;
  stored?: string | null;
} = {}) {
  const registry = AtomRegistry.make();
  const family = <A>(initial: A) =>
    Atom.family((_: EnvironmentId) => Atom.make<A>(initial).pipe(Atom.keepAlive));
  const thisAppAtom = Atom.make(thisApp).pipe(Atom.keepAlive);
  const states = family<DesktopUpdateState | null>(null);
  const allowed = family(true);
  const policies = family<ManagedPolicySummary | undefined>(undefined);
  const serverUpdates = family<ServerUpdateState>({ status: "idle" });
  const storage = { value: stored };
  const atoms = createHostUpdateAtoms({
    thisAppAtom,
    catalogValueAtom: Atom.make({
      isReady: true,
      entries: new Map([
        [studio, entry(studio, "Studio PC")],
        [attic, entry(attic, "Attic PC")],
      ]),
    }),
    serverConfigValueAtom: Atom.family((environmentId: EnvironmentId) =>
      Atom.make((get) => {
        const managedPolicy = get(policies(environmentId));
        return {
          environment: {
            capabilities: { serverSelfUpdate: "desktop-managed", desktopAppUpdate: true },
            platform: { os: "windows", arch: "x64" },
          } as ServerConfig["environment"],
          ...(managedPolicy === undefined ? {} : { managedPolicy }),
        };
      }),
    ),
    desktopUpdateStateAtom: states,
    serverUpdateStateAtom: serverUpdates,
    permissionAtom: allowed,
    updatesWithThisApp: ({ target }) => target.environmentId === servedByThisApp,
    storage: {
      read: () => storage.value,
      write: (value) => {
        storage.value = value;
      },
    },
  });
  registry.mount(atoms.offersAtom);
  registry.mount(atoms.reviewAtom);
  return {
    atoms,
    registry,
    storage,
    thisAppAtom,
    states,
    allowed,
    policies,
    notice: () => registry.get(atoms.noticeAtom),
    review: () => registry.get(atoms.reviewAtom),
    reviewable: () => registry.get(atoms.reviewableAtom),
  };
}

describe("desktopUpdateOffer", () => {
  it.each([
    ["an hourly check while an update is offered", { status: "checking" }, "available"],
    ["a failed download", { errorContext: "download", message: "Offline" }, "available"],
    ["a copy updated by hand", { enabled: false, status: "manual" }, "manual"],
    ["nothing newer", { status: "up-to-date", availableVersion: null }, null],
    ["a failed check", { status: "error", errorContext: "check" }, null],
    ["the version already running", { availableVersion: "0.2.2" }, null],
    ["text in place of a version", { availableVersion: "0.2.3 — run setup.exe" }, null],
  ] as const)("reads %s", (_, changes, phase) => {
    expect(desktopUpdateOffer(updateState(changes))?.phase ?? null).toBe(phase);
  });

  it("keeps another machine's release notes as plain, bounded text", () => {
    const [release] = desktopUpdateOffer(
      updateState({
        releaseNotes: [
          {
            version: "0.2.3",
            items: [
              "One sidebar: Drops the\u202E icon\u0007 rail.",
              "<img src=x onerror=alert(1)> [click](javascript:alert(1))",
              "fix(web): keep the composer on screen",
              "x".repeat(5_000),
            ],
            totalItems: 6,
          },
        ],
      }),
    )!.releases;
    expect(release!.notes.slice(0, 3)).toEqual([
      { title: "One sidebar", text: "Drops the icon rail." },
      { title: null, text: "<img src=x onerror=alert(1)> [click](javascript:alert(1))" },
      { title: null, text: "fix(web): keep the composer on screen" },
    ]);
    expect(release!.notes[3]!.text.length).toBeLessThanOrEqual(600);
    expect(release!.omitted).toBe(2);
  });
});

describe("host update prompts", () => {
  it("hides one version on one machine until a newer one, and keeps it reviewable", () => {
    const { atoms, registry, states, storage, notice, reviewable } = setup();
    registry.set(states(studio), updateState());
    atoms.setSnoozed(registry, notice()!, true);
    expect(notice()).toBeNull();
    expect(reviewable()).toMatchObject({ host: studio, version: "0.2.3", snoozed: true });

    // The same version downloading in the background is not news.
    registry.set(states(studio), downloaded());
    expect(notice()).toBeNull();
    registry.set(states(attic), updateState());
    expect(notice()?.host).toBe(attic);
    registry.set(states(attic), null);

    const reloaded = setup({ stored: storage.value });
    reloaded.registry.set(reloaded.states(studio), updateState());
    expect(reloaded.notice()).toBeNull();

    registry.set(states(studio), updateState({ availableVersion: "0.2.4" }));
    expect(notice()?.version).toBe("0.2.4");
    registry.set(states(studio), updateState());
    atoms.setSnoozed(registry, reviewable()!, false);
    expect(notice()?.version).toBe("0.2.3");
  });

  it("prompts again when the stored choices cannot be read", () => {
    const { registry, states, notice } = setup({ stored: '{"studio-pc":' });
    registry.set(states(studio), updateState());
    expect(notice()?.host).toBe(studio);
  });

  it("offers this app's update once, not again through the server it runs", () => {
    const { atoms, registry, states } = setup({
      thisApp: updateState(),
      servedByThisApp: studio,
    });
    registry.set(states(studio), updateState());
    expect(registry.get(atoms.offersAtom).map(({ host }) => host)).toEqual([THIS_APP]);
  });

  it("tells a view-only client about the update without letting it install", () => {
    const { registry, states, allowed, notice } = setup();
    registry.set(allowed(studio), false);
    registry.set(states(studio), updateState());
    expect(notice()).toMatchObject({ canInstall: false, phase: "available" });
    expect(hostUpdateTitle(notice()!)).toBe("codeQomposer 0.2.3 is available on Studio PC");
    expect(hostUpdateViewOnlyText(notice()!)).toBe(
      "You can’t install it from here. Someone who manages Studio PC can.",
    );
  });

  it("stays quiet where the organization turned updates off", () => {
    const { registry, states, policies, notice } = setup();
    registry.set(states(studio), updateState());
    registry.set(policies(studio), {
      organization: "Lantern",
      limits: { updates: { mode: "off" } },
    } as ManagedPolicySummary);
    expect(notice()).toBeNull();
  });

  it("follows a restart through the lost connection and keeps its failure on the offer", async () => {
    const { atoms, registry, states, notice } = setup();
    registry.set(states(studio), downloaded());
    atoms.setSnoozed(registry, notice()!, true);
    const offer = registry.get(atoms.reviewableAtom)!;
    const install = Promise.withResolvers<HostUpdateOutcome>();
    const perform = vi.fn(() => install.promise);
    const first = atoms.request(registry, offer, "install", perform);
    await expect(atoms.request(registry, offer, "install", perform)).resolves.toBe(false);
    expect(perform).toHaveBeenCalledOnce();

    expect(notice()?.phase).toBe("installing");
    registry.set(states(studio), null);
    expect(notice()).toMatchObject({ host: studio, phase: "installing" });

    registry.set(states(studio), downloaded());
    install.resolve({ status: "failed", message: "The installer did not start." });
    await expect(first).resolves.toBe(false);
    expect(notice()).toMatchObject({
      phase: "downloaded",
      problem: { step: "install", message: "The installer did not start." },
    });
  });

  it("closes a review whose offer went away, and never reopens it for the next one", () => {
    const { atoms, registry, states, notice, review } = setup();
    registry.set(states(studio), updateState());
    atoms.openReview(registry, notice()!);
    expect(review()?.version).toBe("0.2.3");
    registry.set(states(studio), updateState({ status: "error", errorContext: "check" }));
    expect(review()).toBeNull();
    registry.set(states(studio), updateState());
    expect(review()).toBeNull();
    atoms.openReview(registry, notice()!);
    expect(review()?.version).toBe("0.2.3");
  });

  it("sums up the offered release, not an older one", () => {
    const { registry, states, notice } = setup();
    registry.set(
      states(studio),
      updateState({
        releaseNotes: [
          { version: "0.2.3", items: ["**Mobile** Full-screen chats."], totalItems: 1 },
          { version: "0.2.2", items: ["Studio: Desks."], totalItems: 1 },
        ],
      }),
    );
    expect(hostUpdateHighlights(notice()!)).toEqual(["Mobile"]);
  });
});
