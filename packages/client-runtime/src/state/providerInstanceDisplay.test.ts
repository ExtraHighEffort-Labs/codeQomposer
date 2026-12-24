import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { deriveInstanceId } from "../providerInstanceIds.ts";
import {
  providerAccountLabel,
  resolveProviderInstanceDisplayNames,
} from "./providerInstanceDisplay.ts";

const codex = ProviderDriverKind.make("codex");
const claude = ProviderDriverKind.make("claudeAgent");
const opencode = ProviderDriverKind.make("opencode");
const acpRegistry = ProviderDriverKind.make("acpRegistry");
const ollama = ProviderDriverKind.make("ollama");

describe("resolveProviderInstanceDisplayNames", () => {
  const account = (instanceId: string, displayName?: string, email?: string) => ({
    instanceId: ProviderInstanceId.make(instanceId),
    driver: instanceId.startsWith("codex") ? codex : claude,
    displayName,
    auth: { email },
  });

  it.each([
    {
      case: "keeps the names people chose, even alike for two providers",
      accounts: [
        account("claudeAgent", "Claude", "me@example.com"),
        account("claudeAgent_claude_work", "Work", "work@example.com"),
        account("codex", "Work"),
      ],
      names: ["Claude", "Work", "Work"],
    },
    {
      case: "replaces a name that holds a sign-in address",
      accounts: [
        account("claudeAgent", "me@example.com"),
        account("claudeAgent_shop", "Claude (shop@example.com)"),
      ],
      names: ["Claude", "Claude 2"],
    },
    {
      case: "replaces an instance ID made from the address or generated",
      accounts: [
        account("claudeAgent_me_example_com", undefined, "Me@example.com"),
        account("codex_3f2a91c0-5b1c-4d2e-9f00-1234567890ab"),
      ],
      names: ["Claude", "Codex"],
    },
    {
      case: "hides address-derived IDs after sign-out when the email is no longer available",
      accounts: [
        account("codex", "Codex"),
        { ...account("codex_me_example_com"), auth: { status: "unauthenticated" as const } },
        { ...account("codex_work", "Work"), auth: { status: "unauthenticated" as const } },
      ],
      names: ["Codex", "Codex 2", "Work"],
    },
    {
      case: "numbers repeats after the default account and past a name in use",
      accounts: [
        account("claudeAgent_shop", "shop@example.com"),
        account("claudeAgent_claude_2", "claude 2"),
        account("claudeAgent", "me@example.com"),
      ],
      names: ["Claude 3", "claude 2", "Claude"],
    },
  ])("$case", ({ accounts, names }) => {
    expect(resolveProviderInstanceDisplayNames(accounts)).toEqual(names);
  });
});

describe("providerAccountLabel", () => {
  const account = (
    driverKind: ProviderDriverKind,
    displayName: string,
    auth: Partial<ServerProvider["auth"]> = {},
  ) => ({
    instanceId: ProviderInstanceId.make(deriveInstanceId(driverKind, displayName)),
    driverKind,
    displayName,
    snapshot: { auth: { status: "authenticated" as const, ...auth } },
  });
  const signedIn = { email: "me@example.com", label: "Claude Max" };

  it.each([
    ["an unnamed account", account(claude, "Claude", signedIn), "Claude", "Main"],
    ["a named account", account(claude, "Claude Work", signedIn), "Claude", "Work"],
    ["a name without the provider", account(claude, "Personal"), "Claude", "Personal"],
    ["a name in brackets", account(claude, "Claude (Work)"), "Claude", "Work"],
    ["the provider's other name", account(codex, "ChatGPT - Personal"), "Codex", "Personal"],
    ["a name read from the ID", account(claude, "Claude Agent Claude Work"), "Claude", "Work"],
    ["a numbered account", account(claude, "Claude 2", signedIn), "Claude", "Account 2"],
    ["a longer word", account(claude, "Claudette"), "Claude", "Claudette"],
    ["an unknown account", account(opencode, "OpenCode"), "OpenCode", undefined],
    ["a registry agent", account(acpRegistry, "Qoder CLI", signedIn), "Qoder CLI", undefined],
    ["a text generator", account(ollama, "Ollama", signedIn), "Ollama", undefined],
  ])("names %s", (_, entry, provider, nickname) => {
    expect(providerAccountLabel(entry, [entry])).toMatchObject({ provider, nickname });
  });

  it("keeps two accounts apart when their names shorten alike", () => {
    const entries = ["Claude", "Main", "Claude Work", "Work"].map((name) =>
      account(claude, name, signedIn),
    );
    expect(entries.map((entry) => providerAccountLabel(entry, entries).nickname)).toEqual([
      undefined,
      "Main",
      "Claude Work",
      "Work",
    ]);
  });

  it.each([
    ["Claude Max", "Claude Max"],
    ["Cursor API key (me-laptop)", "Cursor API key"],
    ["Team of me@example.com", undefined],
  ])("shows the plan %s as %s", (label, plan) => {
    const entry = account(claude, "Claude", { label });
    expect(providerAccountLabel(entry, [entry]).plan).toBe(plan);
  });
});
