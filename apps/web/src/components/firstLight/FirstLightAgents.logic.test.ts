import {
  IsoDateTime,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  resolveFirstLightAgentAction,
  resolveFirstLightAgentDisplay,
  resolveFirstLightAlternative,
  resolveFirstLightKeyboardNextId,
  resolveFirstLightListedProviders,
  resolveFirstLightSelectedId,
} from "./FirstLightAgents.logic";

const CLAUDE_ID = ProviderInstanceId.make("claudeAgent");
const CODEX_ID = ProviderInstanceId.make("codex");
const CURSOR_ID = ProviderInstanceId.make("cursor");

function makeProvider(overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: CLAUDE_ID,
    driver: ProviderDriverKind.make("claudeAgent"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: IsoDateTime.make("2026-01-01T00:00:00.000Z"),
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

function makeSettings(
  providerInstances: ServerSettings["providerInstances"] = {},
): Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides"> & ServerSettings {
  return {
    providerInstances,
    projectSettingsOverrides: {},
  } as ServerSettings;
}

describe("resolveFirstLightListedProviders", () => {
  it("keeps existing row order when statuses change and includes missing primary CLIs", () => {
    const claude = makeProvider({
      instanceId: CLAUDE_ID,
      status: "warning",
      auth: { status: "unauthenticated" },
    });
    const codex = makeProvider({
      instanceId: CODEX_ID,
      driver: ProviderDriverKind.make("codex"),
      installed: false,
      status: "error",
      auth: { status: "unknown" },
    });
    const cursor = makeProvider({
      instanceId: CURSOR_ID,
      driver: ProviderDriverKind.make("cursor"),
      installed: false,
      status: "error",
      auth: { status: "unknown" },
    });

    const first = resolveFirstLightListedProviders({
      found: [claude],
      available: [codex, cursor],
      order: [],
    });
    expect(first.listed.map((p) => p.instanceId)).toEqual([CLAUDE_ID, CODEX_ID]);

    const reordered = resolveFirstLightListedProviders({
      found: [codex, claude],
      available: [cursor],
      order: first.nextOrder,
    });
    expect(reordered.listed.map((p) => p.instanceId)).toEqual([CLAUDE_ID, CODEX_ID]);
  });

  it("falls back to available providers only when no found or installable provider is listed", () => {
    const cursor = makeProvider({
      instanceId: CURSOR_ID,
      driver: ProviderDriverKind.make("cursor"),
      installed: false,
      status: "error",
      auth: { status: "unknown" },
    });
    const result = resolveFirstLightListedProviders({ found: [], available: [cursor], order: [] });
    expect(result.listed.map((p) => p.instanceId)).toEqual([CURSOR_ID]);
  });
});

describe("selection and alternative helpers", () => {
  const items = [
    { instanceId: CLAUDE_ID, status: "signIn" as const },
    { instanceId: CODEX_ID, status: "ready" as const },
    { instanceId: CURSOR_ID, status: "missing" as const },
  ];

  it("keeps a valid requested selection and falls back to the first item", () => {
    expect(resolveFirstLightSelectedId(items, CODEX_ID)).toBe(CODEX_ID);
    expect(resolveFirstLightSelectedId(items, ProviderInstanceId.make("missing"))).toBe(CLAUDE_ID);
    expect(resolveFirstLightSelectedId([], CLAUDE_ID)).toBeNull();
  });

  it("prefers another ready agent, honors explicit null, and never picks the selected agent", () => {
    expect(resolveFirstLightAlternative(items, CLAUDE_ID, undefined)?.instanceId).toBe(CODEX_ID);
    expect(resolveFirstLightAlternative(items, CLAUDE_ID, null)).toBeNull();
    expect(resolveFirstLightAlternative(items, CLAUDE_ID, CLAUDE_ID)).toBeNull();
    expect(resolveFirstLightAlternative(items, CODEX_ID, undefined)?.instanceId).toBe(CLAUDE_ID);
  });
});

describe("resolveFirstLightAgentDisplay", () => {
  it("never exposes an email address in the account nickname or plan", () => {
    const provider = makeProvider({
      instanceId: CLAUDE_ID,
      displayName: "Claude",
      auth: {
        status: "authenticated",
        email: "person@example.com",
        label: "person@example.com",
      },
    });
    const display = resolveFirstLightAgentDisplay(provider, "Claude", [
      {
        instanceId: provider.instanceId,
        driverKind: provider.driver,
        displayName: "Claude",
        snapshot: provider,
      },
    ]);
    expect(display.name).toBe("Claude Code");
    expect(display.shortName).toBe("Claude");
    expect(display.account).not.toContain("@");
  });
});

describe("resolveFirstLightAgentAction", () => {
  const base = {
    settings: makeSettings(),
    managedAllowed: true,
    canOperateTerminal: true,
    canManageProviders: true,
    serverConfigLoaded: true,
    cliTerminalActive: false,
    cliTerminalWaiting: false,
    terminalOpenForThis: false,
    checkingThis: false,
  };

  it("blocks disallowed policy, checking states, and missing permissions accurately", () => {
    expect(
      resolveFirstLightAgentAction({
        ...base,
        provider: makeProvider(),
        managedAllowed: false,
      }),
    ).toMatchObject({ action: "none", actionDisabled: true, blockedReason: "policy" });

    expect(
      resolveFirstLightAgentAction({
        ...base,
        provider: makeProvider({
          installed: false,
          status: "warning",
          auth: { status: "unknown" },
        }),
      }),
    ).toMatchObject({ status: "checking", action: "none", actionDisabled: true });

    expect(
      resolveFirstLightAgentAction({
        ...base,
        provider: makeProvider({ status: "warning", auth: { status: "unauthenticated" } }),
        cliTerminalWaiting: true,
      }),
    ).toMatchObject({ status: "checking", action: "none", actionDisabled: true });

    expect(
      resolveFirstLightAgentAction({
        ...base,
        provider: makeProvider({ status: "warning", auth: { status: "unauthenticated" } }),
        canOperateTerminal: false,
      }),
    ).toMatchObject({
      status: "signIn",
      action: "signIn",
      actionDisabled: true,
      blockedReason: "terminalPermission",
    });

    expect(
      resolveFirstLightAgentAction({
        ...base,
        provider: makeProvider({ enabled: false, status: "disabled" }),
        canManageProviders: false,
      }),
    ).toMatchObject({
      status: "disabled",
      action: "turnOn",
      actionDisabled: true,
      blockedReason: "managePermission",
    });
  });

  it("handles Codex setup, direct existing-CLI fallback without manage scope, and broken/failed CLIs", () => {
    const codexSignIn = makeProvider({
      instanceId: CODEX_ID,
      driver: ProviderDriverKind.make("codex"),
      status: "warning",
      auth: { status: "unauthenticated" },
    });

    expect(resolveFirstLightAgentAction({ ...base, provider: codexSignIn })).toMatchObject({
      status: "signIn",
      action: "setup",
      actionDisabled: false,
    });

    expect(
      resolveFirstLightAgentAction({
        ...base,
        provider: codexSignIn,
        settings: makeSettings({
          [CODEX_ID]: {
            driver: ProviderDriverKind.make("codex"),
            config: { setupMode: "existing" },
          },
        }),
        canManageProviders: false,
        canOperateTerminal: true,
      }),
    ).toMatchObject({
      status: "signIn",
      action: "signIn",
      actionDisabled: false,
      blockedReason: "managePermission",
    });

    expect(
      resolveFirstLightAgentAction({
        ...base,
        provider: codexSignIn,
        canManageProviders: false,
        canOperateTerminal: false,
      }),
    ).toMatchObject({
      action: "setup",
      actionDisabled: true,
      blockedReason: "permissions",
    });

    expect(
      resolveFirstLightAgentAction({
        ...base,
        provider: codexSignIn,
        cliTerminalActive: true,
      }),
    ).toMatchObject({
      status: "signIn",
      action: "signIn",
      actionDisabled: false,
    });

    expect(
      resolveFirstLightAgentAction({
        ...base,
        provider: makeProvider({
          status: "error",
          auth: { status: "unknown" },
          compatibilityAdvisory: {
            status: "broken",
            message: "Upgrade CLI",
            recommendedVersion: null,
            recommendedRange: null,
          },
        }),
      }),
    ).toMatchObject({ status: "outdated", action: "more", actionDisabled: false });

    expect(
      resolveFirstLightAgentAction({
        ...base,
        provider: makeProvider({ status: "error", auth: { status: "unknown" } }),
      }),
    ).toMatchObject({ status: "failed", action: "recheck", actionDisabled: false });
  });
});

describe("resolveFirstLightKeyboardNextId", () => {
  const items = [{ instanceId: CLAUDE_ID }, { instanceId: CODEX_ID }, { instanceId: CURSOR_ID }];

  it("wraps arrows, jumps on Home/End, and ignores unrelated keys", () => {
    expect(resolveFirstLightKeyboardNextId(items, CURSOR_ID, "ArrowDown")).toBe(CLAUDE_ID);
    expect(resolveFirstLightKeyboardNextId(items, CLAUDE_ID, "ArrowUp")).toBe(CURSOR_ID);
    expect(resolveFirstLightKeyboardNextId(items, CODEX_ID, "Home")).toBe(CLAUDE_ID);
    expect(resolveFirstLightKeyboardNextId(items, CLAUDE_ID, "End")).toBe(CURSOR_ID);
    expect(resolveFirstLightKeyboardNextId(items, CLAUDE_ID, "Enter")).toBeNull();
  });
});
