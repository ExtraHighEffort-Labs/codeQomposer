// oxlint-disable effecttsgo/node-builtin-import -- Ed25519 verification and streaming hashes run in the desktop main process and scripts, never in a browser.
import * as NodeCrypto from "node:crypto";

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { cliReleaseAssetUrl } from "./cliRelease.ts";
import { codeQomposer, isCodeQomposerRelease } from "./releaseResource.ts";

/**
 * Ed25519 public keys (SPKI, base64) that may sign an update: the current key, then the spare.
 * While this is empty, builds carry no feed and updates stay off. `scripts/update-signing.ts public-key`
 * prints the value to add. Private keys never belong in the repository.
 */
export const trustedUpdateKeys: ReadonlyArray<string> = [
  "MCowBQYDK2VwAyEAnBJiEuC7b6BFRPIRnYukdsHazQAzoS4NVtTNaoj+PxU=",
  "MCowBQYDK2VwAyEAeGhfluSv2QPYQ1CW/saSRx4Iw2+y1jLOtEgSUbippB0=",
];

const FORMAT = 1;
export const desktopInstallerFileName = (version: string) =>
  `codeQomposer-Setup-${version}-x64.exe`;

/** Written into a test build's version resource, so the signing script cannot take it for a release. */
export const MOCK_UPDATE_BUILD_MARK = "codeQomposer test build for mock updates";
/** The same for a --local-fast-compression build. Plain ASCII, so NSIS escaping cannot alter it. */
export const LOCAL_BUILD_MARK = "codeQomposer local build, not a release";

export interface SignedUpdate {
  readonly version: string;
  readonly size: number;
  readonly sha512: string;
  readonly releaseDate: string;
}

export interface UpdateTrust {
  readonly keys: ReadonlyArray<string>;
  /** The only address an update of this version may download from. */
  readonly installerUrl: (version: string) => string;
}

export const releaseUpdateTrust = (keys: ReadonlyArray<string>): UpdateTrust => ({
  keys,
  installerUrl: (version) => cliReleaseAssetUrl(version, desktopInstallerFileName(version)),
});

/** For test builds only: one development key, and installers beside the manifest on a local server. */
export const mockUpdateTrust = (mock: {
  readonly publicKey: string;
  readonly url: string;
}): UpdateTrust => ({
  keys: [mock.publicKey],
  installerUrl: (version) => `${mock.url}/${desktopInstallerFileName(version)}`,
});

const UpdateManifest = Schema.Struct({
  version: Schema.String,
  files: Schema.Array(
    Schema.Struct({ url: Schema.String, sha512: Schema.String, size: Schema.Int }),
  ),
  releaseDate: Schema.String,
  codeQomposerSignature: Schema.Struct({
    format: Schema.Literal(FORMAT),
    keyId: Schema.String,
    value: Schema.String,
  }),
});
const decodeUpdateManifest = Schema.decodeUnknownOption(UpdateManifest);

export class UpdateSignatureError extends Schema.TaggedError<UpdateSignatureError>()(
  "UpdateSignatureError",
  { reason: Schema.Literals(["malformed", "wrong-file", "unknown-key", "bad-signature"]) },
) {
  override get message(): string {
    return "This update could not be verified as a codeQomposer release, so it was not used. Your current version keeps working.";
  }
}
export const isUpdateSignatureError = Schema.is(UpdateSignatureError);

const publicKeyOf = (key: string) =>
  NodeCrypto.createPublicKey({ key: Buffer.from(key, "base64"), format: "der", type: "spki" });

export function isUpdatePublicKey(key: string): boolean {
  try {
    return publicKeyOf(key).asymmetricKeyType === "ed25519";
  } catch {
    return false;
  }
}

export const updateKeyId = (key: string) =>
  NodeCrypto.createHash("sha256").update(Buffer.from(key, "base64")).digest("hex").slice(0, 16);

// A JSON array keeps field boundaries unambiguous, so no two updates share the same bytes.
const signedBytes = (update: SignedUpdate) =>
  Buffer.from(
    JSON.stringify([
      "codeqomposer-update",
      FORMAT,
      codeQomposer.appId,
      update.version,
      "win32",
      "x64",
      desktopInstallerFileName(update.version),
      update.size,
      update.sha512,
      update.releaseDate,
    ]),
  );

/** The feed file, without release notes. The signature covers everything but the notes and the URL. */
export function signUpdateManifest(
  update: SignedUpdate,
  privateKey: NodeCrypto.KeyObject,
  trust: UpdateTrust,
): typeof UpdateManifest.Type {
  const publicKey = NodeCrypto.createPublicKey(privateKey)
    .export({ type: "spki", format: "der" })
    .toString("base64");
  return {
    version: update.version,
    files: [{ url: trust.installerUrl(update.version), sha512: update.sha512, size: update.size }],
    releaseDate: update.releaseDate,
    codeQomposerSignature: {
      format: FORMAT,
      keyId: updateKeyId(publicKey),
      value: NodeCrypto.sign(null, signedBytes(update), privateKey).toString("base64"),
    },
  };
}

/** Accepts one installer, at its own release address, signed by a trusted key. */
export function verifyUpdateManifest(
  manifest: unknown,
  trust: UpdateTrust,
): Result.Result<SignedUpdate, UpdateSignatureError> {
  const refuse = (reason: UpdateSignatureError["reason"]) =>
    Result.fail(new UpdateSignatureError({ reason }));
  const decoded = Option.getOrUndefined(decodeUpdateManifest(manifest));
  if (decoded === undefined || !isCodeQomposerRelease(decoded.version)) {
    return refuse("malformed");
  }
  const raw = manifest as { readonly files: ReadonlyArray<object>; readonly packages?: unknown };
  const [file, ...others] = decoded.files;
  // electron-updater also acts on `packages` and per-file extras such as isAdminRightsRequired.
  if (
    file === undefined ||
    others.length > 0 ||
    raw.packages !== undefined ||
    Object.keys(raw.files[0] ?? {}).length !== 3 ||
    file.url !== trust.installerUrl(decoded.version)
  ) {
    return refuse("wrong-file");
  }
  const { keyId, value } = decoded.codeQomposerSignature;
  const key = trust.keys.find((candidate) => updateKeyId(candidate) === keyId);
  if (key === undefined || !isUpdatePublicKey(key)) return refuse("unknown-key");
  const update: SignedUpdate = {
    version: decoded.version,
    size: file.size,
    sha512: file.sha512,
    releaseDate: decoded.releaseDate,
  };
  return NodeCrypto.verify(
    null,
    signedBytes(update),
    publicKeyOf(key),
    Buffer.from(value, "base64"),
  )
    ? Result.succeed(update)
    : refuse("bad-signature");
}

export const hashInstaller = Effect.fn("updateManifest.hashInstaller")(function* (path: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const sha512 = NodeCrypto.createHash("sha512");
  const sha256 = NodeCrypto.createHash("sha256");
  let size = 0;
  yield* fileSystem.stream(path, { chunkSize: 1024 * 1024 }).pipe(
    Stream.runForEach((chunk) =>
      Effect.sync(() => {
        sha512.update(chunk);
        sha256.update(chunk);
        size += chunk.byteLength;
      }),
    ),
  );
  return { size, sha512: sha512.digest("base64"), sha256: sha256.digest("hex") };
});
