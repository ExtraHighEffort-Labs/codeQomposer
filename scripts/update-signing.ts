#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import -- Reading an Ed25519 key and signing need node:crypto.
import * as NodeCrypto from "node:crypto";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { parseChecksums } from "@t3tools/shared/cliRelease";
import { isCodeQomposerRelease } from "@t3tools/shared/releaseResource";
import { fromYaml } from "@t3tools/shared/schemaYaml";
import {
  desktopInstallerFileName,
  hashInstaller,
  LOCAL_BUILD_MARK,
  MOCK_UPDATE_BUILD_MARK,
  isUpdatePublicKey,
  mockUpdateTrust,
  releaseUpdateTrust,
  signUpdateManifest,
  trustedUpdateKeys,
  updateKeyId,
  verifyUpdateManifest,
  type UpdateTrust,
} from "@t3tools/shared/updateManifest";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Argument, Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const PASS_VAULT = "codeQomposer signing";
const passItem = (name: "current" | "spare") => `codeQomposer update key (${name})`;

const PROBLEMS = {
  "proton-pass":
    "Proton Pass did not return the key. Sign in to pass-cli and check the vault, then try again.",
  "bad-key": "The key is not an Ed25519 key in OpenSSH format without a passphrase.",
  "untrusted-key":
    "This key is not in trustedUpdateKeys (packages/shared/src/updateManifest.ts), so no build would accept its signature.",
  "release-key":
    "This key signs releases, so it cannot sign a test build. Make a throwaway one with ssh-keygen.",
  "mock-key":
    "A test build's feed needs --mock-key-file with a throwaway key from ssh-keygen -t ed25519.",
  "bad-public-key": "The public key is not an Ed25519 key from the public-key command.",
  "file-name":
    "The installer must be named codeQomposer-Setup-X.Y.Z-x64.exe, for version 0.1.0 or later.",
  "local-installer":
    "This installer is a --local-fast-compression build for one computer. Never sign or publish it. Build the release without that flag.",
  "mock-installer":
    "This installer is a --mock-updates test build. Sign or verify it with --mock-update-server-port, and never publish it.",
  "release-installer":
    "This installer is a release build, so it cannot be signed or verified for the mock update server.",
  "checksum-mismatch":
    "SHA256SUMS.txt beside the installer is missing or does not list this file's SHA-256.",
  "embedded-version": "The version inside the installer differs from its file name.",
  "bad-notes": "RELEASE_NOTES.json beside the installer is malformed or for another version.",
  "wrong-installer": "The feed file does not describe this installer.",
} as const;

export class UpdateSigningError extends Schema.TaggedError<UpdateSigningError>()(
  "UpdateSigningError",
  {
    problem: Schema.Literals(Object.keys(PROBLEMS) as Array<keyof typeof PROBLEMS>),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return PROBLEMS[this.problem];
  }
}

const ReleaseNotes = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.String,
    notes: Schema.Array(Schema.Struct({ title: Schema.String, detail: Schema.String })),
  }),
);
const decodeReleaseNotes = Schema.decodeEffect(ReleaseNotes);
// Pretty JSON is valid YAML, and its quoting keeps electron-updater from reading the date as a Date.
const encodeFeed = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown, { space: 2 }));
const decodeFeed = Schema.decodeEffect(fromYaml(Schema.Unknown));

/** A key's length-prefixed fields, as OpenSSH writes them. */
function openSshFields(bytes: Buffer): ReadonlyArray<Buffer> {
  const fields: Array<Buffer> = [];
  let offset = 0;
  while (offset + 4 <= bytes.length) {
    const end = offset + 4 + bytes.readUInt32BE(offset);
    if (end > bytes.length) break;
    fields.push(bytes.subarray(offset + 4, end));
    offset = end;
  }
  return fields;
}

const OPENSSH_MAGIC = "openssh-key-v1\0";
// DER headers of a bare Ed25519 private key.
const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

// Node cannot read OpenSSH's own format, which Proton Pass and ssh-keygen both use.
function parseOpenSshKey(pem: string): NodeCrypto.KeyObject | undefined {
  const bytes = Buffer.from(pem.replace(/-----[^-]+-----|\s/g, ""), "base64");
  if (bytes.subarray(0, OPENSSH_MAGIC.length).toString("latin1") !== OPENSSH_MAGIC) return;
  const body = bytes.subarray(OPENSSH_MAGIC.length);
  const header = openSshFields(body).slice(0, 3);
  if (header[0]?.toString() !== "none") return;
  // The key count is a bare number between the header and the public key.
  const keys = body.subarray(header.reduce((length, field) => length + 4 + field.length, 0) + 4);
  // Two check numbers precede the private fields: type, public key, then seed and public key.
  const [type, , secret] = openSshFields(openSshFields(keys)[1]?.subarray(8) ?? Buffer.alloc(0));
  if (type?.toString() !== "ssh-ed25519" || secret?.length !== 64) return;
  return NodeCrypto.createPrivateKey({
    key: Buffer.concat([PKCS8_PREFIX, secret.subarray(0, 32)]),
    type: "pkcs8",
    format: "der",
  });
}

export const readSigningKey = Effect.fn("updateSigning.readSigningKey")(function* (
  pem: Redacted.Redacted,
) {
  const privateKey = parseOpenSshKey(Redacted.value(pem));
  if (privateKey === undefined) return yield* new UpdateSigningError({ problem: "bad-key" });
  const publicKey = NodeCrypto.createPublicKey(privateKey)
    .export({ type: "spki", format: "der" })
    .toString("base64");
  return { privateKey, publicKey };
});

// The key stays in this process's memory. Whatever pass-cli prints on failure is dropped, not shown.
const readReleaseKey = Effect.fn("updateSigning.readReleaseKey")(function* (
  name: "current" | "spare",
) {
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const localAppData = yield* Config.String("LOCALAPPDATA");
  const [output, exitCode] = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make(
          path.join(localAppData, "Programs", "ProtonPass", "pass-cli.exe"),
          [
            "item",
            "view",
            "--vault-name",
            PASS_VAULT,
            "--item-title",
            passItem(name),
            "--field",
            "private_key",
          ],
          { stdin: "ignore", stderr: "ignore" },
        ),
      );
      return yield* Effect.all(
        [Stream.mkString(Stream.decodeText(handle.stdout)), handle.exitCode],
        { concurrency: 2 },
      );
    }),
  ).pipe(Effect.mapError((cause) => new UpdateSigningError({ problem: "proton-pass", cause })));
  if (exitCode !== 0) return yield* new UpdateSigningError({ problem: "proton-pass" });
  return yield* readSigningKey(Redacted.make(output));
});

const utf16 = (text: string) => Buffer.from(text, "utf16le");

// NSIS stores its version resource uncompressed near the start of the file.
const readVersionResource = Effect.fn("updateSigning.readVersionResource")(function* (
  installer: string,
  version: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const head = Buffer.concat(
    yield* fileSystem
      .stream(installer, { bytesToRead: 4 * 1024 * 1024 })
      .pipe(Stream.runCollect, Effect.map(Array.from<Uint8Array>)),
  );
  const local = head.includes(utf16(LOCAL_BUILD_MARK));
  const mock = head.includes(utf16(MOCK_UPDATE_BUILD_MARK));
  const label = utf16("ProductVersion\0");
  const found = head.indexOf(label);
  if (found < 0) return { local, mock, versionMatches: false };
  let start = found + label.length;
  while (head[start] === 0) start += 1;
  const expected = utf16(`${version}\0`);
  return {
    local,
    mock,
    versionMatches: head.subarray(start, start + expected.length).equals(expected),
  };
});

/** Everything about the installer that must hold before the key is read. */
export const inspectInstaller = Effect.fn("updateSigning.inspectInstaller")(function* (
  installer: string,
  target: "release" | "mock" = "release",
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const fileName = path.basename(installer);
  const version = /^codeQomposer-Setup-(.+)-x64\.exe$/.exec(fileName)?.[1] ?? "";
  if (!isCodeQomposerRelease(version) || fileName !== desktopInstallerFileName(version)) {
    return yield* new UpdateSigningError({ problem: "file-name" });
  }
  const hashes = yield* hashInstaller(installer);
  const checksums = yield* fileSystem
    .readFileString(path.join(path.dirname(installer), "SHA256SUMS.txt"))
    .pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed(""),
      ),
    );
  if (parseChecksums(checksums).get(fileName) !== hashes.sha256) {
    return yield* new UpdateSigningError({ problem: "checksum-mismatch" });
  }
  const { local, mock, versionMatches } = yield* readVersionResource(installer, version);
  if (local) return yield* new UpdateSigningError({ problem: "local-installer" });
  if (!versionMatches) return yield* new UpdateSigningError({ problem: "embedded-version" });
  if (mock !== (target === "mock")) {
    return yield* new UpdateSigningError({
      problem: mock ? "mock-installer" : "release-installer",
    });
  }
  const notesPath = path.join(path.dirname(installer), "RELEASE_NOTES.json");
  let releaseNotes: string | undefined;
  if (yield* fileSystem.exists(notesPath)) {
    const notes = yield* fileSystem.readFileString(notesPath).pipe(
      Effect.flatMap(decodeReleaseNotes),
      Effect.mapError((cause) => new UpdateSigningError({ problem: "bad-notes", cause })),
    );
    if (notes.version !== version) return yield* new UpdateSigningError({ problem: "bad-notes" });
    // The app lists update notes newest first and expects the feed's order to be oldest first.
    releaseNotes = notes.notes
      .toReversed()
      .map(({ title, detail }) => `- ${title}: ${detail}`.replace(/\s+/g, " "))
      .join("\n");
  }
  return { version, size: hashes.size, sha512: hashes.sha512, releaseNotes };
});

export const writeSignedFeed = Effect.fn("updateSigning.writeSignedFeed")(function* (input: {
  readonly installer: Effect.Success<ReturnType<typeof inspectInstaller>>;
  readonly key: Effect.Success<ReturnType<typeof readSigningKey>>;
  readonly output: string;
  /** Development only: sign for a --mock-updates build reading from this address. */
  readonly mockUrl?: string | undefined;
  readonly trustedKeys?: ReadonlyArray<string>;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const { key } = input;
  const trustedKeys = input.trustedKeys ?? trustedUpdateKeys;
  if (input.mockUrl === undefined && !trustedKeys.includes(key.publicKey)) {
    return yield* new UpdateSigningError({ problem: "untrusted-key" });
  }
  // The signature does not cover the address, so a release key's test feed would pass for a release.
  if (input.mockUrl !== undefined && trustedKeys.includes(key.publicKey)) {
    return yield* new UpdateSigningError({ problem: "release-key" });
  }
  const trust =
    input.mockUrl === undefined
      ? releaseUpdateTrust(trustedKeys)
      : mockUpdateTrust({ publicKey: key.publicKey, url: input.mockUrl });
  const { version, size, sha512, releaseNotes } = input.installer;
  const releaseDate = DateTime.formatIso(yield* DateTime.now);
  const manifest = {
    ...signUpdateManifest({ version, size, sha512, releaseDate }, key.privateKey, trust),
    ...(releaseNotes === undefined ? {} : { releaseNotes }),
  };
  yield* Effect.fromResult(verifyUpdateManifest(manifest, trust));
  yield* fileSystem.writeFileString(input.output, `${yield* encodeFeed(manifest)}\n`);
  return { version, keyId: updateKeyId(key.publicKey) };
});

export const verifySignedFeed = Effect.fn("updateSigning.verifySignedFeed")(function* (input: {
  readonly feed: string;
  readonly installer: string;
  readonly trust: UpdateTrust;
  readonly target?: "release" | "mock";
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const manifest = yield* fileSystem.readFileString(input.feed).pipe(Effect.flatMap(decodeFeed));
  const signed = yield* Effect.fromResult(verifyUpdateManifest(manifest, input.trust));
  const actual = yield* inspectInstaller(input.installer, input.target);
  if (
    actual.version !== signed.version ||
    actual.sha512 !== signed.sha512 ||
    actual.size !== signed.size
  ) {
    return yield* new UpdateSigningError({ problem: "wrong-installer" });
  }
  return signed;
});

const mockPortFlag = Flag.Int("mock-update-server-port").pipe(
  Flag.withSchema(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 }))),
  Flag.withDescription("Development only: use the local mock update server on this port."),
  Flag.optional,
);
const mockUrlOf = (port: Option.Option<number>) =>
  Option.getOrUndefined(Option.map(port, (value) => `http://localhost:${value}`));

const keyFlag = Flag.Literals("key", ["current", "spare"]).pipe(
  Flag.withDescription("Which release key to read from Proton Pass."),
  Flag.withDefault("current" as const),
);
const mockKeyFileFlag = Flag.String("mock-key-file").pipe(
  Flag.withDescription("Development only: a throwaway key from ssh-keygen -t ed25519."),
  Flag.optional,
);
const readKey = Effect.fn("updateSigning.readKey")(function* (
  name: "current" | "spare",
  mockKeyFile: Option.Option<string>,
) {
  if (Option.isNone(mockKeyFile)) return yield* readReleaseKey(name);
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* readSigningKey(Redacted.make(yield* fileSystem.readFileString(mockKeyFile.value)));
});

const publicKey = Command.make(
  "public-key",
  { key: keyFlag, mockKeyFile: mockKeyFileFlag },
  Effect.fn("updateSigning.publicKey")(function* ({ key, mockKeyFile }) {
    yield* Console.log((yield* readKey(key, mockKeyFile)).publicKey);
  }),
).pipe(Command.withDescription("Print a key's public half, as builds trust it."));

const sign = Command.make(
  "sign",
  {
    installer: Argument.String("installer"),
    key: keyFlag,
    output: Flag.String("output").pipe(
      Flag.withDescription("Feed file to write. Defaults to latest.yml beside the installer."),
      Flag.optional,
    ),
    mockPort: mockPortFlag,
    mockKeyFile: mockKeyFileFlag,
  },
  Effect.fn("updateSigning.sign")(function* (input) {
    if (Option.isSome(input.mockPort) !== Option.isSome(input.mockKeyFile)) {
      return yield* new UpdateSigningError({ problem: "mock-key" });
    }
    const path = yield* Path.Path;
    const output = Option.getOrElse(input.output, () =>
      path.join(path.dirname(input.installer), "latest.yml"),
    );
    const installer = yield* inspectInstaller(
      input.installer,
      Option.isSome(input.mockPort) ? "mock" : "release",
    );
    const signed = yield* writeSignedFeed({
      installer,
      key: yield* readKey(input.key, input.mockKeyFile),
      output,
      mockUrl: mockUrlOf(input.mockPort),
    });
    yield* Console.log(`Signed ${signed.version} with key ${signed.keyId} in ${output}`);
  }),
).pipe(Command.withDescription("Check a release installer and write its signed latest.yml."));

const verify = Command.make(
  "verify",
  {
    feed: Argument.String("feed"),
    installer: Argument.String("installer"),
    mockPort: mockPortFlag,
    publicKey: Flag.String("public-key").pipe(
      Flag.withDescription("Development only: the mock build's public key."),
      Flag.optional,
    ),
  },
  Effect.fn("updateSigning.verify")(function* ({ feed, installer, mockPort, publicKey }) {
    const mockUrl = mockUrlOf(mockPort);
    const developmentKey = Option.getOrElse(publicKey, () => "");
    if (mockUrl !== undefined && !isUpdatePublicKey(developmentKey)) {
      return yield* new UpdateSigningError({ problem: "bad-public-key" });
    }
    const trust =
      mockUrl === undefined
        ? releaseUpdateTrust(trustedUpdateKeys)
        : mockUpdateTrust({ publicKey: developmentKey, url: mockUrl });
    const signed = yield* verifySignedFeed({
      feed,
      installer,
      trust,
      target: mockUrl === undefined ? "release" : "mock",
    });
    yield* Console.log(`${feed} is a valid signed update to ${signed.version}`);
  }),
).pipe(Command.withDescription("Check a latest.yml the way the app does, against its installer."));

if (import.meta.main) {
  Command.make("update-signing").pipe(
    Command.withDescription("Sign codeQomposer desktop updates."),
    Command.withSubcommands([publicKey, sign, verify]),
    Command.run({ version: "0.0.0" }),
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
