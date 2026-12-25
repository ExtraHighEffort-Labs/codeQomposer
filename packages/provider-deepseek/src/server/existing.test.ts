import { assert, describe, it } from "@effect/vitest";

import {
  isCompatibleAdapterVersion,
  isCompatibleHarnessVersion,
  isGenuineAdapter,
} from "./existing.ts";
import adapterLock from "./adapter-lock.json" with { type: "json" };
import harnessLock from "./harness-lock.json" with { type: "json" };
import { ADAPTER_PACKAGE, HARNESS_PACKAGE, HARNESS_VERSION, PINNED_ADAPTER } from "./release.ts";

describe("existing adapters", () => {
  it.each([
    ["git+https://github.com/ExtraHighEffort-Labs/deepseek-harness-acp.git", true],
    ["https://github.com/ExtraHighEffort/deepseek-harness-acp", true],
    ["git@github.com:ExtraHighEffort-Labs/deepseek-harness-acp.git", true],
    ["https://github.com/someone/deepseek-harness-acp", false],
    ["https://github.com/ExtraHighEffort-Labs/deepseek-harness-acp-fork", false],
    ["https://example.com/github.com/ExtraHighEffort-Labs/deepseek-harness-acp", false],
    [undefined, false],
  ])("from %s: %s", (url, genuine) => {
    const repository = url === undefined ? undefined : { url };
    assert.equal(isGenuineAdapter({ name: ADAPTER_PACKAGE, repository }), genuine);
    assert.equal(isGenuineAdapter({ name: ADAPTER_PACKAGE, repository: url }), genuine);
  });

  it("does not take npm's package of the same name for a newer release", () => {
    assert.isFalse(isCompatibleAdapterVersion("0.1.31"));
    assert.isFalse(isCompatibleAdapterVersion("0.0.103"));
    assert.isTrue(isCompatibleAdapterVersion("0.0.105"));
  });

  it("takes the Harness versions the adapter supports", () => {
    assert.isFalse(isCompatibleHarnessVersion("0.3.0-rc.1"));
    assert.isTrue(isCompatibleHarnessVersion("0.3.0-rc.2"));
    assert.isTrue(isCompatibleHarnessVersion("0.3.4"));
    assert.isFalse(isCompatibleHarnessVersion("0.4.0-rc.1"));
  });
});

describe("lockfiles", () => {
  const packages = (lock: { readonly packages: object }) =>
    Object.entries(
      lock.packages as Readonly<
        Record<string, { version?: string; resolved?: string; integrity?: string }>
      >,
    ).filter(([name]) => name !== "");

  it("pin every package by hash, from npm or the adapter's own file", () => {
    for (const [name, entry] of [...packages(harnessLock), ...packages(adapterLock)]) {
      assert.match(entry.integrity ?? "", /^sha512-/u, name);
      const own = name === `node_modules/${ADAPTER_PACKAGE}`;
      assert.isTrue(
        entry.resolved?.startsWith(own ? "file:" : "https://registry.npmjs.org/"),
        name,
      );
    }
  });

  it("hold the versions the installer names", () => {
    const version = (lock: { readonly packages: object }, name: string) =>
      packages(lock).find(([key]) => key === `node_modules/${name}`)?.[1].version;
    assert.equal(version(harnessLock, HARNESS_PACKAGE), HARNESS_VERSION);
    assert.equal(version(adapterLock, ADAPTER_PACKAGE), PINNED_ADAPTER.version);
  });
});
