import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { type PreviewVersion, PreviewVersionError, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as DesignStore from "../../testkit/DesignStore.ts";
import * as ServerConfig from "../config.ts";
import { HtmlRenderBrowserError } from "../htmlRender/headlessChrome.ts";
import * as PreviewVersionsTestkit from "../preview/PreviewVersions.testkit.ts";
import * as DesignPictures from "./DesignPictures.ts";
import { DesignSandbox } from "./DesignSandbox.ts";

const threadId = ThreadId.make("thread-design");

describe("DesignPictures", () => {
  it.effect("keeps a design whose drawing failed, and draws it once when asked again", () => {
    let working = false;
    let readable = false;
    const frames: Array<ReadonlyArray<string>> = [];
    const drawn: Array<number> = [];
    const saved: Array<PreviewVersion> = [];
    let afterCapture = Effect.void;
    const layerTest = Layer.effect(
      DesignPictures.DesignPictures,
      DesignPictures.make(({ views }) => {
        if (!working) return new HtmlRenderBrowserError({ reason: "no browser" });
        drawn.push(views.length);
        return Effect.succeed(
          views.map(({ width, height }) => ({
            frame: {
              src: "data:image/png;base64,AAAA",
              width,
              height,
              scrollX: 0,
              scrollY: 0,
            },
            hints: undefined,
          })),
        );
      }),
    ).pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          DesignStore.layer,
          PreviewVersionsTestkit.layerEmpty({
            list: () => Effect.sync(() => ({ versions: saved })),
            read: ({ id }) =>
              readable
                ? Effect.succeed({ src: `picture of ${id}` })
                : new PreviewVersionError({ reason: "not-found", detail: "It is missing." }),
            saveDesign: ({ snapshotId, number, frame, captures }) =>
              Effect.sync(() => {
                frames.push([frame.src, ...captures.map((capture) => capture.frame.src)]);
                const version = {
                  id: `00000000-0000-4000-8000-00000000000${saved.length}`,
                  source: { kind: "design", snapshotId, number },
                  captures: captures.map(({ target }, index) => ({
                    ...target,
                    id: `capture-${index}`,
                  })),
                } as unknown as PreviewVersion;
                saved.push(version);
                return version;
              }).pipe(Effect.tap(() => afterCapture)),
            removeDesign: () =>
              Effect.sync(() => {
                saved.length = 0;
              }),
          }),
        ),
      ),
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-design-pictures-" })),
      Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
    );
    return Effect.gen(function* () {
      const pictures = yield* DesignPictures.DesignPictures;
      const sandbox = yield* DesignSandbox;
      yield* DesignStore.putThread(threadId);
      yield* sandbox.write({ threadId, file: "index.html", content: "<p>One</p>" });
      const snapshot = yield* pictures.snapshot({
        threadId,
        expectedRevision: 1,
        appearance: "dark",
        createdBy: "user",
        runId: null,
      });
      expect(snapshot).toMatchObject({ number: 1, previewVersionId: null });
      const again = { threadId, snapshotId: snapshot.id };
      expect((yield* Effect.flip(pictures.captureSnapshot(again))).reason).toBe("capture");

      working = true;
      const captured = yield* pictures.captureSnapshot(again);
      expect(captured.previewVersionId).toBe(saved[0]?.id);
      expect(yield* pictures.captureSnapshot(again)).toEqual(captured);
      expect(drawn).toEqual([6]);
      // Its pictures were removed to make room.
      saved.length = 0;
      yield* pictures.captureSnapshot(again);
      expect(drawn).toEqual([6, 6]);

      const frame = {
        threadId,
        width: 800,
        height: 600,
        scrollX: 0,
        scrollY: 0,
        appearance: "dark" as const,
      };
      expect((yield* Effect.flip(pictures.captureFrame({ ...frame, revision: 0 }))).reason).toBe(
        "conflict",
      );
      yield* pictures.captureFrame({ ...frame, revision: 1 });

      // A chat that builds the design gets its pictures without drawing them. Lost ones cost it
      // only the pictures.
      const builder = ThreadId.make("thread-builder");
      yield* DesignStore.putThread(builder);
      const copy = {
        sourceThreadId: threadId,
        targetThreadId: builder,
        snapshotId: snapshot.id,
      };
      expect(yield* pictures.copySnapshot(copy)).toMatchObject({
        id: snapshot.id,
        previewVersionId: null,
      });
      readable = true;
      const draws = drawn.length;
      const [picture] = saved;
      const copied = yield* pictures.copySnapshot(copy);
      expect(copied.previewVersionId).toBe(saved.at(-1)?.id);
      expect(copied.previewVersionId).not.toBe(picture?.id);
      expect(frames.at(-1)).toEqual([
        `picture of ${picture?.id}`,
        ...[0, 1, 2, 3, 4].map((index) => `picture of capture-${index}`),
      ]);
      expect(drawn).toHaveLength(draws);

      // Another client deletes the version after the images land but before they are attached.
      saved.length = 0;
      afterCapture = pictures
        .edit({
          threadId,
          expectedRevision: 1,
          action: { _tag: "delete-snapshot", snapshotId: snapshot.id },
        })
        .pipe(Effect.orDie, Effect.asVoid);
      const deleted = yield* Effect.flip(
        pictures.snapshot({
          threadId,
          expectedRevision: 1,
          appearance: "dark",
          createdBy: "user",
          runId: null,
        }),
      );
      expect(deleted.reason).toBe("not-found");
      expect(saved).toEqual([]);
    }).pipe(Effect.provide(layerTest));
  });
});
