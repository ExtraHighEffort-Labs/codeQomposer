import {
  SourceControlProviderKind,
  type SourceControlProviderAuth,
  type SourceControlProviderDiscoveryItem,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import {
  hasSavedCredential,
  hintParts,
  signedOutReason,
  splitHosts,
  toolVersion,
} from "./SourceControlSettings.logic";

function host(
  kind: string,
  status: "available" | "missing",
  auth: "authenticated" | "unauthenticated" | "unknown",
): SourceControlProviderDiscoveryItem {
  return {
    kind: SourceControlProviderKind.make(kind),
    label: kind,
    status,
    version: Option.none(),
    installHint: "hint",
    detail: Option.none(),
    auth: { status: auth, account: Option.none(), host: Option.none(), detail: Option.none() },
  };
}

describe("splitHosts", () => {
  it("puts ready hosts first, then those in use, then the rest in the server's order", () => {
    const items = [
      host("github", "available", "unauthenticated"),
      host("cursor-origin", "missing", "unknown"),
      host("gitlab", "available", "authenticated"),
      host("bitbucket", "available", "unauthenticated"),
      host("azure-devops", "missing", "unknown"),
    ];
    expect(splitHosts(items, { [SourceControlProviderKind.make("azure-devops")]: true })).toEqual({
      first: ["gitlab", "github", "azure-devops"],
      others: ["cursor-origin", "bitbucket"],
    });
  });
});

const parts = (hint: string, accounts?: ReadonlyArray<string>) =>
  hintParts(hint, accounts).map(({ kind, value }) => ({ kind, value }));

describe("hintParts", () => {
  it("separates commands and addresses from the words around them", () => {
    expect(
      parts("Install Jujutsu with `brew install jj` or from https://github.com/jj-vcs/jj."),
    ).toEqual([
      { kind: "text", value: "Install Jujutsu with " },
      { kind: "command", value: "brew install jj" },
      { kind: "text", value: " or from " },
      { kind: "link", value: "https://github.com/jj-vcs/jj" },
      { kind: "text", value: "." },
    ]);
    // An address inside a command is part of the command.
    expect(parts("`curl -fsSL https://example.com/install.sh | sh`")).toEqual([
      { kind: "command", value: "curl -fsSL https://example.com/install.sh | sh" },
    ]);
    expect(parts("Add a token.")).toEqual([{ kind: "text", value: "Add a token." }]);
    // Settings hides account names, so a hint must not spell them out.
    expect(parts("Now new-me, gh has me.", ["me", "new-me"])).toEqual([
      { kind: "text", value: "Now " },
      { kind: "account", value: "new-me" },
      { kind: "text", value: ", gh has " },
      { kind: "account", value: "me" },
      { kind: "text", value: "." },
    ]);
  });
});

describe("toolVersion", () => {
  it("drops the tool's own name and keeps what it cannot read", () => {
    expect(toolVersion("git version 2.56.0.windows.2")).toBe("2.56.0.windows.2");
    expect(toolVersion("gh version 2.96.0 (2026-07-02)")).toBe("2.96.0 (2026-07-02)");
    expect(toolVersion("unknown build")).toBe("unknown build");
  });
});

describe("hasSavedCredential", () => {
  it("counts tokens, sign-ins and secret references, not account choices or cleared values", () => {
    expect(hasSavedCredential(undefined)).toBe(false);
    expect(hasSavedCredential({ hosts: { "github.com": { account: "work" } } })).toBe(false);
    expect(hasSavedCredential({ tokens: { "github.com": "" }, signIns: {} })).toBe(false);
    expect(hasSavedCredential({ tokens: { "github.com": "redacted" } })).toBe(true);
    expect(hasSavedCredential({ token: { provider: "vault", reference: "op://a/b" } })).toBe(true);
  });
});

describe("signedOutReason", () => {
  const signedOut = (
    host: string,
    detail: string | null,
    accounts: ReadonlyArray<{ readonly host: string; readonly authenticated: boolean }>,
  ): SourceControlProviderAuth => ({
    status: "unauthenticated",
    account: Option.none(),
    host: Option.some(host),
    detail: Option.fromNullOr(detail),
    accounts: accounts.map((entry) => ({ ...entry, account: "work", active: true })),
  });
  const nothingSaved = { credential: false, hosts: {} };
  const keyring = { host: "github.com", authenticated: true };

  it("shows why a token was refused when nothing is switched off", () => {
    const refused = signedOut("github.com", "GitHub refused the token in GH_TOKEN.", [keyring]);
    expect(signedOutReason(refused, nothingSaved)).toBe("credential");
    // Another host that is off says nothing about the one that refused.
    const otherHostOff = {
      credential: false,
      hosts: { "github.example.com": { enabled: false } },
    };
    expect(
      signedOutReason(
        signedOut("github.com", "GitHub refused the token in GH_TOKEN.", [
          { host: "github.example.com", authenticated: true },
        ]),
        otherHostOff,
      ),
    ).toBe("credential");
  });

  it("sends a person to the switches only when the host they signed in to is off", () => {
    const off = signedOut("github.com", "Every GitHub host gh is signed in to is turned off.", [
      keyring,
    ]);
    const saved = { hosts: { "github.com": { enabled: false } } };
    expect(signedOutReason(off, { ...saved, credential: false })).toBe("hosts-off");
    expect(signedOutReason(off, { ...saved, credential: true })).toBe("hosts-off");
  });

  it("gives what a saved token got before advice on how to sign in", () => {
    const refused = signedOut("github.com", "GitHub refused the token saved in Settings.", []);
    expect(signedOutReason(refused, { credential: true, hosts: {} })).toBe("credential");
    expect(signedOutReason(refused, nothingSaved)).toBe("sign-in");
  });
});
