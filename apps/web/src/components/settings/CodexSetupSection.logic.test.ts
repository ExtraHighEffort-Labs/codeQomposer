import type { ProviderAuthState, ProviderInstallState, ServerProvider } from "@t3tools/contracts";
import { desktopProviderAuthReturnUrl } from "@t3tools/shared/providerAuthReturnUrl";
import { describe, expect, it } from "vite-plus/test";

import {
  accountNamed,
  codexSetupReturnUrl,
  conversationPeers,
  createCallbackReceiver,
  expectProviderAuthReturn,
  settleAuthorizationPage,
  settleProviderInstall,
  takeProviderAuthReturn,
} from "./CodexSetupSection.logic";

const install = (overrides: Partial<ProviderInstallState>) =>
  ({
    driver: "codex",
    operationId: "op-1",
    phase: "downloading",
    downloadedBytes: 0,
    totalBytes: null,
    version: "0.2.0",
    installedVersion: "0.1.0",
    canRemove: true,
    message: null,
    ...overrides,
  }) as ProviderInstallState;

const auth = (overrides: Partial<ProviderAuthState>) =>
  ({
    instanceId: "codex",
    phase: "starting",
    flowId: "flow-1",
    authorizationUrl: null,
    expiresAt: null,
    message: null,
    ...overrides,
  }) as ProviderAuthState;

describe("settleProviderInstall", () => {
  it("settles on the started operation's terminal phase", () => {
    const started = install({ operationId: "op-2" });
    expect(
      settleProviderInstall(
        started,
        install({ operationId: "op-2", phase: "succeeded", installedVersion: "0.2.0" }),
      ),
    ).toBe(true);
    expect(settleProviderInstall(started, install({ operationId: "op-2", phase: "failed" }))).toBe(
      false,
    );
    expect(
      settleProviderInstall(started, install({ operationId: "op-2", phase: "cancelled" })),
    ).toBe(false);
  });

  it("settles immediately when start reused an existing runtime", () => {
    expect(settleProviderInstall(install({ operationId: null, phase: "succeeded" }), null)).toBe(
      true,
    );
    expect(
      settleProviderInstall(
        install({ operationId: null, phase: "idle", installedVersion: null }),
        null,
      ),
    ).toBe(false);
  });
});

describe("settleAuthorizationPage", () => {
  it("waits for its own flow to reach the browser step", () => {
    expect(settleAuthorizationPage(null, "flow-1")).toBeUndefined();
    expect(settleAuthorizationPage(auth({ phase: "starting" }), "flow-1")).toBeUndefined();
    expect(
      settleAuthorizationPage(auth({ phase: "waiting", authorizationUrl: "https://a" }), "flow-1"),
    ).toBe("https://a");
    expect(
      settleAuthorizationPage(
        auth({
          phase: "waiting",
          authorizationUrl: "https://a",
          interaction: {
            type: "browser",
            id: "interaction-1",
            url: "https://b",
            requiresConsent: false,
          } as ProviderAuthState["interaction"],
        }),
        "flow-1",
      ),
    ).toBe("https://b");
  });
});

it("builds path-based callback addresses from the desktop hash router", () => {
  const base = "myharness-preview://app/";
  expect(
    codexSetupReturnUrl(
      base + "#/welcome",
      { pathname: "/welcome", searchStr: "", hash: "" },
      "local",
      "work",
    ).href,
  ).toBe(base + "welcome?instanceId=work#agents:local");
  expect(
    codexSetupReturnUrl(
      base + "#/settings/providers?machine=local",
      { pathname: "/settings/providers", searchStr: "?machine=local", hash: "" },
      "local",
      "work",
    ).href,
  ).toBe(base + "settings/providers?machine=local&instanceId=work");
  expect(
    codexSetupReturnUrl("https://app.t3.codes/settings/providers", undefined, "local", "work").href,
  ).toBe("https://app.t3.codes/settings/providers?instanceId=work");
});

describe("createCallbackReceiver", () => {
  it("ignores a listener it cancelled or replaced and listens again after a failure", () => {
    const receiver = createCallbackReceiver();
    receiver.listen("https://auth/one");
    receiver.stop("https://auth/one");
    expect(receiver.settle("https://auth/one")).toBe(false);

    receiver.listen("https://auth/two");
    receiver.listen("https://auth/three");
    expect(receiver.settle("https://auth/two")).toBe(false);
    expect(receiver.isListening("https://auth/three")).toBe(true);
    expect(receiver.settle("https://auth/three")).toBe(true);
    // A retry with the same page must start a new listener, not only reopen the browser.
    expect(receiver.isListening("https://auth/three")).toBe(false);
  });
});

describe("provider sign-in returns", () => {
  const card = "t3code://app/settings/providers?environmentId=laptop&instanceId=work";

  it("follows only the return the open card still expects, once", () => {
    const attempt = new AbortController();
    expectProviderAuthReturn(card + "#unexpected", attempt.signal);
    expect(takeProviderAuthReturn(card)).toBe(true);
    expect(takeProviderAuthReturn(card)).toBe(false);
    attempt.abort();
  });

  it("ignores a return after Cancel, a newer attempt elsewhere, or leaving the card", () => {
    const laptop = new AbortController();
    expectProviderAuthReturn(card, laptop.signal);
    laptop.abort();
    const desktop = new AbortController();
    expectProviderAuthReturn(card.replace("laptop", "desktop"), desktop.signal);
    expect(takeProviderAuthReturn(card)).toBe(false);
    expect(takeProviderAuthReturn(card.replace("laptop", "desktop"))).toBe(true);
    desktop.abort();
  });

  it("keeps a cancelled Welcome return from consuming another account on the same machine", () => {
    const welcome = (instanceId: string) =>
      codexSetupReturnUrl(
        "myharness-preview://app/#/welcome",
        { pathname: "/welcome", searchStr: "", hash: "" },
        "laptop",
        instanceId,
      ).href;
    const personal = welcome("codex");
    const work = welcome("codex_work");
    const active = new AbortController();
    const cancelled = new AbortController();
    expectProviderAuthReturn(personal, active.signal);
    expectProviderAuthReturn(work, cancelled.signal);
    cancelled.abort();

    const take = (href: string) =>
      takeProviderAuthReturn(desktopProviderAuthReturnUrl(href, "myharness-preview:")!.href);
    expect([take(work), take(personal), take(personal)]).toEqual([false, true, false]);
    active.abort();
  });

  it("releases only its own expectation when an attempt ends after its return arrived", () => {
    const first = new AbortController();
    const second = new AbortController();
    expectProviderAuthReturn(card, first.signal);
    expectProviderAuthReturn(card, second.signal);
    expect(takeProviderAuthReturn(card)).toBe(true);
    first.abort();
    expect(takeProviderAuthReturn(card)).toBe(true);
    expect(takeProviderAuthReturn(card)).toBe(false);
    second.abort();
  });

  it("never expects an address the app would not return to", () => {
    const attempt = new AbortController();
    expectProviderAuthReturn("https://example.com/settings/providers", attempt.signal);
    expect(takeProviderAuthReturn("https://example.com/settings/providers")).toBe(false);
    attempt.abort();
  });
});

const provider = (instanceId: string, displayName: string, groupKey?: string) =>
  ({
    instanceId,
    driver: "codex",
    displayName,
    ...(groupKey ? { continuation: { groupKey } } : {}),
  }) as ServerProvider;

it("tells similarly named Codex accounts apart by name and by Codex home", () => {
  const providers = [
    provider("codex", "Codex", "codex:home:/home/me/.codex"),
    provider("codex_work", "ChatGPT - Work", "codex:home:/home/me/.codex"),
    provider("codex_lab", "ChatGPT - Work  2", "codex:home:/srv/lab/.codex"),
  ];
  expect(accountNamed(providers, " chatgpt -  WORK ")?.instanceId).toBe("codex_work");
  expect(accountNamed(providers, "ChatGPT - Work 2")?.instanceId).toBe("codex_lab");
  expect(accountNamed(providers, "ChatGPT - Personal")).toBeNull();
  expect(conversationPeers(providers, "codex_work").map((peer) => peer.instanceId)).toEqual([
    "codex",
  ]);
  expect(conversationPeers(providers, "codex_lab")).toEqual([]);
  expect(conversationPeers([provider("codex_new", "ChatGPT - New")], "codex_new")).toEqual([]);
});
