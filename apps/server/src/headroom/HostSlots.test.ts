// oxlint-disable effecttsgo/node-builtin-import -- A junction needs no Windows privilege, unlike FileSystem.symlink.
import * as NodeFS from "node:fs";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as HostSlots from "./HostSlots.ts";

/** A separate server's slots: its own layer, lock connections and lifetime. */
const server = Effect.fnUntraced(function* (directory: string) {
  const scope = yield* Effect.acquireRelease(Scope.make(), (scope) =>
    Scope.close(scope, Exit.void),
  );
  const context = yield* Layer.build(HostSlots.layerAt(directory)).pipe(Scope.provide(scope));
  return {
    slots: Context.get(context, HostSlots.HostSlots),
    shutdown: Scope.close(scope, Exit.void),
  };
});

it.layer(NodeServices.layer)("HostSlots", (it) => {
  it.effect("shares each kind's limit across servers until release or shutdown", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = path.join(yield* fs.makeTempDirectoryScoped(), "slots");
      const a = yield* server(directory);
      const b = yield* server(directory);

      const first = yield* a.slots.tryAcquire("agent", 2);
      const second = yield* b.slots.tryAcquire("agent", 2);
      assert.isDefined(first);
      assert.isDefined(second);
      assert.isUndefined(yield* a.slots.tryAcquire("agent", 2));
      assert.isUndefined(yield* b.slots.tryAcquire("agent", 2));

      assert.isDefined(yield* a.slots.tryAcquire("heavy", 1));
      assert.isUndefined(yield* b.slots.tryAcquire("heavy", 1));

      // A stale second release must not free the slot's next holder in the same server.
      yield* first!;
      assert.isDefined(yield* a.slots.tryAcquire("agent", 2));
      yield* first!;
      assert.isUndefined(yield* b.slots.tryAcquire("agent", 2));

      yield* a.shutdown;
      assert.isUndefined(yield* a.slots.tryAcquire("agent", 2));
      assert.isDefined(yield* b.slots.tryAcquire("agent", 2));
      assert.isDefined(yield* b.slots.tryAcquire("heavy", 1));
      assert.isUndefined(yield* b.slots.tryAcquire("agent", 2));

      for (const name of yield* fs.readDirectory(directory)) {
        assert.strictEqual(Number((yield* fs.stat(path.join(directory, name))).size), 0);
      }
    }),
  );

  it.effect("refuses a linked slot directory without writing through it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const target = path.join(root, "target");
      const link = path.join(root, "link");
      yield* fs.makeDirectory(target);
      yield* Effect.sync(() => NodeFS.symlinkSync(target, link, "junction"));

      const { slots } = yield* server(link);
      assert.isUndefined(yield* slots.tryAcquire("agent", 1));
      assert.deepStrictEqual(yield* fs.readDirectory(target), []);
    }),
  );
});
