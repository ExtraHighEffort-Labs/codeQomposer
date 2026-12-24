// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect Crypto has no ECDH, HKDF or ES256.
import * as NodeCrypto from "node:crypto";

const CURVE = "prime256v1";
const RECORD_SIZE = 4096;
const BASE64_URL = /^[A-Za-z0-9_-]+={0,2}$/;

const base64Url = (bytes: Uint8Array | string) => Buffer.from(bytes).toString("base64url");

// The server only talks to browser push services, so a subscription cannot aim it anywhere else.
const PUSH_SERVICE_HOSTS = new Set(["fcm.googleapis.com"]);
const PUSH_SERVICE_DOMAINS = [
  ".push.services.mozilla.com",
  ".push.apple.com",
  ".notify.windows.com",
];

/** The endpoint's URL when it belongs to a known push service, otherwise null. */
export function pushServiceUrl(endpoint: string): URL | null {
  if (!URL.canParse(endpoint)) return null;
  const url = new URL(endpoint);
  const known =
    PUSH_SERVICE_HOSTS.has(url.hostname) ||
    PUSH_SERVICE_DOMAINS.some((domain) => url.hostname.endsWith(domain));
  return known &&
    url.protocol === "https:" &&
    url.port === "" &&
    url.username === "" &&
    url.password === ""
    ? url
    : null;
}

/** A browser's keys, or null when they are not a P-256 point and a 16-byte secret. */
export function subscriptionKeys(input: { readonly p256dh: string; readonly auth: string }) {
  if (!BASE64_URL.test(input.p256dh) || !BASE64_URL.test(input.auth)) return null;
  const p256dh = Buffer.from(input.p256dh, "base64url");
  const auth = Buffer.from(input.auth, "base64url");
  if (p256dh.length !== 65 || p256dh[0] !== 4 || auth.length !== 16) return null;
  try {
    // Throws for a point that is not on the curve.
    NodeCrypto.ECDH.convertKey(p256dh, CURVE);
  } catch {
    return null;
  }
  return { p256dh, auth };
}

export function generatePrivateKey(): Buffer {
  const ecdh = NodeCrypto.createECDH(CURVE);
  ecdh.generateKeys();
  const key = ecdh.getPrivateKey();
  // A JWK needs all 32 bytes, and leading zeros are dropped here.
  return Buffer.concat([Buffer.alloc(32 - key.length), key]);
}

/** The uncompressed public point of a P-256 private key. */
export function publicKeyOf(privateKey: Uint8Array): Buffer {
  const ecdh = NodeCrypto.createECDH(CURVE);
  ecdh.setPrivateKey(privateKey);
  return ecdh.getPublicKey();
}

const hkdf = (key: Uint8Array, salt: Uint8Array, info: Uint8Array | string, length: number) =>
  Buffer.from(NodeCrypto.hkdfSync("sha256", key, salt, info, length));

/** One `aes128gcm` record for one browser (RFC 8291 over RFC 8188). Keys and salt are single use. */
export function encryptPushPayload(input: {
  readonly plaintext: Uint8Array;
  readonly p256dh: Uint8Array;
  readonly auth: Uint8Array;
  readonly salt: Uint8Array;
  readonly senderPrivateKey: Uint8Array;
}): Buffer {
  const sender = NodeCrypto.createECDH(CURVE);
  sender.setPrivateKey(input.senderPrivateKey);
  const senderPublic = sender.getPublicKey();
  const secret = sender.computeSecret(input.p256dh);
  const keyMaterial = hkdf(
    secret,
    input.auth,
    Buffer.concat([Buffer.from("WebPush: info\0"), input.p256dh, senderPublic]),
    32,
  );
  const cipher = NodeCrypto.createCipheriv(
    "aes-128-gcm",
    hkdf(keyMaterial, input.salt, "Content-Encoding: aes128gcm\0", 16),
    hkdf(keyMaterial, input.salt, "Content-Encoding: nonce\0", 12),
  );
  const header = Buffer.alloc(5);
  header.writeUInt32BE(RECORD_SIZE, 0);
  header.writeUInt8(senderPublic.length, 4);
  return Buffer.concat([
    input.salt,
    header,
    senderPublic,
    // 0x02 marks the last record.
    cipher.update(Buffer.concat([input.plaintext, Buffer.from([2])])),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
}

/** The VAPID `Authorization` header (RFC 8292). */
export function vapidAuthorization(input: {
  readonly privateKey: Uint8Array;
  readonly audience: string;
  readonly subject: string;
  /** Seconds since the epoch. */
  readonly expiresAt: number;
}): string {
  const publicKey = publicKeyOf(input.privateKey);
  const unsigned = [
    { typ: "JWT", alg: "ES256" },
    { aud: input.audience, exp: input.expiresAt, sub: input.subject },
  ]
    .map((part) => base64Url(JSON.stringify(part)))
    .join(".");
  const signature = NodeCrypto.sign("sha256", Buffer.from(unsigned), {
    key: NodeCrypto.createPrivateKey({
      format: "jwk",
      key: {
        kty: "EC",
        crv: "P-256",
        d: base64Url(input.privateKey),
        x: base64Url(publicKey.subarray(1, 33)),
        y: base64Url(publicKey.subarray(33)),
      },
    }),
    dsaEncoding: "ieee-p1363",
  });
  return `vapid t=${unsigned}.${base64Url(signature)}, k=${base64Url(publicKey)}`;
}

/** Short stand-in for a secret value, for logs and collapse keys. */
export const shortHash = (value: string, length = 12) =>
  NodeCrypto.createHash("sha256").update(value).digest("base64url").slice(0, length);
