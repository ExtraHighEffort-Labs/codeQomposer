import {
  type ManagedPolicySummary,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  advanceWelcomeArt,
  codexCardProvider,
  codexNeedsSetup,
  groupWelcomeAgents,
  startWelcomeArt,
  welcomeFinish,
  welcomeOffersPairing,
} from "./welcomePage.logic";

function provider(name: string, overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(name.toLowerCase()),
    driver: ProviderDriverKind.make(name.toLowerCase()),
    displayName: name,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-08-23T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

const nameOf = (entry: ServerProvider) => entry.displayName ?? entry.driver;
const names = (entries: ReadonlyArray<ServerProvider>) => entries.map(nameOf);
const allowAll = () => true;

describe("groupWelcomeAgents", () => {
  it("lists agents on the computer by state, then name, and everything else by name", () => {
    const groups = groupWelcomeAgents(
      [
        provider("Zeta", { auth: { status: "unauthenticated" }, status: "error" }),
        provider("Kiro"),
        provider("Pi", { enabled: false, status: "disabled" }),
        provider("Grok", { installed: false, status: "error", auth: { status: "unknown" } }),
        provider("Claude"),
        provider("Cursor", { installed: false, status: "warning", auth: { status: "unknown" } }),
        // Dev servers always have this one ready; it must not count as a set-up agent.
        { ...provider("Replay"), instanceId: ProviderInstanceId.make("devReplay") },
      ],
      undefined,
      nameOf,
      allowAll,
    );

    expect(names(groups.found)).toEqual(["Claude", "Kiro", "Zeta"]);
    // Cursor is still being checked; it stays listed instead of disappearing.
    expect(names(groups.available)).toEqual(["Cursor", "Grok", "Pi", "Replay"]);
    expect(groups.checking).toBe(true);
    expect(groups.readyCount).toBe(2);
  });

  it("puts the first-class agents first in their order, whatever their state", () => {
    const named = (name: string, driver: string, overrides: Partial<ServerProvider> = {}) =>
      provider(name, { driver: ProviderDriverKind.make(driver), ...overrides });
    const groups = groupWelcomeAgents(
      [
        named("Antigravity", "antigravity", { enabled: false, status: "disabled" }),
        // A second Codex account is listed like any other agent; the default instance leads.
        named("Codex_Work", "codex"),
        named("Codex", "codex", {
          instanceId: ProviderInstanceId.make("codex"),
          installed: false,
          status: "error",
          auth: { status: "unknown" },
        }),
        named("ZCode", "zcode", { enabled: false, installed: false, status: "disabled" }),
        named("DeepSeek", "deepseekHarness", { installed: false, status: "error" }),
        named("Claude", "claudeAgent", { instanceId: ProviderInstanceId.make("claudeAgent") }),
        provider("Pi"),
      ],
      undefined,
      nameOf,
      allowAll,
    );

    expect(names(groups.firstClass)).toEqual([
      "Claude",
      "Codex",
      "DeepSeek",
      "ZCode",
      "Antigravity",
    ]);
    expect(names(groups.found)).toEqual(["Codex_Work", "Pi"]);
    expect(groups.readyCount).toBe(3);
  });
});

describe("codexNeedsSetup", () => {
  it("opens the setup card only while Codex is not signed in", () => {
    const setup = (overrides: Partial<ServerProvider>) =>
      codexNeedsSetup(provider("Codex", overrides), undefined);

    expect(setup({ installed: false, status: "error", auth: { status: "unknown" } })).toBe(true);
    expect(setup({ auth: { status: "unauthenticated" } })).toBe(true);
    // A check that timed out can still sign in with ChatGPT.
    expect(setup({ status: "error", auth: { status: "unknown" } })).toBe(true);
    // Signed in from its home files but the binary is gone: Install, not the card.
    expect(setup({ installed: false, status: "error" })).toBe(false);
    // A broken version gets Update on its row.
    expect(
      setup({
        auth: { status: "unauthenticated" },
        compatibilityAdvisory: {
          status: "broken",
          message: null,
          recommendedVersion: null,
          recommendedRange: null,
        },
      }),
    ).toBe(false);
    expect(setup({})).toBe(false);
    const claude = provider("Claude", { auth: { status: "unauthenticated" } });
    expect(codexNeedsSetup(claude, undefined)).toBe(false);
  });
});

describe("codexCardProvider", () => {
  it("keeps the card on Codex's last status while a rebuild drops it, and closes once signed in", () => {
    const signedOut = provider("Codex", { auth: { status: "unauthenticated" } });
    const card = (providers: ReadonlyArray<ServerProvider>, last: ServerProvider | null = null) =>
      codexCardProvider({ providers, instanceId: signedOut.instanceId, last, settings: undefined });

    expect(card([signedOut])).toBe(signedOut);
    // The instance is missing for one update while it is rebuilt.
    expect(card([], signedOut)).toBe(signedOut);
    expect(card([], provider("Other"))).toBeNull();
    expect(card([provider("Codex")])).toBeNull();
    expect(
      codexCardProvider({
        providers: [signedOut],
        instanceId: null,
        last: null,
        settings: undefined,
      }),
    ).toBeNull();
  });
});

describe("welcomeOffersPairing", () => {
  it("allows private pairing without Connect only on the primary computer with access grants", () => {
    const policy = (limits: ManagedPolicySummary["limits"]): ManagedPolicySummary => ({
      organization: "Acme",
      lockedSettings: [],
      ...(limits === undefined ? {} : { limits }),
    });
    const offers = (input: Partial<Parameters<typeof welcomeOffersPairing>[0]>) =>
      welcomeOffersPairing({
        isPrimary: true,
        canReadAccess: true,
        canWriteAccess: true,
        policy: undefined,
        ...input,
      });

    expect(offers({})).toBe(true);
    expect(offers({ policy: policy({ connect: false }) })).toBe(true);
    expect(offers({ canReadAccess: false })).toBe(false);
    expect(offers({ canWriteAccess: false })).toBe(false);
    expect(offers({ policy: policy({ clients: ["desktop"] }) })).toBe(false);
    expect(offers({ isPrimary: false })).toBe(false);
  });
});

it("distinguishes an installed CLI with unknown authentication from a verified ready account", () => {
  for (const driver of ["codex", "claudeAgent"]) {
    const cli = provider(driver, {
      driver: ProviderDriverKind.make(driver),
      auth: { status: "unknown" },
      installed: true,
      status: "ready",
    });
    expect(groupWelcomeAgents([cli], undefined, nameOf, allowAll).readyCount).toBe(0);
  }
});

describe("welcomeFinish", () => {
  const idle = {
    agentReady: true,
    folder: "",
    folderProblem: null,
    selectedCount: 0,
    newCount: 0,
    importing: false,
  } as const;

  it.each([
    [{}, "open", "start", "scratch"],
    [{ selectedCount: 2, newCount: 2 }, "open", "importNew", "import"],
    [{ selectedCount: 2, newCount: 0 }, "open", "importThreads", "import"],
    [{ folder: "/srv/northwind", selectedCount: 2, newCount: 2 }, "open", "open", "folder"],
    [{ agentReady: false }, "skip", "startWithoutAgent", "scratch"],
    [{ agentReady: false, selectedCount: 1, newCount: 1 }, "skip", "startWithoutAgent", "import"],
    [{ agentReady: false, folder: "/srv/northwind" }, "skip", "openWithoutAgent", "folder"],
  ] as const)("offers one action for %o", (overrides, via, label, lands) => {
    const finish = welcomeFinish({ ...idle, ...overrides });
    expect([finish.via, finish.label, finish.lands]).toEqual([via, label, lands]);
    expect(finish.enabled).toBe(true);
    expect(finish.missing).toBe(via === "skip" ? "agent" : null);
  });

  it("holds the action while importing, and while a folder cannot be added on this connection", () => {
    expect(welcomeFinish({ ...idle, importing: true, selectedCount: 1 })).toMatchObject({
      enabled: false,
      busy: "importing",
    });
    expect(
      welcomeFinish({ ...idle, agentReady: false, folder: "/srv/a", folderProblem: "permission" }),
    ).toMatchObject({ enabled: false, blocked: "permission" });
    // Without a folder nothing needs adding, so the same connection can still continue.
    expect(welcomeFinish({ ...idle, folderProblem: "permission" }).enabled).toBe(true);
    // A relative path is explained when Open is pressed, so Open stays available.
    expect(welcomeFinish({ ...idle, folder: "northwind", folderProblem: "relative" }).enabled).toBe(
      true,
    );
  });
});

describe("advanceWelcomeArt", () => {
  const desktop = '["desktop","c:\\\\code\\\\northwind"]';

  it("starts still, even with a workspace and a ready agent", () => {
    expect(startWelcomeArt("ready", desktop)).toMatchObject({ cue: "", cues: 0, mood: "ready" });
  });

  it("plays each cue once: warm on becoming ready, glide for a newly confirmed workspace", () => {
    let art = startWelcomeArt(null, null);
    art = advanceWelcomeArt(art, "ready", null);
    expect(art).toMatchObject({ cue: "warm", cues: 1 });
    // A poll that reports no settled mood keeps the lights on and replays nothing.
    expect(advanceWelcomeArt(art, null, null)).toBe(art);
    art = advanceWelcomeArt(art, null, desktop);
    expect(art).toMatchObject({ cue: "glide", cues: 2 });
    // Clearing and choosing the same folder again does not glide again.
    art = advanceWelcomeArt(art, null, null);
    art = advanceWelcomeArt(art, null, desktop);
    expect(art).toMatchObject({ cue: "", cues: 2 });
  });

  it("holds the cabin on a problem and glides once the hold clears", () => {
    let art = advanceWelcomeArt(startWelcomeArt("quiet", null), "hold", null);
    art = advanceWelcomeArt(art, "hold", desktop);
    expect(art).toMatchObject({ cue: "", cues: 0 });
    art = advanceWelcomeArt(art, "ready", desktop);
    expect(art).toMatchObject({ cue: "glide warm", cues: 1 });
  });
});
