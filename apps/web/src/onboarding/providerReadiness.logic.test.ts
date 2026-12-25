import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  getOnboardingProviderState,
  resolveOnboardingProviderLoginCommand,
  welcomeAgentStatus,
} from "./providerReadiness.logic";

const readyCodex: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "unknown" },
  checkedAt: "2026-08-23T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
};

describe("getOnboardingProviderState", () => {
  it("treats authenticated providers as ready only when their provider status is ready", () => {
    expect(getOnboardingProviderState({ ...readyCodex, auth: { status: "authenticated" } })).toBe(
      "ready",
    );
    expect(
      getOnboardingProviderState({
        ...readyCodex,
        auth: { status: "authenticated" },
        status: "error",
      }),
    ).toBe("attention");
    expect(
      getOnboardingProviderState({
        ...readyCodex,
        auth: { status: "authenticated" },
        status: "warning",
      }),
    ).toBe("attention");
  });

  it("offers sign-in only when the server reports an authentication failure", () => {
    expect(
      getOnboardingProviderState({
        ...readyCodex,
        status: "error",
        auth: { status: "unauthenticated" },
      }),
    ).toBe("signIn");
    expect(getOnboardingProviderState({ ...readyCodex, status: "error" })).toBe("attention");
    expect(getOnboardingProviderState({ ...readyCodex, status: "warning" })).toBe("attention");
  });

  it("offers installation only when an enabled provider is missing", () => {
    expect(getOnboardingProviderState({ ...readyCodex, installed: false, status: "error" })).toBe(
      "install",
    );
  });
});

describe("resolveOnboardingProviderLoginCommand", () => {
  it("prepares Muse login for the selected instance without submitting terminal input", () => {
    const muse = {
      ...readyCodex,
      driver: ProviderDriverKind.make("muse"),
      instanceId: ProviderInstanceId.make("muse_work"),
    };
    const command = (binaryPath: string) =>
      resolveOnboardingProviderLoginCommand(
        muse,
        {
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: { [muse.instanceId]: { driver: muse.driver, config: { binaryPath } } },
        },
        "windows",
      );
    expect(command("C:\\Work's Tools\\muse.exe")).toBe("& 'C:\\Work''s Tools\\muse.exe' login");
    expect(command("muse.exe\r\nother")).not.toMatch(/[\r\n]/);
    expect(resolveOnboardingProviderLoginCommand(muse, DEFAULT_SERVER_SETTINGS, "linux")).toBe(
      "muse login",
    );
  });

  it("uses device auth on the selected Codex CLI without a localhost callback", () => {
    const provider = { ...readyCodex, instanceId: ProviderInstanceId.make("codex_work") };

    expect(
      resolveOnboardingProviderLoginCommand(
        provider,
        {
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: {
            [provider.instanceId]: {
              driver: provider.driver,
              config: { binaryPath: "/opt/codex-work/bin/codex" },
            },
          },
        },
        "linux",
      ),
    ).toBe("/opt/codex-work/bin/codex login --device-auth");
  });

  it("quotes a Codex path with spaces for PowerShell", () => {
    expect(
      resolveOnboardingProviderLoginCommand(
        readyCodex,
        {
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: {
            [ProviderInstanceId.make("codex")]: {
              driver: ProviderDriverKind.make("codex"),
              config: {
                binaryPath: "C:\\Program Files\\Codex & Tools\\codex.exe",
              },
            },
          },
        },
        "windows",
      ),
    ).toBe("& 'C:\\Program Files\\Codex & Tools\\codex.exe' login --device-auth");
  });

  it("resolves the Windows login CLI as an application even when npm also installed a PowerShell script", () => {
    const claude = {
      ...readyCodex,
      driver: ProviderDriverKind.make("claudeAgent"),
      instanceId: ProviderInstanceId.make("claude"),
    };
    expect(resolveOnboardingProviderLoginCommand(claude, DEFAULT_SERVER_SETTINGS, "windows")).toBe(
      'powershell.exe -NoProfile -Command "& (Get-Command claude -CommandType Application -TotalCount 1) auth login"',
    );
    expect(
      resolveOnboardingProviderLoginCommand(readyCodex, DEFAULT_SERVER_SETTINGS, "windows"),
    ).toBe(
      'powershell.exe -NoProfile -Command "& (Get-Command codex -CommandType Application -TotalCount 1) login --device-auth"',
    );
    expect(resolveOnboardingProviderLoginCommand(claude, DEFAULT_SERVER_SETTINGS, "darwin")).toBe(
      "claude auth login",
    );
    expect(
      resolveOnboardingProviderLoginCommand(
        claude,
        {
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: {
            [claude.instanceId]: {
              driver: claude.driver,
              config: { binaryPath: "C:\\My CLI\\claude.cmd" },
            },
          },
        },
        "windows",
      ),
    ).toBe("& 'C:\\My CLI\\claude.cmd' auth login");
  });
});

describe("welcomeAgentStatus", () => {
  it("tells a failed read, an unsupported agent and an outdated CLI apart from a missing one", () => {
    const installed = { ...readyCodex, auth: { status: "authenticated" as const } };
    const missing = { ...installed, installed: false };
    expect(welcomeAgentStatus(missing, "install")).toBe("missing");
    expect(welcomeAgentStatus(missing, "install", "installing")).toBe("installing");
    // The next step's status wins once the program is there, and so does one that can't run here.
    expect(welcomeAgentStatus(installed, "signIn", "installing")).toBe("signIn");
    expect(
      welcomeAgentStatus({ ...missing, availability: "unavailable" }, "attention", "installing"),
    ).toBe("unsupported");
    expect(welcomeAgentStatus({ ...installed, status: "error" }, "attention")).toBe("failed");
    expect(
      welcomeAgentStatus(
        { ...installed, availability: "unavailable", status: "error" },
        "attention",
      ),
    ).toBe("unsupported");
    expect(
      welcomeAgentStatus(
        {
          ...installed,
          compatibilityAdvisory: {
            status: "broken",
            message: "Update Codex.",
            recommendedVersion: "2.0.0",
            recommendedRange: null,
          },
        },
        "attention",
      ),
    ).toBe("outdated");
    expect(welcomeAgentStatus({ ...installed, status: "warning" }, "attention")).toBe("attention");
    expect(welcomeAgentStatus(installed, "signIn")).toBe("signIn");
    expect(welcomeAgentStatus(installed, "disabled")).toBe("disabled");
  });
});
