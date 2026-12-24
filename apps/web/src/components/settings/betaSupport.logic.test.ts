import { ProviderDriverKind } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { supportSnapshot } from "./betaSupport.logic";

it("keeps a failed probe useful without copying user-controlled diagnostic text", () => {
  const secret = "FAKE_SENTINEL_DO_NOT_EXPORT";
  const failed = {
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    status: "error",
    auth: {
      status: "unknown",
      email: secret,
      label: secret,
      endpoint: "https://example.invalid/" + secret,
    },
    message: "Bearer " + secret,
    instanceId: secret,
    displayName: secret,
    models: [secret],
    log: secret,
    prompt: secret,
    source: secret,
  } as const;
  const snapshot = supportSnapshot("0.1.11-myharness-preview.22", "abc12345", [
    failed,
    { ...failed, driver: ProviderDriverKind.make("custom-secret-driver"), installed: false },
  ]);
  expect(snapshot.agents).toEqual([
    { agent: "codex", status: "probe_failed" },
    { agent: "other", status: "cli_missing" },
  ]);
  expect(JSON.stringify(snapshot)).not.toMatch(/FAKE_|example.invalid|custom-secret-driver/);
  expect(supportSnapshot("0.0.1-myharness-a", "abc12345", undefined).version).toBe(
    "0.0.1-myharness-a",
  );
  // A source build's number is upstream T3 Code's, never a codeQomposer version.
  expect(supportSnapshot("0.1.17", "abc12345", undefined).version).toBe("based on T3 Code 0.1.17");
  expect(supportSnapshot(secret, secret, undefined)).toMatchObject({
    version: "unknown",
    build: "unknown",
    agentStatus: "unavailable",
  });
});
