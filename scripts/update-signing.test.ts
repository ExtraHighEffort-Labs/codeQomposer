// oxlint-disable effecttsgo/node-builtin-import -- the fixture needs the same digest the release checksum file holds.
import * as NodeCrypto from "node:crypto";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  LOCAL_BUILD_MARK,
  MOCK_UPDATE_BUILD_MARK,
  mockUpdateTrust,
  releaseUpdateTrust,
} from "@t3tools/shared/updateManifest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";

import {
  inspectInstaller,
  readSigningKey,
  verifySignedFeed,
  writeSignedFeed,
} from "./update-signing.ts";

const VERSION = "0.1.0";

const field = (value: Uint8Array | string) => {
  const bytes = Buffer.from(value as string);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([length, bytes]);
};
/** A new Ed25519 key as Proton Pass and ssh-keygen write it. */
const openSshKey = (cipher = "none") => {
  const jwk = NodeCrypto.generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" });
  const seed = Buffer.from(jwk.d!, "base64url");
  const publicKey = Buffer.from(jwk.x!, "base64url");
  const body = Buffer.concat([
    Buffer.from("openssh-key-v1\0"),
    ...[cipher, "none", ""].map(field),
    Buffer.from([0, 0, 0, 1]),
    field(Buffer.concat([field("ssh-ed25519"), field(publicKey)])),
    field(
      Buffer.concat([
        Buffer.alloc(8),
        field("ssh-ed25519"),
        field(publicKey),
        field(Buffer.concat([seed, publicKey])),
        field("comment"),
        Buffer.from([1, 2, 3]),
      ]),
    ),
  ]);
  return Redacted.make(
    `-----BEGIN OPENSSH PRIVATE KEY-----\n${body.toString("base64").replace(/.{70}/g, "$&\n")}\n-----END OPENSSH PRIVATE KEY-----\n`,
  );
};

const makeRelease = Effect.fn(function* (embeddedVersion = VERSION, trademarks = "") {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folder = yield* fileSystem.makeTempDirectoryScoped({ prefix: "cq-signing-" });
  const installer = path.join(folder, `codeQomposer-Setup-${VERSION}-x64.exe`);
  const contents = Buffer.concat([
    Buffer.from("MZ stub"),
    Buffer.from(
      `ProductVersion\0\0${embeddedVersion}\0LegalTrademarks\0${trademarks}\0`,
      "utf16le",
    ),
    Buffer.from("payload"),
  ]);
  yield* fileSystem.writeFile(installer, contents);
  const sha256 = NodeCrypto.createHash("sha256").update(contents).digest("hex");
  yield* fileSystem.writeFileString(
    path.join(folder, "SHA256SUMS.txt"),
    `${sha256}  ${path.basename(installer)}\n`,
  );
  yield* fileSystem.writeFileString(
    path.join(folder, "RELEASE_NOTES.json"),
    JSON.stringify({ version: VERSION, notes: [{ title: "One", detail: "First." }] }),
  );
  return {
    folder,
    installer,
    feed: path.join(folder, "latest.yml"),
  };
});

it.layer(NodeServices.layer)("update signing", (it) => {
  it.effect("signs a release that verifies until its installer or feed changes", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const release = yield* makeRelease();
      const key = yield* readSigningKey(openSshKey());
      const { publicKey } = key;
      const sign = (trustedKeys: ReadonlyArray<string>, mockUrl?: string) =>
        inspectInstaller(release.installer).pipe(
          Effect.flatMap((installer) =>
            writeSignedFeed({ installer, key, output: release.feed, trustedKeys, mockUrl }),
          ),
        );
      assert.include((yield* Effect.flip(sign([]))).message, "trustedUpdateKeys");
      assert.include(
        (yield* Effect.flip(sign([publicKey], "http://localhost:3000"))).message,
        "signs releases",
      );
      assert.isFalse(yield* fileSystem.exists(release.feed));

      yield* sign([publicKey]);
      const verify = (trust = releaseUpdateTrust([publicKey])) =>
        verifySignedFeed({ feed: release.feed, installer: release.installer, trust });
      assert.equal((yield* verify()).version, VERSION);
      const feed = yield* fileSystem.readFileString(release.feed);
      assert.include(
        feed,
        "https://github.com/ExtraHighEffort-Labs/codeQomposer/releases/download/v0.1.0/codeQomposer-Setup-0.1.0-x64.exe",
      );
      assert.include(feed, "- One: First.");
      // A release build never accepts a feed signed for a local test server, or the reverse.
      yield* Effect.flip(verify(mockUpdateTrust({ publicKey, url: "http://localhost:3000" })));

      yield* fileSystem.writeFileString(release.feed, feed.replace(/"size": \d+/, '"size": 1'));
      assert.equal((yield* Effect.flip(verify()))._tag, "UpdateSignatureError");
      yield* fileSystem.writeFileString(release.feed, feed);
      yield* fileSystem.writeFileString(release.installer, "swapped");
      assert.include((yield* Effect.flip(verify())).message, "SHA256SUMS.txt");
      yield* fileSystem.remove(path.join(release.folder, "SHA256SUMS.txt"));
      assert.include((yield* Effect.flip(verify())).message, "SHA256SUMS.txt");
    }),
  );

  it.effect("refuses an installer built for another version or named for an older app", () =>
    Effect.gen(function* () {
      const release = yield* makeRelease("0.1.1");
      assert.include(
        (yield* Effect.flip(inspectInstaller(release.installer))).message,
        "version inside the installer",
      );
      const path = yield* Path.Path;
      for (const name of [
        "codeQomposer-Setup-0.0.34-myharness-d-x64.exe",
        "myHarness-Preview-Setup-0.1.11-myharness-preview.29-x64.exe",
        "codeQomposer-Setup-0.0.99-x64.exe",
        "codeQomposer-Setup-v0.1.0-x64.exe",
        "codeQomposer-Setup-0.1.0-beta.1-x64.exe",
      ]) {
        const refused = yield* Effect.flip(inspectInstaller(path.join(release.folder, name)));
        assert.include(refused.message, "must be named", name);
      }
    }),
  );

  it.effect("never takes a test or local build for a release, or a release for a test build", () =>
    Effect.gen(function* () {
      const mock = yield* makeRelease(VERSION, MOCK_UPDATE_BUILD_MARK);
      const release = yield* makeRelease();
      assert.include(
        (yield* Effect.flip(inspectInstaller(mock.installer))).message,
        "never publish it",
      );
      assert.include(
        (yield* Effect.flip(inspectInstaller(release.installer, "mock"))).message,
        "is a release build",
      );
      assert.equal((yield* inspectInstaller(mock.installer, "mock")).version, VERSION);
      // The fixture carries the release name and a matching checksum, like a renamed local build.
      const local = yield* makeRelease(VERSION, LOCAL_BUILD_MARK);
      for (const target of ["release", "mock"] as const) {
        assert.include(
          (yield* Effect.flip(inspectInstaller(local.installer, target))).message,
          "--local-fast-compression",
          target,
        );
      }
    }),
  );

  it.effect("refuses a key it cannot read, without quoting it", () =>
    Effect.gen(function* () {
      for (const pem of [openSshKey("aes256-ctr"), Redacted.make("not a key")]) {
        const error = yield* Effect.flip(readSigningKey(pem));
        assert.equal(
          error.message,
          "The key is not an Ed25519 key in OpenSSH format without a passphrase.",
        );
        assert.isUndefined(error.cause);
      }
    }),
  );
});
