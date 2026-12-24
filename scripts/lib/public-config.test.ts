// oxlint-disable effecttsgo/node-builtin-import -- Tests exercise root env file precedence directly.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { loadRepoEnv, resolveHostedAppConfig } from "./public-config.ts";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

describe("loadRepoEnv", () => {
  it("applies process, root local, and root precedence in that order", () => {
    const repoRoot = makeTemporaryDirectory();
    NodeFS.writeFileSync(
      NodePath.join(repoRoot, ".env"),
      "T3CODE_CLERK_PUBLISHABLE_KEY=pk_root\nT3CODE_CLERK_JWT_TEMPLATE=template_root\nT3CODE_CLERK_CLI_OAUTH_CLIENT_ID=oauth_root\nT3CODE_RELAY_URL=https://root.example.test\n",
    );
    NodeFS.writeFileSync(
      NodePath.join(repoRoot, ".env.local"),
      "T3CODE_CLERK_PUBLISHABLE_KEY=pk_local\nT3CODE_CLERK_JWT_TEMPLATE=template_local\nT3CODE_CLERK_CLI_OAUTH_CLIENT_ID=oauth_local\nT3CODE_RELAY_URL=https://local.example.test\n",
    );

    expect(loadRepoEnv({ baseEnv: {}, repoRoot }).T3CODE_RELAY_URL).toBe(
      "https://local.example.test",
    );
    expect(
      loadRepoEnv({
        baseEnv: {
          T3CODE_CLERK_PUBLISHABLE_KEY: "pk_ci",
          T3CODE_CLERK_JWT_TEMPLATE: "template_ci",
          T3CODE_CLERK_CLI_OAUTH_CLIENT_ID: "oauth_ci",
          T3CODE_RELAY_URL: "https://ci.example.test",
        },
        repoRoot,
      }),
    ).toMatchObject({
      T3CODE_CLERK_PUBLISHABLE_KEY: "pk_ci",
      T3CODE_CLERK_CLI_OAUTH_CLIENT_ID: "oauth_ci",
      VITE_CLERK_PUBLISHABLE_KEY: "pk_ci",
      EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_ci",
      T3CODE_CLERK_JWT_TEMPLATE: "template_ci",
      VITE_CLERK_JWT_TEMPLATE: "template_ci",
      EXPO_PUBLIC_CLERK_JWT_TEMPLATE: "template_ci",
      T3CODE_RELAY_URL: "https://ci.example.test",
      VITE_T3CODE_RELAY_URL: "https://ci.example.test",
    });
    const preview = loadRepoEnv({
      baseEnv: { APP_VERSION: "0.1.11-myharness-preview.23", T3CODE_RELAY_URL: "https://ci.test" },
      repoRoot,
    });
    expect(Object.keys(preview).filter((key) => /CLERK|RELAY/.test(key))).toEqual([]);
    expect(preview.APP_VERSION).toBe("0.1.11-myharness-preview.23");
    const release = loadRepoEnv({
      baseEnv: { APP_VERSION: "0.0.1-myharness-a", T3CODE_RELAY_URL: "https://ci.test" },
      repoRoot,
    });
    expect(Object.keys(release).filter((key) => /CLERK|RELAY/.test(key))).toEqual([]);
  });

  it("keeps a preview build local when hosted app values are inherited", () => {
    const repoRoot = makeTemporaryDirectory();
    NodeFS.writeFileSync(
      NodePath.join(repoRoot, ".env"),
      "VITE_HOSTED_APP_URL=https://app.example.test\nT3CODE_HOSTED_APP_URL=https://app.example.test\n",
    );
    const inherited = {
      VITE_HOSTED_APP_CHANNEL: "latest",
      VERCEL_ENV: "production",
      VERCEL_PROJECT_PRODUCTION_URL: "prod.example.test",
      VERCEL_URL: "branch.example.test",
      VERCEL_GIT_COMMIT_SHA: "abc123",
    };

    const hosted = loadRepoEnv({ baseEnv: inherited, repoRoot });
    expect(resolveHostedAppConfig(hosted)).toEqual({
      channel: "latest",
      url: "https://app.example.test",
    });
    expect(resolveHostedAppConfig(inherited)).toEqual({
      channel: "latest",
      url: "https://prod.example.test",
    });

    const preview = loadRepoEnv({
      baseEnv: { ...inherited, APP_VERSION: "0.1.11-myharness-preview.24" },
      repoRoot,
    });
    expect(resolveHostedAppConfig(preview)).toEqual({ channel: "", url: undefined });
    expect(
      Object.keys(preview).filter((key) => /HOSTED_APP|^VERCEL_(ENV|URL|PROJECT)/.test(key)),
    ).toEqual([]);
    // Unrelated deployment values are not hosted configuration and stay available.
    expect(preview.VERCEL_GIT_COMMIT_SHA).toBe("abc123");
  });
});

function makeTemporaryDirectory() {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3code-public-config-"));
  temporaryDirectories.push(directory);
  return directory;
}
