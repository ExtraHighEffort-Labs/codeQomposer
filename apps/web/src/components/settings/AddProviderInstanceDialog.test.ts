import { ProviderInstanceId, type ProviderDriverKind } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  addedProviderConfig,
  chatGptAccountStep,
  duplicateLabelOwner,
  findSavedAdd,
  freeProviderLabel,
  localOpenCodeAccounts,
  resolveRegistrySearchOutcome,
  sameDriverLabels,
} from "./AddProviderInstanceDialog.logic";

describe("new provider account setup", () => {
  it("isolates device login from the host's Codex login and honors an explicit profile", () => {
    const draft = { binaryPath: "/opt/work/codex" };
    const first = addedProviderConfig("codex", draft, "device");
    expect(first).toEqual({
      ...draft,
      setupMode: "existing",
      shadowHomePath: expect.stringMatching(/^~\/\.codex-t3\/.+/),
    });
    expect(addedProviderConfig("codex", draft, "device").shadowHomePath).not.toBe(
      first.shadowHomePath,
    );
    for (const path of [{ homePath: "/work" }, { shadowHomePath: "/personal" }]) {
      expect(addedProviderConfig("codex", path, "device")).toEqual({
        ...path,
        setupMode: "existing",
      });
    }
    expect(addedProviderConfig("codex", draft, "default")).toEqual({
      ...draft,
      setupMode: "existing",
    });
  });

  it("keeps Go secret references for local OpenCode and drops them for a custom server", () => {
    const goApiKey = { provider: "vault", reference: "go" };
    const local = { binaryPath: "/opt/opencode", goApiKey };
    expect(addedProviderConfig("opencode", local, "default")).toEqual(local);
    const remote = { binaryPath: local.binaryPath, serverUrl: "https://example.test" };
    expect(addedProviderConfig("opencode", { ...remote, goApiKey }, "default")).toEqual(remote);
    const accounts = localOpenCodeAccounts({
      work: { driver: "opencode", config: local },
      personal: { driver: "opencode" },
      external: { driver: "opencode", config: remote },
      another: { driver: "codex" },
    });
    expect(accounts.map(([id]) => id)).toEqual(["work", "personal"]);
  });
});

describe("an add the server never answered", () => {
  it("adds only its own ChatGPT account, and asks for the same one again until it is there", () => {
    const first = ProviderInstanceId.make("codex_first");
    const retry = ProviderInstanceId.make("codex_retry");
    // Another client's provider is not in the request, so it cannot be overwritten.
    const create = {
      operation: "create",
      instanceId: first,
      instance: {
        driver: "codex",
        displayName: "ChatGPT - Work",
        enabled: true,
        config: { enabled: true, setupMode: "managed" },
      },
    };
    const others = { codex_elsewhere: { driver: "codex" } };
    expect(chatGptAccountStep(others, null, first, "ChatGPT - Work")).toEqual({ create });
    expect(chatGptAccountStep(others, first, retry, "ChatGPT - Work")).toEqual({ create });
    expect(
      chatGptAccountStep({ ...others, [first]: create.instance }, first, retry, "ChatGPT - Home"),
    ).toEqual({ saved: { instanceId: first, displayName: "ChatGPT - Work" } });
  });

  it("finds the add in the settings only when what is there is what was sent", () => {
    const sent = {
      instanceId: ProviderInstanceId.make("codex_3"),
      instance: {
        driver: "codex" as ProviderDriverKind,
        displayName: "Codex 2",
        enabled: true,
        config: { shadowHomePath: "~/.codex-t3/mine" },
      },
      signIn: "device" as const,
    };
    const rules = { secretFields: [] };
    expect(findSavedAdd({}, [sent], rules)).toBeNull();
    expect(findSavedAdd({ codex_3: sent.instance }, [sent], rules)).toBe(sent);
    // Another window saved something else under this ID and name.
    for (const other of [
      { ...sent.instance, driver: "opencode" },
      { ...sent.instance, displayName: "Someone else's" },
      { ...sent.instance, accentColor: "#ff0000" },
      { ...sent.instance, config: { shadowHomePath: "~/.codex-t3/theirs" } },
      { ...sent.instance, config: { ...sent.instance.config, binaryPath: "/opt/codex" } },
      { ...sent.instance, config: { ...sent.instance.config, homePath: "/work" } },
      { ...sent.instance, environment: [{ name: "A", value: "1", sensitive: false }] },
    ]) {
      expect(findSavedAdd({ codex_3: other }, [sent], rules)).toBeNull();
    }
  });

  it("allows for what the server hides or moves in the add it saved", () => {
    const reference = { provider: "vault", reference: "go" };
    const sent = {
      instanceId: ProviderInstanceId.make("agent"),
      instance: {
        driver: "opencode" as ProviderDriverKind,
        enabled: true,
        config: { serverUrl: "https://one.test", serverPassword: "hunter2", goApiKey: reference },
        environment: [
          { name: "TOKEN", value: "abc", sensitive: true },
          { name: "EMPTY", value: "", sensitive: true },
          { name: "MODE", value: "fast", sensitive: false },
        ],
      },
      signIn: null,
    };
    const [token, empty, mode] = sent.instance.environment;
    const saved = {
      ...sent.instance,
      config: { ...sent.instance.config, serverPassword: "******" },
      environment: [{ ...token!, value: "", valueRedacted: true }, empty!, mode!],
    };
    const rules = { secretFields: ["serverPassword", "goApiKey"] };
    expect(findSavedAdd({ agent: saved }, [sent], rules)).toBe(sent);
    for (const other of [
      { ...saved, config: { ...saved.config, serverUrl: "https://two.test" } },
      { ...saved, config: { ...saved.config, serverPassword: "" } },
      { ...saved, config: { ...saved.config, goApiKey: "******" } },
      { ...saved, environment: [token!, empty!, { ...mode!, value: "slow" }] },
    ]) {
      expect(findSavedAdd({ agent: other }, [sent], rules)).toBeNull();
    }
    // A managed policy lays its own values over the fields it owns.
    const managed = {
      ...saved,
      config: { ...saved.config, serverUrl: "https://policy.test" },
      environment: [...saved.environment, { name: "PROXY", value: "p", sensitive: false }],
    };
    expect(
      findSavedAdd({ agent: managed }, [sent], {
        ...rules,
        locks: {
          configKeys: new Set(["serverUrl"]),
          environmentNames: new Set(["PROXY"]),
          wholeEnvironment: false,
        },
      }),
    ).toBe(sent);
  });
});

describe("telling two agents of one driver apart", () => {
  it("counts an unconfigured default instance and unnamed ones under the driver's name", () => {
    const labels = sameDriverLabels(
      {
        codex_2: { driver: "codex" },
        codex_work: { driver: "codex", displayName: "Work" },
        claude_home: { driver: "claudeAgent", displayName: "Codex" },
      },
      "codex",
      "Codex",
    );
    expect([...labels]).toEqual([
      ["codex_2", "Codex"],
      ["codex_work", "Work"],
      ["codex", "Codex"],
    ]);
  });

  it("does not count a default instance twice once it is configured", () => {
    const labels = sameDriverLabels(
      { codex: { driver: "codex", displayName: "Personal" } },
      "codex",
      "Codex",
    );
    expect([...labels]).toEqual([["codex", "Personal"]]);
  });

  it("names the next agent so it differs from every same-driver name, ignoring case", () => {
    expect(freeProviderLabel("Codex", [])).toBe("Codex");
    expect(freeProviderLabel("Codex", ["codex", "Codex 2"])).toBe("Codex 3");
  });

  it("finds the instance that already shows a name", () => {
    const labels = new Map([
      ["codex", "Codex"],
      ["codex_work", "Work"],
    ]);
    expect(duplicateLabelOwner(labels, " work ")).toEqual({ id: "codex_work", label: "Work" });
    expect(duplicateLabelOwner(labels, "Personal")).toBeNull();
    expect(duplicateLabelOwner(labels, "  ")).toBeNull();
  });
});

describe("registry search outcomes", () => {
  const base = { stopped: false, isPending: false, error: null, resultCount: null, query: "" };

  it("keeps a stopped search stopped when its late answer arrives", () => {
    expect(resolveRegistrySearchOutcome({ ...base, stopped: true, resultCount: 3 })).toEqual({
      kind: "stopped",
    });
  });

  it("tells a failed search apart from one with no matches", () => {
    expect(resolveRegistrySearchOutcome({ ...base, error: "Registry unreachable." })).toEqual({
      kind: "failed",
      message: "Registry unreachable.",
    });
    expect(resolveRegistrySearchOutcome({ ...base, resultCount: 0, query: " kilo " })).toEqual({
      kind: "none",
      query: "kilo",
    });
  });

  it("keeps showing results while a refresh runs", () => {
    expect(resolveRegistrySearchOutcome({ ...base, isPending: true })).toEqual({
      kind: "searching",
    });
    expect(resolveRegistrySearchOutcome({ ...base, isPending: true, resultCount: 2 })).toEqual({
      kind: "results",
      count: 2,
    });
  });
});
