import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { FetchHttpClient } from "effect/http";
import * as NodeModule from "node:module";
import type * as Undici from "undici";

const NETWORK_KEYS = new Set(["proxy", "https-proxy", "http-proxy", "noproxy", "cafile", "ca"]);
const NETWORK_ENV_KEYS = new Set([
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "PROXY",
  "NODE_EXTRA_CA_CERTS",
  "NODE_USE_SYSTEM_CA",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
]);
const PROXY_PROTOCOLS = new Set(["http:", "https:", "socks:", "socks5:"]);

const npmConfigKey = (name: string) =>
  /^npm_config_/iu.test(name)
    ? name
        .slice("npm_config_".length)
        .replace(/(?!^)_/gu, "-")
        .toLowerCase()
    : null;

/** Proxy and certificate variables, in both their plain and `npm_config_` forms. */
export function npmNetworkEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(environment).filter(
      ([name, value]) =>
        value !== undefined &&
        (NETWORK_ENV_KEYS.has(name.toUpperCase()) || NETWORK_KEYS.has(npmConfigKey(name) ?? "")),
    ),
  );
}

/**
 * The proxy and certificate lines of a user's `.npmrc`. Everything else, such as registries,
 * tokens and script settings, is left out: the install must match its lockfile on every machine.
 */
export function npmNetworkConfig(
  contents: string,
  environment: NodeJS.ProcessEnv,
  homeDirectory: string,
): string {
  const lines: Array<string> = [];
  for (const line of contents.split(/\r?\n/u)) {
    const match = /^\s*([\w-]+)(\[\])?\s*=\s*(.*)$/u.exec(line);
    if (!match || !NETWORK_KEYS.has(match[1] ?? "")) continue;
    const value = (match[3] ?? "")
      .replace(
        /(?<!\\)\$\{([^}]+)\}/gu,
        (reference, name: string) => environment[name] ?? reference,
      )
      // npm would expand `~` to its own, isolated home.
      .replace(/^(["']?)~(?=[\\/])/u, (_, quote: string) => quote + homeDirectory);
    lines.push(`${match[1]}${match[2] ?? ""}=${value}`);
  }
  return lines.length > 0 ? `${lines.join("\n")}\n` : "";
}

/** The network lines of npm's global settings and of the user's own, which win. */
export const readNpmNetworkConfig = Effect.fn("managedInstallation.readNpmNetworkConfig")(
  function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const platform = yield* HostProcess.Platform;
    const environment = yield* HostProcess.Environment;
    const homeDirectory = yield* HostProcess.HomeDirectory;
    const hostConfig = (name: string) =>
      Object.entries(environment).find(([key]) => npmConfigKey(key) === name)?.[1];
    const read = (file: string | null) =>
      file === null
        ? Effect.succeed("")
        : fs.readFileString(file).pipe(
            Effect.map((contents) => npmNetworkConfig(contents, environment, homeDirectory)),
            Effect.orElseSucceed(() => ""),
          );
    const appData = environment["APPDATA"];
    return {
      global: yield* read(
        hostConfig("globalconfig") ??
          (platform === "win32" && appData ? path.join(appData, "npm", "etc", "npmrc") : null),
      ),
      user: yield* read(hostConfig("userconfig") ?? path.join(homeDirectory, ".npmrc")),
    };
  },
);

interface DownloadProxy {
  readonly source: "environment" | "npm";
  /** Null when codeQomposer cannot use the configured address, so it connects directly. */
  readonly addresses: { readonly http: string; readonly https: string } | null;
  readonly noProxy: string;
}

function proxyAddress(value: string): string | null {
  // curl and most companies' setup guides accept a bare `host:port`.
  const url = URL.parse(value.includes("://") ? value : `http://${value}`);
  return url?.hostname &&
    PROXY_PROTOCOLS.has(url.protocol) &&
    !/%(?![\da-f]{2})/iu.test(url.username + url.password)
    ? url.href
    : null;
}

/** The proxy variables every tool understands, or else the ones npm was given. */
export function resolveDownloadProxy(
  environment: NodeJS.ProcessEnv,
  npmConfig: { readonly global: string; readonly user: string },
): DownloadProxy | null {
  const variable = (name: string) => {
    const matches = Object.entries(environment).filter(
      ([key, value]) => key.toUpperCase() === name && value?.trim(),
    );
    return (matches.find(([key]) => key === name.toLowerCase()) ?? matches[0])?.[1]?.trim();
  };
  const npm = new Map<string, string>();
  const setNpm = (key: string, raw: string) => {
    const value = raw.trim().replace(/^(["'])(.*)\1$/u, "$2");
    if (value === "" || value === "null" || value === "false") npm.delete(key);
    else npm.set(key, value);
  };
  for (const line of `${npmConfig.global}${npmConfig.user}`.split("\n")) {
    const separator = line.indexOf("=");
    if (separator > 0) setNpm(line.slice(0, separator), line.slice(separator + 1));
  }
  for (const [name, value] of Object.entries(environment)) {
    const key = npmConfigKey(name);
    if (key && value !== undefined) setNpm(key, value);
  }
  const all = variable("ALL_PROXY");
  const npmHttp = npm.get("proxy") ?? npm.get("http-proxy");
  const candidates = [
    {
      source: "environment",
      http: variable("HTTP_PROXY") ?? all,
      https: variable("HTTPS_PROXY") ?? all,
    },
    { source: "npm", http: npmHttp, https: npm.get("https-proxy") ?? npmHttp },
  ] as const;
  const chosen = candidates.find(({ http, https }) => http ?? https);
  if (!chosen) return null;
  const http = chosen.http === undefined ? "" : proxyAddress(chosen.http);
  const https = chosen.https === undefined ? "" : proxyAddress(chosen.https);
  return {
    source: chosen.source,
    addresses: http === null || https === null ? null : { http, https },
    noProxy: [variable("NO_PROXY"), npm.get("noproxy")].filter(Boolean).join(","),
  };
}

export const readDownloadProxy = Effect.fn("managedInstallation.readDownloadProxy")(function* () {
  return resolveDownloadProxy(yield* HostProcess.Environment, yield* readNpmNetworkConfig());
});

// undici stays outside the CLI bundle, so it is loaded from disk, and only behind a proxy.
const requireUndici = NodeModule.createRequire(import.meta.url);

/** Sends the requests `effect` makes with the server's fetch client through `proxy`. */
export const withDownloadProxy = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  proxy: DownloadProxy | null,
): Effect.Effect<A, E, R> => {
  const addresses = proxy?.addresses;
  if (!addresses) return effect;
  return Effect.acquireUseRelease(
    Effect.sync(() => {
      const undici = requireUndici("undici") as typeof Undici;
      const dispatcher = new undici.EnvHttpProxyAgent({
        httpProxy: addresses.http,
        httpsProxy: addresses.https,
        noProxy: proxy.noProxy,
        // Like the server's own dispatcher in outboundHttp.ts, which says why.
        allowH2: false,
        clientFactory: (origin) => new undici.Pool(origin, { allowH2: false }),
      });
      // Node's own fetch can bundle another undici, which refuses this dispatcher.
      const fetch = (input: Undici.RequestInfo, init?: Undici.RequestInit) =>
        undici.fetch(input, { ...init, dispatcher });
      return { dispatcher, fetch: fetch as unknown as typeof globalThis.fetch };
    }),
    ({ fetch }) => effect.pipe(Effect.provideService(FetchHttpClient.Fetch, fetch)),
    ({ dispatcher }) => Effect.promise(() => dispatcher.destroy()),
  );
};

export function describeHttpStatus(displayName: string, status: number): string {
  if (status === 404 || status === 410) {
    return `The ${displayName} download is no longer available (HTTP ${status}). Update codeQomposer, then try again.`;
  }
  if (status === 407) {
    return `Your network's proxy asked for a sign-in (HTTP 407), so ${displayName} was not downloaded. Check the proxy settings, then try again.`;
  }
  if (status === 401 || status === 403 || status === 451) {
    return `The ${displayName} download was refused (HTTP ${status}). A proxy or firewall may be blocking it. Try another network, or try again later.`;
  }
  return `The ${displayName} download server returned HTTP ${status}. Try again later.`;
}

/** What to check after a connection failed, given the proxy that was configured. */
export function describeInterruptedDownload(
  displayName: string,
  proxy: DownloadProxy | null,
  cause?: unknown,
): string {
  const status = proxyStatus(cause);
  if (status === 407) return describeHttpStatus(displayName, status);
  if (status !== undefined) {
    return `Your network's proxy refused the ${displayName} download (HTTP ${status}). Check the proxy settings, or ask whoever runs your network, then try again.`;
  }
  const interrupted = `The ${displayName} download was interrupted.`;
  if (proxy === null) {
    return `${interrupted} Check your internet connection, then try again. If your network needs a proxy, set HTTPS_PROXY and restart codeQomposer first.`;
  }
  const settings =
    proxy.source === "npm" ? "your npm settings" : "HTTPS_PROXY, HTTP_PROXY or ALL_PROXY";
  return proxy.addresses
    ? `${interrupted} Check your internet connection and the proxy set in ${settings}, then try again.`
    : `${interrupted} codeQomposer cannot use the proxy set in ${settings}. Give it an address that starts with http:// or https://, restart codeQomposer and try again.`;
}

/** undici reports a refused tunnel only in the text of its error. */
function proxyStatus(cause: unknown): number | undefined {
  for (let current = cause, depth = 0; depth < 6; depth++) {
    if (typeof current !== "object" || current === null) return undefined;
    const status =
      "message" in current && typeof current.message === "string"
        ? /\bProxy response \((\d{3})\)/u.exec(current.message)?.[1]
        : undefined;
    if (status !== undefined) return Number(status);
    if ("reason" in current && typeof current.reason === "object") current = current.reason;
    else if ("cause" in current) current = current.cause;
    else return undefined;
  }
  return undefined;
}
