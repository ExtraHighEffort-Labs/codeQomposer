// oxlint-disable-next-line effecttsgo/node-builtin-import -- Stream large installers through a hash instead of holding their bytes in memory.
import * as NodeCrypto from "node:crypto";

import {
  ProjectReleaseReview,
  ProjectReleaseVersion,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Tar from "tar";

import { VcsProcess } from "../vcs/VcsProcess.ts";
import { buildDebian } from "./ProjectReleaseDebian.ts";
import { WorkflowInputError } from "./Workflows.ts";

const buildIdentity = {
  version: ProjectReleaseVersion,
  head: ProjectReleaseReview.fields.head,
  sha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
};
const isHead = Schema.is(buildIdentity.head);
const isVersion = Schema.is(ProjectReleaseVersion);
const installerName =
  /^(?!(?:con|aux|prn|nul|com\d|lpt\d)\.)[\w.+-]{1,160}\.(?:exe|msi|pkg|dmg|deb|AppImage)$/i;
const manifest = Schema.fromJsonString(
  Schema.Struct({
    ...buildIdentity,
    file: Schema.String.check(Schema.isPattern(installerName)),
  }),
);
const evidence = Schema.fromJsonString(
  Schema.Struct({
    ...buildIdentity,
    file: TrimmedNonEmptyString,
    kind: TrimmedNonEmptyString,
  }),
  { space: 2 },
);
const encodeEvidence = Schema.encodeEffect(evidence);
const packageJson = Schema.fromJsonString(
  Schema.Struct({
    name: TrimmedNonEmptyString,
    version: TrimmedNonEmptyString,
  }),
);

export const makeReleasePackage = Effect.fn("ProjectRelease.package")(function* (
  stateDir: string,
  git: (cwd: string, ...args: string[]) => Effect.Effect<string, WorkflowInputError>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const vcs = yield* VcsProcess;
  const regular = Effect.fn("ProjectRelease.regularFile")(function* (file: string) {
    const info = yield* fs.lstat(file);
    return info.type === "File" && Option.getOrElse(info.nlink, () => 1n) === 1n && info.size > 0n;
  });
  const checksum = Effect.fn("ProjectRelease.checksum")(function* (file: string) {
    if (!(yield* regular(file))) {
      return yield* new WorkflowInputError({ problem: "Missing or empty installer." });
    }
    const hash = NodeCrypto.createHash("sha256");
    yield* fs
      .stream(file)
      .pipe(Stream.runForEach((bytes) => Effect.sync(() => void hash.update(bytes))));
    return hash.digest("hex");
  });

  const verify = Effect.fn("ProjectRelease.verifyPackage")(function* (detail: string) {
    const record = Schema.decodeOption(evidence)(detail);
    const invalid = new WorkflowInputError({
      problem: "The verified package is missing or has changed.",
    });
    if (Option.isNone(record)) return yield* invalid;
    const { file, version, sha256 } = record.value;
    const folder = path.basename(path.dirname(file));
    const name = path.basename(file);
    if (
      !/^release-[a-zA-Z0-9]+$/.test(folder) ||
      file !== path.join(stateDir, folder, name) ||
      !(installerName.test(name) || name === version + ".tgz") ||
      (yield* fs.lstat(path.dirname(file))).type !== "Directory" ||
      (yield* checksum(file)) !== sha256
    )
      return yield* invalid;
    return record.value;
  });

  const build = Effect.fn("ProjectRelease.build")(function* ({
    cwd,
    version,
    head,
  }: {
    cwd: string;
    version: string;
    head: string;
  }) {
    if (!isVersion(version) || !isHead(head)) {
      return yield* new WorkflowInputError({ problem: "Invalid release version or commit." });
    }
    const save = Effect.fn("ProjectRelease.saveInstaller")(function* (
      name: string,
      kind: string,
      content: string | Buffer,
      sha256: string,
    ) {
      const folder = yield* fs.makeTempDirectory({ directory: stateDir, prefix: "release-" });
      const file = path.join(folder, name);
      return yield* Effect.gen(function* () {
        if (typeof content === "string") yield* fs.copyFile(content, file);
        else yield* fs.writeFile(file, content);
        if ((yield* checksum(file)) !== sha256) {
          return yield* new WorkflowInputError({
            problem: "Installer checksum verification failed.",
          });
        }
        return yield* encodeEvidence({ kind, head, version, file, sha256 });
      }).pipe(Effect.onError(() => Effect.ignore(fs.remove(folder, { recursive: true }))));
    });
    const dist = path.join(cwd, "dist");
    const source = path.join(dist, "release.json");
    const distType = yield* fs.lstat(dist).pipe(
      Effect.map((info) => info.type),
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.undefined,
      ),
    );
    if (distType === "SymbolicLink") {
      return yield* new WorkflowInputError({ problem: "Expected a local dist directory." });
    }
    if (distType === "Directory" && (yield* fs.exists(source))) {
      if (
        !(yield* regular(source)) ||
        (yield* fs.realPath(source)) !==
          path.join(yield* fs.realPath(cwd), "dist", "release.json") ||
        (yield* fs.stat(source)).size > 4096n
      ) {
        return yield* new WorkflowInputError({ problem: "Expected a local dist/release.json." });
      }
      const parsed = Schema.decodeOption(manifest)(yield* fs.readFileString(source));
      if (Option.isNone(parsed) || parsed.value.head !== head || parsed.value.version !== version) {
        return yield* new WorkflowInputError({
          problem: "The installer manifest must match the release version and commit.",
        });
      }
      const file = path.join(dist, parsed.value.file);
      if (
        !(yield* regular(file)) ||
        (yield* fs.realPath(file)) !== path.join(yield* fs.realPath(dist), parsed.value.file)
      ) {
        return yield* new WorkflowInputError({ problem: "Expected a local installer in dist/." });
      }
      return yield* save(
        parsed.value.file,
        "Prebuilt installer · manifest and checksum verified, signature unchecked",
        file,
        parsed.value.sha256,
      );
    }

    const tree = yield* git(cwd, "ls-tree", "-rlz", "--full-tree", head, "--", "packaging/deb");
    if (tree) {
      const deb = yield* buildDebian(cwd, version.replace(/^v/, ""), tree).pipe(
        Effect.provideService(VcsProcess, vcs),
      );
      return yield* save(
        deb.fileName,
        "Debian data package · built and checksum verified, unsigned",
        deb.bytes,
        NodeCrypto.createHash("sha256").update(deb.bytes).digest("hex"),
      );
    }

    const pkg = Schema.decodeOption(packageJson)(
      yield* git(cwd, "cat-file", "blob", `${head}:package.json`),
    );
    if (Option.isNone(pkg) || pkg.value.version !== version.replace(/^v/, "")) {
      return yield* new WorkflowInputError({
        problem:
          "Provide dist/release.json with file, version, head and sha256, or commit a matching packaging/deb/ tree or package.json.",
      });
    }

    // Git filters can run repository-specific commands, even during archive generation.
    const keys = (yield* git(cwd, "config", "--name-only", "--list")).split("\n");
    const overrides: string[] = [];
    for (const key of keys) {
      if (!key.startsWith("filter.")) continue;
      if (!/^filter\.[a-zA-Z0-9_.-]+\.(?:smudge|clean|process|required)$/.test(key)) {
        return yield* new WorkflowInputError({
          problem: "Cannot safely disable custom Git filters.",
        });
      }
      overrides.push("-c", `${key}=${key.endsWith(".required") ? "false" : ""}`);
    }
    const folder = yield* fs.makeTempDirectory({ directory: stateDir, prefix: "release-" });
    const file = path.join(folder, `${version}.tgz`);
    return yield* Effect.gen(function* () {
      yield* git(
        cwd,
        ...overrides,
        "-c",
        "tar.tar.gz.command=git archive gzip",
        "archive",
        "--format=tar.gz",
        "--prefix=package/",
        `--output=${file}`,
        head,
      );
      let hasManifest = false;
      let hasContent = false;
      yield* Effect.tryPromise({
        try: () =>
          Tar.list({
            file,
            strict: true,
            onReadEntry: (entry) => {
              if (entry.type !== "File" || !entry.size) return;
              if (entry.path === "package/package.json") hasManifest = true;
              else if (entry.path.startsWith("package/")) hasContent = true;
            },
          }),
        catch: () => new WorkflowInputError({ problem: "Could not verify the package archive." }),
      });
      if (!hasManifest || !hasContent) {
        return yield* new WorkflowInputError({ problem: "The package archive is incomplete." });
      }
      return yield* encodeEvidence({
        kind: `Local npm source package · ${pkg.value.name} · archive and checksum verified`,
        version,
        head,
        file,
        sha256: yield* checksum(file),
      });
    }).pipe(Effect.onError(() => Effect.ignore(fs.remove(folder, { recursive: true }))));
  });

  return { verify, build };
});
