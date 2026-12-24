import type { HttpServer } from "effect/http";
import type * as NetAddress from "effect/net/NetAddress";

/**
 * Where a test client reaches a server listening on every address. IPv4 always answers, while some
 * CI containers have no IPv6 loopback, so the listener's own `[::]` cannot be dialled there.
 */
export const loopbackOrigin = (server: HttpServer.HttpServer["Service"], scheme: "http" | "ws") =>
  `${scheme}://127.0.0.1:${(server.address as NetAddress.InetAddress).port}`;
