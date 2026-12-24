import { describe, expect, it } from "vite-plus/test";

import { sanitizeAcpStderrExcerpt } from "./stderr.ts";

describe("AcpStderr", () => {
  it("redacts home paths, pairing URLs, and tokens from stderr excerpts", () => {
    const excerpt = sanitizeAcpStderrExcerpt(
      [
        "Invalid project config at /Users/ada/.cursor/cli.json",
        "Authorization: Bearer secret-token-value",
        "Sign in: https://accounts.google.com/o/oauth2/v2/auth?state=oauth-state-value",
        "Visit http://localhost:5733/pair#token=ABCDEF for pairing",
        "key=sk-abcdefghijklmnopqrstuv",
      ].join("\n"),
      "/home/server",
      { HOME: "/Users/ada" },
    );

    expect(excerpt).toContain("Invalid project config at ~/.cursor/cli.json");
    expect(excerpt).toContain("Bearer [redacted]");
    expect(excerpt).toContain("[pairing-url]");
    expect(excerpt).toContain("[redacted]");
    expect(excerpt).not.toContain("secret-token-value");
    expect(excerpt).not.toContain("ABCDEF");
    expect(excerpt).toContain("[sign-in-url]");
    expect(excerpt).not.toContain("oauth-state-value");
    expect(excerpt).not.toContain("sk-abcdefghijklmnopqrstuv");
  });

  it("redacts hyphenated OpenAI project keys and header credentials", () => {
    const excerpt = sanitizeAcpStderrExcerpt(
      [
        "openai=sk-proj-abcdefghijklmnopqrstuvwxyz012345",
        "svc=sk-svcacct-abcdefghijklmnopqrstuvwxyz012345",
        "anthropic=sk-ant-api03-abcdefghijklmnopqrstuvwxyz012345",
        "Authorization: Basic dXNlcjpwYXNz",
        "x-api-key: ant-api-key-value",
        "gh=gho_abcdefghijklmnopqrstuvwxyz012345",
        "pat=github_pat_abcdefghijklmnopqrstuvwxyz012345",
      ].join("\n"),
      "/Users/ada",
      {},
    );

    expect(excerpt).toContain("[redacted]");
    expect(excerpt).toContain("Authorization: Basic [redacted]");
    expect(excerpt).toContain("x-api-key: [redacted]");
    expect(excerpt).not.toContain("sk-proj-");
    expect(excerpt).not.toContain("sk-svcacct-");
    expect(excerpt).not.toContain("sk-ant-api03-");
    expect(excerpt).not.toContain("abcdefghijklmnopqrstuvwxyz012345");
    expect(excerpt).not.toContain("dXNlcjpwYXNz");
    expect(excerpt).not.toContain("ant-api-key-value");
  });

  it("redacts the whole key when its body contains underscores", () => {
    const excerpt = sanitizeAcpStderrExcerpt(
      [
        "anthropic=sk-ant-api03-AbCdEf_GhIjKlMnOpQr-StUvWx_yz0123456789-AA",
        "openai=sk-proj-AbCdEfGhIj_KlMnOpQrStUv-WxYz_0123456789",
      ].join("\n"),
      "/Users/ada",
      {},
    );

    expect(excerpt).toBe("anthropic=[redacted]\nopenai=[redacted]");
  });

  it.each([
    [
      "the home folder however it is spelled",
      "C:/Users/Ada Lovelace/a file:///C:/Users/Ada%20Lovelace/b c:\\Users\\Ada Lovelace\\c",
      "~/a file:///~/b ~\\c",
    ],
    [
      "another account's home folder",
      "/home/grace/.config and /c/Users/grace/x \\\\wsl$\\Ubuntu\\home\\grace\\y /var/home/grace/z",
      "~/.config and ~/x ~\\y ~/z",
    ],
    [
      "device codes",
      "First copy your one-time code: 1A2B-3C4D, or enter the code E4XWS9JZB to authenticate. Your code is 482913. Use this code:\n\n  QWERTYUI",
      "First copy your one-time code: [code], or enter the code [code] to authenticate. Your code is [code]. Use this code:\n\n  [code]",
    ],
    [
      "what a sign-in link carries",
      "Open https://ada:pass@example.com/device?user_code=ABCDEFGH&x=1 to continue",
      "Open https://example.com/device to continue",
    ],
    [
      "assigned secrets",
      `ACCESS_TOKEN=abc123def456 {"api_key": "zyx987wvu"} client_secret: s3cr3t-value`,
      `ACCESS_TOKEN=[redacted] {"api_key": "[redacted]"} client_secret: [redacted]`,
    ],
    [
      "assigned secrets made of letters only",
      `password=hunterhunter token: "abcdefghijkl" {\\"apiKey\\": \\"abcdefgh ijkl\\"} password: hunter was refused`,
      `password=[redacted] token: "[redacted]" {\\"apiKey\\": \\"[redacted]\\"} password: [redacted] was refused`,
    ],
    [
      "keys an agent repeats back",
      "Invalid API key: 8f0c3d1e2f. Incorrect API key provided: abcd****wxyz. Your token is a1b2c3d4e5",
      "Invalid API key: [redacted]. Incorrect API key provided: [redacted]. Your token is [redacted]",
    ],
    [
      "keys by their shape alone",
      "ya29.a0AfB_byC1234567890 1//0gABCDEF1234567890-abc glpat-ABCDEF1234567890 AKIAIOSFODNN7EXAMPLE 8f0c3d1e2f4a5b6c7d8e 123e4567-e89b-12d3-a456-426614174000",
      "[redacted] [redacted] [redacted] [redacted] [redacted] [redacted]",
    ],
    [
      "a login in any kind of address",
      "socks5://ada:hunter2@proxy.corp:1080 postgres://admin:p@ss@db.local:5432/app https://ada:pass@example.com/a",
      "socks5://proxy.corp:1080 postgres://db.local:5432/app https://example.com/a",
    ],
    [
      "secrets on a command line",
      "Command failed: fx serve --token hunter2abc --api-key=k3y --password hunterhunter --client-secret \"two words\" [ '--auth-token', 'abcdefgh' ]",
      "Command failed: fx serve --token [redacted] --api-key=[redacted] --password [redacted] --client-secret \"[redacted]\" [ '--auth-token', '[redacted]' ]",
    ],
    [
      "web tokens",
      "sent eyJhbGciOiJub25l.eyJzdWIiOiJhZGEi.c2lnbmF0dXJl to the server",
      "sent [redacted] to the server",
    ],
  ])("redacts %s", (_name, text, expected) => {
    expect(
      sanitizeAcpStderrExcerpt(text, "/home/server", { USERPROFILE: "C:\\Users\\Ada Lovelace" }),
    ).toBe(expected);
  });

  it.each([
    "GitHub credential authority error: GitHub CLI could not provide a token for the selected account",
    "Unexpected token: identifier at https://example.com/home/help",
    "Could not refresh the access token: connection refused. The API key is malformed.",
    "Failed to exchange token: invalid_grant. Error refreshing token: ECONNREFUSED",
    "Missing API key: GEMINI_API_KEY. Create an API key: https://example.com/apikey",
    "Failed to exchange token: access_denied. Refreshing the token: EAI_AGAIN",
    "Failed to read client secret: permission denied. Could not load the secret: file not found",
    "Pass --token to sign in, or --api-key <key>. --token option is required with --max-tokens 100000",
    "Enter the code shown in your browser. The agent stopped with exit code 3221225477",
    "Model claude-sonnet-4-20250514 is not available for node-v26.13.1-win-x64",
  ])("keeps the reason an agent gives: %s", (reason) => {
    expect(sanitizeAcpStderrExcerpt(reason, "/home/server", {})).toBe(reason);
  });
});
