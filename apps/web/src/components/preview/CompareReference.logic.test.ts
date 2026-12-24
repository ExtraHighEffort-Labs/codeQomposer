import {
  EnvironmentId,
  RunId,
  ThreadId,
  type PreviewVersion,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  COMPARE_REFERENCE_STORAGE_KEY,
  MAX_STORED_REFERENCES,
  NO_REFERENCES,
  findReference,
  referenceScope,
  rememberReference,
  saveReference,
} from "./CompareReference.logic";

const inn: PreviewVersion = {
  id: "3f1c7f8e-5b1a-4c55-9a77-1f2e3d4c5b01",
  threadId: ThreadId.make("inn"),
  runId: RunId.make("run-1"),
  tabId: "page",
  runtime: "server",
  profileId: null,
  root: "site",
  route: "/rooms",
  port: 5173,
  siteKey: "inn-home",
  version: 1,
  branch: "main",
  checkpoint: null,
  width: 1280,
  height: 800,
  scrollX: 0,
  scrollY: 0,
  createdAt: "2026-12-17T14:14:00.000Z",
};
const inn2: PreviewVersion = {
  ...inn,
  id: "3f1c7f8e-5b1a-4c55-9a77-1f2e3d4c5b02",
  runId: RunId.make("run-2"),
  version: 2,
};
const cafe: PreviewVersion = {
  ...inn,
  id: "3f1c7f8e-5b1a-4c55-9a77-1f2e3d4c5b03",
  siteKey: "cafe-home",
};
const site = [inn2, inn];
const laptop: ScopedThreadRef = {
  environmentId: EnvironmentId.make("laptop"),
  threadId: inn.threadId,
};
const server: ScopedThreadRef = {
  environmentId: EnvironmentId.make("server"),
  threadId: inn.threadId,
};

function stubStorage(
  setItem?: (store: Map<string, string>, key: string, value: string) => void,
): Storage & Disposable {
  const store = new Map<string, string>();
  const storage: Storage = {
    clear: () => store.clear(),
    getItem: (key) => store.get(key) ?? null,
    key: (index) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
    removeItem: (key) => void store.delete(key),
    setItem: (key, value) => (setItem ? setItem(store, key, value) : void store.set(key, value)),
  };
  vi.stubGlobal("window", { localStorage: storage, dispatchEvent: () => true });
  return Object.assign(storage, { [Symbol.dispose]: () => vi.unstubAllGlobals() });
}

const stored = (storage: Storage) =>
  JSON.parse(storage.getItem(COMPARE_REFERENCE_STORAGE_KEY) ?? "[]");

describe("compare reference", () => {
  it("keeps one reference per environment, thread and site, holding ids only", () => {
    using storage = stubStorage();
    const here = referenceScope(laptop, site)!;
    const there = referenceScope(server, site)!;

    expect(saveReference(here, site, inn)).toBe(true);
    expect(stored(storage)).toEqual([
      { environmentId: "laptop", threadId: "inn", siteKey: "inn-home", versionId: inn.id },
    ]);
    expect(findReference(stored(storage), there, site)).toBeNull();
    expect(findReference(stored(storage), referenceScope(laptop, [cafe])!, [cafe])).toBeNull();

    expect(saveReference(there, site, inn2)).toBe(true);
    expect(saveReference(here, site, null)).toBe(true);
    expect(findReference(stored(storage), here, site)).toBeNull();
    expect(findReference(stored(storage), there, site)).toBe(inn2);
  });

  it("refuses a version from elsewhere and reads a pruned one as none", () => {
    using storage = stubStorage();
    const here = referenceScope(laptop, site);

    expect(saveReference(here, site, cafe)).toBe(false);
    expect(saveReference(here, [inn2], inn)).toBe(false);
    expect(saveReference(referenceScope(laptop, []), site, inn)).toBe(false);
    expect(referenceScope({ ...laptop, threadId: ThreadId.make("cafe") }, site)).toBeNull();
    expect(storage.getItem(COMPARE_REFERENCE_STORAGE_KEY)).toBeNull();

    expect(saveReference(here, site, inn)).toBe(true);
    expect(findReference(stored(storage), here!, [inn2])).toBeNull();
  });

  it("reports a refused write and keeps the earlier choice", () => {
    let full = false;
    using storage = stubStorage((store, key, value) => {
      if (full) throw new DOMException("Storage is full.", "QuotaExceededError");
      store.set(key, value);
    });
    using _quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const here = referenceScope(laptop, site)!;

    expect(saveReference(here, site, inn2)).toBe(true);
    full = true;
    expect(saveReference(here, site, inn)).toBe(false);
    expect(saveReference(here, site, null)).toBe(false);
    expect(findReference(stored(storage), here, site)).toBe(inn2);
  });

  it("caps stored references, most recent first", () => {
    const scopes = Array.from({ length: MAX_STORED_REFERENCES + 1 }, (_, index) => ({
      environmentId: "laptop",
      threadId: "inn",
      siteKey: `site-${index}`,
    }));
    const entries = scopes.reduce(
      (list, scope) => rememberReference(list, scope, inn.id),
      NO_REFERENCES,
    );

    expect(entries).toHaveLength(MAX_STORED_REFERENCES);
    expect(entries[0]?.siteKey).toBe(`site-${MAX_STORED_REFERENCES}`);
    expect(entries.some((entry) => entry.siteKey === "site-0")).toBe(false);
    const moved = rememberReference(entries, scopes[1]!, inn2.id);
    expect(moved).toHaveLength(MAX_STORED_REFERENCES);
    expect(moved[0]).toEqual({ ...scopes[1], versionId: inn2.id });
    expect(moved.filter((entry) => entry.siteKey === "site-1")).toHaveLength(1);
  });
});
