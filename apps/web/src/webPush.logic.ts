import type { WebPushSubscribeInput } from "@t3tools/contracts";

import { base64Bytes } from "./lib/base64";

interface WebPushServer {
  /** The server's key, base64url. */
  readonly publicKey: () => Promise<string>;
  readonly isSubscribed: (endpoint: string) => Promise<boolean>;
  readonly subscribe: (input: WebPushSubscribeInput) => Promise<unknown>;
}

const sameBytes = (left: ArrayBuffer | null, right: Uint8Array) => {
  if (left === null || left.byteLength !== right.length) return false;
  return new Uint8Array(left).every((byte, index) => byte === right[index]);
};

/** Leaves this browser subscribed under the server's key, and the server holding it. */
export async function subscribeThisBrowser(
  pushManager: Pick<PushManager, "getSubscription" | "subscribe">,
  server: WebPushServer,
  completions: boolean,
): Promise<void> {
  const publicKey = await server.publicKey();
  const key = base64Bytes(publicKey.replaceAll("-", "+").replaceAll("_", "/"));
  let subscription = await pushManager.getSubscription();
  if (subscription) {
    // One made for another key, or that the server dropped, cannot be repaired.
    const usable =
      sameBytes(subscription.options.applicationServerKey, key) &&
      (await server.isSubscribed(subscription.endpoint));
    if (!usable) {
      await subscription.unsubscribe();
      subscription = null;
    }
  }
  subscription ??= await pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: key,
  });
  const { keys } = subscription.toJSON();
  // Sent even when already known: it moves the subscription to this signed-in session.
  await server.subscribe({
    endpoint: subscription.endpoint,
    p256dh: keys?.p256dh ?? "",
    auth: keys?.auth ?? "",
    completions,
  });
}
