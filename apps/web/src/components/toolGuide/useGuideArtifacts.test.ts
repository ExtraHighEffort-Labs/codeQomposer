import { EnvironmentId, ThreadId, TurnItemId, type ScopedThreadRef } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  executeAtomQuery: vi.fn(),
  readPreparedConnection: vi.fn(),
  createUrl: vi.fn((target: unknown) => ({ tag: "asset-url", target })),
  previewImage: vi.fn((target: unknown) => ({ tag: "preview-image", target })),
}));

vi.mock(import("@t3tools/client-runtime/state/runtime"), async (importOriginal) => ({
  ...(await importOriginal()),
  executeAtomQuery: mocks.executeAtomQuery,
}));
vi.mock(import("../preview/usePreviewVersions"), () => ({ usePreviewVersions: vi.fn() }) as never);
vi.mock(import("~/rpc/atomRegistry"), () => ({ appAtomRegistry: { tag: "registry" } }) as never);
vi.mock(
  import("~/state/assets"),
  () =>
    ({
      assetEnvironment: { createUrl: mocks.createUrl },
    }) as never,
);
vi.mock(
  import("~/state/previewVersions"),
  () =>
    ({
      previewVersionEnvironment: { image: mocks.previewImage },
    }) as never,
);
vi.mock(
  import("~/state/session"),
  () =>
    ({
      readPreparedConnection: mocks.readPreparedConnection,
    }) as never,
);

import type { GuideArtifact } from "./guide";
import { readGuideArtifact } from "./useGuideArtifacts";
import { formatToolImageArtifactId } from "./useGuideArtifacts.logic";

const REF: ScopedThreadRef = {
  environmentId: EnvironmentId.make("env-remote"),
  threadId: ThreadId.make("thread-1"),
};

function setup() {
  mocks.executeAtomQuery.mockReset();
  mocks.readPreparedConnection.mockReset();
  mocks.createUrl.mockClear();
  mocks.previewImage.mockClear();
  mocks.readPreparedConnection.mockReturnValue({ httpBaseUrl: "https://remote.example:3773" });
}

function makeArtifact(overrides: Partial<GuideArtifact>): GuideArtifact {
  return {
    id: "artifact-1",
    group: "preview:test",
    version: 1,
    title: "Test",
    kind: "preview",
    mime: "text/html",
    at: "2026-12-18T17:14:00Z",
    author: "Claude Work",
    runId: null,
    attachmentId: null,
    previewId: null,
    text: null,
    bytes: null,
    ...overrides,
  };
}

describe("readGuideArtifact", () => {
  it("reads exact attachment bytes and meaningful MIME in the target environment without redirects", async () => {
    setup();
    const raw = new Uint8Array([0x3c, 0x68, 0x31, 0x3e, 0x48, 0x69, 0x3c, 0x2f, 0x68, 0x31, 0x3e]);
    mocks.executeAtomQuery.mockResolvedValueOnce({
      _tag: "Success",
      value: { relativeUrl: "/api/assets/tok123/page.html", expiresAt: 1 },
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(raw, {
        status: 200,
        headers: { "content-type": "application/octet-stream" },
      }),
    );
    try {
      const blob = await readGuideArtifact(
        REF,
        makeArtifact({ id: "html:att-1", attachmentId: "att-1", mime: "text/html" }),
      );
      expect(mocks.createUrl).toHaveBeenCalledWith({
        environmentId: REF.environmentId,
        input: {
          resource: {
            _tag: "attachment",
            attachmentId: "att-1",
            disposition: "attachment",
            mimeType: "text/html",
          },
        },
      });
      expect(fetchSpy).toHaveBeenCalledWith(
        "https://remote.example:3773/api/assets/tok123/page.html",
        expect.objectContaining({ redirect: "error" }),
      );
      expect(blob.type).toBe("text/html");
      expect(new Uint8Array(await blob.arrayBuffer())).toEqual(raw);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("refuses cross-origin asset URLs and never calls fetch", async () => {
    setup();
    mocks.executeAtomQuery.mockResolvedValueOnce({
      _tag: "Success",
      value: { relativeUrl: "https://untrusted.example/api/assets/tok/evil.html", expiresAt: 1 },
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      await expect(
        readGuideArtifact(REF, makeArtifact({ attachmentId: "att-evil" })),
      ).rejects.toThrow("selected environment");
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("decodes saved preview versions from previewVersionEnvironment without fetch", async () => {
    setup();
    mocks.executeAtomQuery.mockResolvedValueOnce({
      _tag: "Success",
      value: { src: "data:image/png;base64,iVBORw0K" },
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      const blob = await readGuideArtifact(
        REF,
        makeArtifact({
          id: "preview:11111111-1111-4111-8111-111111111111",
          previewId: "11111111-1111-4111-8111-111111111111",
          mime: "image/png",
        }),
      );
      expect(mocks.previewImage).toHaveBeenCalledWith({
        environmentId: REF.environmentId,
        input: {
          threadId: REF.threadId,
          id: "11111111-1111-4111-8111-111111111111",
        },
      });
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(blob.type).toBe("image/png");
      expect(Array.from(new Uint8Array(await blob.arrayBuffer()))).toEqual([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a,
      ]);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("reads tool-output images and inline text artifacts and throws on unavailable items", async () => {
    setup();
    const id = formatToolImageArtifactId({
      threadId: ThreadId.make("source-thread"),
      itemId: TurnItemId.make("shot-1"),
      index: 0,
    });
    mocks.executeAtomQuery.mockResolvedValueOnce({
      _tag: "Success",
      value: { relativeUrl: "/api/assets/tok/image-1.png", expiresAt: 1 },
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { "content-type": "image/png" },
      }),
    );
    try {
      const imageBlob = await readGuideArtifact(
        REF,
        makeArtifact({ id, kind: "image", mime: "image/png" }),
      );
      expect(mocks.createUrl).toHaveBeenCalledWith({
        environmentId: REF.environmentId,
        input: {
          resource: {
            _tag: "tool-output-image",
            threadId: "source-thread",
            itemId: "shot-1",
            index: 0,
          },
        },
      });
      expect(imageBlob.type).toBe("image/png");
      expect(Array.from(new Uint8Array(await imageBlob.arrayBuffer()))).toEqual([1, 2, 3]);
    } finally {
      fetchSpy.mockRestore();
    }

    const noteBlob = await readGuideArtifact(
      REF,
      makeArtifact({ kind: "note", mime: "text/markdown", text: "# Notes\nHello" }),
    );
    expect(noteBlob.type).toBe("text/markdown");
    expect(await noteBlob.text()).toBe("# Notes\nHello");

    mocks.executeAtomQuery.mockResolvedValueOnce({
      _tag: "Failure",
      cause: Cause.fail(new Error("gone")),
    });
    await expect(
      readGuideArtifact(REF, makeArtifact({ previewId: "11111111-1111-4111-8111-111111111111" })),
    ).rejects.toThrow("no longer available");

    await expect(readGuideArtifact(REF, makeArtifact({}))).rejects.toThrow("no readable content");
  });
});
