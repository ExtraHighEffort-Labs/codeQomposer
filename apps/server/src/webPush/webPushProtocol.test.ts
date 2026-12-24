// oxlint-disable-next-line effecttsgo/node-builtin-import -- Verifies the signature with Node's own P-256.
import * as NodeCrypto from "node:crypto";

import { describe, expect, it } from "@effect/vitest";

import {
  encryptPushPayload,
  generatePrivateKey,
  publicKeyOf,
  pushServiceUrl,
  subscriptionKeys,
  vapidAuthorization,
} from "./webPushProtocol.ts";

const bytes = (text: string) => Buffer.from(text, "base64url");
const json = (part: string) => JSON.parse(bytes(part).toString("utf8"));

// RFC 8291, Appendix A.
const BROWSER = {
  p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
};
const SENDER_PRIVATE_KEY = "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw";
const SALT = "DGv6ra1nlYgDCS1FRnbzlw";
const MESSAGE =
  "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN";

describe("web push protocol", () => {
  it("encrypts the RFC 8291 example exactly", () => {
    const keys = subscriptionKeys(BROWSER);
    expect(keys).not.toBeNull();
    expect(
      encryptPushPayload({
        plaintext: Buffer.from("When I grow up, I want to be a watermelon"),
        ...keys!,
        salt: bytes(SALT),
        senderPrivateKey: bytes(SENDER_PRIVATE_KEY),
      }).toString("base64url"),
    ).toBe(MESSAGE);
  });

  it("signs the push service's origin and an expiry with the server's key", () => {
    const privateKey = generatePrivateKey();
    const header = vapidAuthorization({
      privateKey,
      audience: "https://fcm.googleapis.com",
      subject: "mailto:webpush@codeqomposer.invalid",
      expiresAt: 1234,
    });
    const [, token, key] = /^vapid t=([^,]+), k=(.+)$/.exec(header)!;
    const [head, claims, signature] = token!.split(".");
    const publicKey = publicKeyOf(privateKey);

    expect(key).toBe(publicKey.toString("base64url"));
    expect(json(head!)).toEqual({ typ: "JWT", alg: "ES256" });
    expect(json(claims!)).toEqual({
      aud: "https://fcm.googleapis.com",
      exp: 1234,
      sub: "mailto:webpush@codeqomposer.invalid",
    });
    expect(
      NodeCrypto.verify(
        "sha256",
        Buffer.from(`${head}.${claims}`),
        {
          key: NodeCrypto.createPublicKey({
            format: "jwk",
            key: {
              kty: "EC",
              crv: "P-256",
              x: publicKey.subarray(1, 33).toString("base64url"),
              y: publicKey.subarray(33).toString("base64url"),
            },
          }),
          dsaEncoding: "ieee-p1363",
        },
        bytes(signature!),
      ),
    ).toBe(true);
  });

  it.each([
    ["https://fcm.googleapis.com/fcm/send/abc", true],
    ["https://updates.push.services.mozilla.com/wpush/v2/abc", true],
    ["https://web.push.apple.com/abc", true],
    ["https://wns2-by3p.notify.windows.com/w/?token=abc", true],
    ["http://fcm.googleapis.com/fcm/send/abc", false],
    ["https://fcm.googleapis.com:8443/fcm/send/abc", false],
    ["https://user:pass@fcm.googleapis.com/fcm/send/abc", false],
    ["https://fcm.googleapis.com.attacker.example/abc", false],
    ["https://attackernotify.windows.com/abc", false],
    ["https://push.apple.com.attacker.example/abc", false],
    ["https://127.0.0.1/abc", false],
    ["not a url", false],
  ])("sends to %s: %s", (endpoint, allowed) => {
    expect(pushServiceUrl(endpoint) !== null).toBe(allowed);
  });

  it("refuses keys that are not a curve point and a 16-byte secret", () => {
    const offCurve = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]);
    for (const keys of [
      { ...BROWSER, p256dh: offCurve.toString("base64url") },
      { ...BROWSER, p256dh: BROWSER.p256dh.slice(4) },
      { ...BROWSER, auth: "c2hvcnQ" },
      { ...BROWSER, auth: "not base64url!" },
    ]) {
      expect(subscriptionKeys(keys)).toBeNull();
    }
  });
});
