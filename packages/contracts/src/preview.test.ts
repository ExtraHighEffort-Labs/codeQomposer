import { Exit, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import {
  PREVIEW_VERSION_FRAME_MAX_LENGTH,
  PreviewVersionReadInput,
  PreviewVersionSaveInput,
} from "./preview.ts";

describe("PreviewVersionSaveInput", () => {
  const decodeSave = Schema.decodeUnknownExit(PreviewVersionSaveInput);
  const target = {
    threadId: "thread-1",
    runId: "run-1",
    tabId: "preview-1",
    runtime: "server",
    profileId: null,
    root: "",
    route: "/index.html",
    port: null,
    desktopFrame: null,
  };
  const frame = {
    src: "data:image/png;base64,iVBORw0KGgo=",
    width: 1280,
    height: 800,
    scrollX: 0,
    scrollY: null,
  };

  it("accepts workspace files and dev server pages with a desktop frame", () => {
    for (const input of [
      target,
      {
        ...target,
        runtime: "desktop",
        root: "apps/site",
        route: "/",
        port: 5173,
        desktopFrame: frame,
      },
      {
        ...target,
        profileId: "default",
        route: "/caf%C3%A9/.well-known",
        desktopFrame: { ...frame, src: "data:image/jpeg;base64,/9j/" },
      },
      {
        ...target,
        variant: {
          device: "phone",
          region: "footer",
          versionId: "2b0f6c62-3c5e-4f7e-9a0e-6f1d2c3b4a59",
        },
      },
    ]) {
      expect(Exit.isSuccess(decodeSave(input))).toBe(true);
    }
  });

  it("rejects roots outside the project and routes with an origin, query, fragment or traversal", () => {
    for (const root of [
      "/srv/site",
      "C:/site",
      "..",
      "site/../..",
      "./site",
      "site/",
      "a//b",
      "a\\b",
    ]) {
      expect(Exit.isFailure(decodeSave({ ...target, root })), root).toBe(true);
    }
    for (const route of [
      "index.html",
      "//evil.test/",
      "http://localhost:5173/",
      "/login?token=secret",
      "/docs#intro",
      "/a/../b",
      "/a b",
    ]) {
      expect(Exit.isFailure(decodeSave({ ...target, route })), route).toBe(true);
    }
  });

  it("takes only PNG and JPEG data URLs within the frame limit", () => {
    for (const src of [
      "data:image/svg+xml;base64,PHN2Zy8+",
      "https://example.test/frame.png",
      `data:image/png;base64,${"A".repeat(PREVIEW_VERSION_FRAME_MAX_LENGTH)}`,
    ]) {
      expect(Exit.isFailure(decodeSave({ ...target, desktopFrame: { ...frame, src } }))).toBe(true);
    }
  });
});

it("reads a preview version only by its UUID", () => {
  const decodeRead = Schema.decodeUnknownExit(PreviewVersionReadInput);
  const threadId = "thread-1";
  expect(Exit.isSuccess(decodeRead({ threadId, id: "2b0f6c62-3c5e-4f7e-9a0e-6f1d2c3b4a59" }))).toBe(
    true,
  );
  expect(Exit.isFailure(decodeRead({ threadId, id: "../frames/secret" }))).toBe(true);
});
