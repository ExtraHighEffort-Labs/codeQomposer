import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as ProjectFolderDialog from "./ProjectFolderDialog.ts";

it.live(
  "passes the starting folder as data, distinguishes cancel from failure and returns the selected path",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const start = yield* fs.makeTempDirectoryScoped({ prefix: "folder-'&-é-" });
      const path = yield* Path.Path;
      const subfolder = path.join(start, "my project");
      yield* fs.makeDirectory(subfolder);
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const responses = [
        "process.stdout.write(process.env.T3_FOLDER_START)",
        "process.stdout.write(process.env.T3_FOLDER_START)",
        "process.stdout.write(process.env.T3_FOLDER_START)",
        "process.exit(0)",
        "process.exit(2)",
      ];
      const fake = ChildProcessSpawner.make((command) => {
        if (!ChildProcess.isStandardCommand(command)) return Effect.die("Unexpected pipe");
        assert.isFalse(command.args.join(" ").includes(start));
        return spawner.spawn(
          ChildProcess.make(process.execPath, ["-e", responses.shift()!], {
            env: command.options.env,
            windowsHide: true,
          }),
        );
      });
      yield* Effect.gen(function* () {
        const picker = yield* ProjectFolderDialog.ProjectFolderDialog;
        assert.strictEqual(yield* picker.pick(start), start);
        assert.strictEqual(yield* picker.pick("~/my project"), subfolder);
        assert.strictEqual(yield* picker.pick(path.join(start, "missing")), start);
        assert.isNull(yield* picker.pick(null));
        assert.strictEqual((yield* Effect.flip(picker.pick(null)))._tag, "FolderDialogError");
      }).pipe(
        Effect.provide(ProjectFolderDialog.layer),
        Effect.provideService(HostProcess.Platform, "win32"),
        Effect.provideService(HostProcess.HomeDirectory, start),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, fake),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
