// Builds the web app in the working directory for a local installer, and writes the
// files it read to the given JSON file. local-build-cache.ts decides reuse by them.

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Argument, Command } from "effect/cli";
import { createBuilder, type Plugin } from "vite-plus";

class LocalWebBuildError extends Schema.TaggedError<LocalWebBuildError>()("LocalWebBuildError", {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "The local web build failed.";
  }
}

class LocalWebBuildGraphMissingError extends Schema.TaggedError<LocalWebBuildGraphMissingError>()(
  "LocalWebBuildGraphMissingError",
  { root: Schema.String },
) {
  override get message(): string {
    return `The web build in ${this.root} reported no module files, so it cannot be identified.`;
  }
}

const encodeGraph = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));

/** Builds the project in `root` as `vp build` does, and returns every file the build reported. */
export const buildWithGraph = Effect.fn("localWebBuild.buildWithGraph")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const modules = new Set<string>();
  const assets = new Set<string>();
  const recorder: Plugin = {
    name: "t3code:local-web-build-graph",
    // The first output hook that sees the whole graph. Each worker is a build of its own.
    generateBundle(_options, bundle) {
      for (const id of this.getModuleIds()) modules.add(id);
      for (const output of Object.values(bundle)) {
        if (output.type !== "asset") continue;
        for (const file of output.originalFileNames) assets.add(path.resolve(root, file));
      }
    },
  };
  const configFiles = yield* Effect.tryPromise({
    try: async () => {
      const builder = await createBuilder(
        { root, plugins: [recorder], worker: { plugins: () => [recorder] }, build: {} },
        null,
      );
      await builder.buildApp();
      await builder.runDevTools();
      return builder.config.configFileDependencies;
    },
    catch: (cause) => new LocalWebBuildError({ cause }),
  });

  const listFiles = Effect.fn("localWebBuild.listFiles")(function* (ids: Iterable<string>) {
    // Virtual modules start with a null character or are not absolute.
    const paths = [...ids]
      .filter((id) => !id.includes("\0"))
      .map((id) => id.replace(/\?.*$/s, ""))
      .filter((file) => path.isAbsolute(file));
    return yield* Effect.forEach(paths, (file) =>
      // `#` starts a suffix in a module id, but is also allowed in a file name.
      (file.includes("#") ? fs.exists(file) : Effect.succeed(true)).pipe(
        Effect.map((exists) => path.resolve(exists ? file : file.replace(/#.*$/s, ""))),
      ),
    );
  });
  const moduleFiles = yield* listFiles(modules);
  if (moduleFiles.length === 0) return yield* new LocalWebBuildGraphMissingError({ root });
  const otherFiles = yield* listFiles([...assets, ...configFiles]);
  return [...new Set([...moduleFiles, ...otherFiles])].sort();
});

const command = Command.make(
  "local-web-build",
  {
    graph: Argument.String("graph").pipe(
      Argument.withDescription("JSON file to write the list of files to."),
    ),
  },
  Effect.fn("localWebBuild.run")(function* ({ graph }: { readonly graph: string }) {
    const fs = yield* FileSystem.FileSystem;
    const files = yield* buildWithGraph(yield* HostProcess.WorkingDirectory);
    yield* fs.writeFileString(graph, yield* encodeGraph(files));
  }),
).pipe(Command.withDescription("Build the web app and list the files the build read."));

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
