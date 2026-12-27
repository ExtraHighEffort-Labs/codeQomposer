// oxlint-disable effecttsgo/node-builtin-import -- signs the exact bytes an installed app checks.
import * as NodeCrypto from "node:crypto";

import { assert, describe, it } from "@effect/vitest";
import * as Result from "effect/Result";

import { releaseUpdateTrust, updateKeyId, verifyUpdateManifest } from "./updateManifest.ts";

const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("ed25519");
const key = publicKey.export({ type: "spki", format: "der" }).toString("base64");
const releaseDate = "2026-12-26T00:00:00.000Z";

/** A feed signed over literal fields, so a change to what installed apps verify shows up here. */
const signedFeed = (version: string, appId = "com.codeqomposer.app") => {
  const name = `codeQomposer-Setup-${version}-x64.exe`;
  const fields = [
    "codeqomposer-update",
    1,
    appId,
    version,
    "win32",
    "x64",
    name,
    7,
    "digest",
    releaseDate,
  ];
  return {
    version,
    files: [
      {
        url: `https://github.com/ExtraHighEffort-Labs/codeQomposer/releases/download/v${version}/${name}`,
        sha512: "digest",
        size: 7,
      },
    ],
    releaseDate,
    codeQomposerSignature: {
      format: 1,
      keyId: updateKeyId(key),
      value: NodeCrypto.sign(null, Buffer.from(JSON.stringify(fields)), privateKey).toString(
        "base64",
      ),
    },
  };
};
const verify = (feed: unknown) =>
  Result.match(verifyUpdateManifest(feed, releaseUpdateTrust([key])), {
    onSuccess: ({ version }) => version,
    onFailure: ({ reason }) => reason,
  });

describe("verifyUpdateManifest", () => {
  it("accepts a release signed for this app and refuses one signed for the older app", () => {
    assert.equal(verify(signedFeed("0.1.0")), "0.1.0");
    assert.equal(verify(signedFeed("0.1.0", "com.myharness.preview")), "bad-signature");
  });

  it.each([
    "0.0.34-myharness-d",
    "0.1.11-myharness-preview.29",
    "0.0.99",
    "0.1.0-beta.1",
    "0.1.0+build",
    "v0.1.0",
    "0.01.0",
  ])("refuses version %s even when signed", (version) => {
    assert.equal(verify(signedFeed(version)), "malformed");
  });
});
