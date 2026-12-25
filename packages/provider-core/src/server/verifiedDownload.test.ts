// oxlint-disable effecttsgo/node-builtin-import -- A real proxy and a real archive.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { cliArchiveTarCommand } from "@t3tools/shared/cliRelease";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { FetchHttpClient } from "effect/http";
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";
import * as NodeNet from "node:net";
import * as NodeTls from "node:tls";

import { afterAll, beforeAll } from "vite-plus/test";

import { runInstallCommand, systemEnvironment } from "./managedInstallationCommand.ts";
import { downloadVerified, extractArchive, isSafeArchiveListing } from "./verifiedDownload.ts";

const link = (name: string, target: string) => ({
  name,
  detail: `lrwxrwxrwx  0 user group 0 Dec 09 02:55 ${name} -> ${target}`,
});
const file = (name: string) => ({
  name,
  detail: `-rw-r--r--  0 user group 7 Dec 09 02:55 ${name}`,
});

describe("archive listings", () => {
  it.each([
    { entries: [file("node-v24/bin/node"), file("node-v24/a b.txt")], safe: true },
    {
      entries: [link("node-v24/bin/npm", "../lib/node_modules/npm/bin/npm-cli.js")],
      links: true,
      safe: true,
    },
    { entries: [link("node-v24/bin/npm", "../lib/npm")], safe: false },
    // One level above the folder that remains once the archive's top folder is dropped.
    { entries: [link("node-v24/bin/npm", "../../secrets")], links: true, safe: false },
    { entries: [link("node-v24/bin/npm", "/etc/passwd")], links: true, safe: false },
    { entries: [link("node-v24/bin/npm", "x/../../../etc")], links: true, safe: false },
    { entries: [link("node-v24/up", "bin"), file("node-v24/UP/node")], links: true, safe: false },
    { entries: [file("../escape")], safe: false },
    { entries: [file("/etc/passwd")], safe: false },
    { entries: [file("C:/Windows/x")], safe: false },
    { entries: [file("a\\..\\b")], safe: false },
    { entries: [file("a/nul.txt")], platform: "win32", safe: false },
    { entries: [file("a/x.")], platform: "win32", safe: false },
    {
      entries: [
        { name: "a/b", detail: "hrw-r--r--  0 user group 0 Dec 09 02:55 a/b link to /etc/passwd" },
      ],
      links: true,
      safe: false,
    },
    { entries: [{ name: "a/dev", detail: "crw-r--r--  0 root root 1,3 a/dev" }], safe: false },
    { entries: [], safe: false },
  ] as const)("$entries is safe: $safe", (row) => {
    assert.strictEqual(
      isSafeArchiveListing({
        names: row.entries.map(({ name }) => name),
        details: row.entries.map(({ detail }) => detail),
        platform: "platform" in row ? row.platform : "linux",
        stripComponents: 1,
        allowRelativeLinks: "links" in row,
      }),
      row.safe,
    );
  });
});

describe("extraction", () => {
  // Windows' tar cannot open a path with characters outside the system code page.
  it.live.each(["plain", "Иван Петров", "张伟", "Łukasz"])(
    "unpacks below a folder named %s",
    (name) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const platform = yield* HostProcess.Platform;
        const environment = yield* HostProcess.Environment;
        const root = `${yield* fs.makeTempDirectoryScoped({ prefix: "cq-extract-" })}/${name}`;
        yield* fs.makeDirectory(`${root}/top/bin`, { recursive: true });
        yield* fs.makeDirectory(`${root}/out`);
        yield* fs.writeFileString(`${root}/top/bin/program`, "works");
        yield* runInstallCommand({
          operation: "test",
          command: cliArchiveTarCommand(platform, environment),
          args: ["-czf", "archive.tar.gz", "top"],
          cwd: root,
          env: systemEnvironment(environment, platform),
          timeout: "1 minute",
          failure: "Could not make the archive.",
          timeoutFailure: "Could not make the archive in time.",
        });
        yield* extractArchive({
          displayName: "Example",
          archive: `${root}/archive.tar.gz`,
          format: "tar.gz",
          destination: `${root}/out`,
          stripComponents: 1,
        });
        assert.strictEqual(yield* fs.readFileString(`${root}/out/bin/program`), "works");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

// Non-secret, self-signed 127.0.0.1 certificate, valid until 2126.
const TEST_KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg3EwCztQysKTvzdcR
g0LWq+axzUd4tHi9PyMdqh7PlGShRANCAARfQpoLgv/tOsHWCLriDza7Ruaey2b7
mR/nS6mLu6W7+agkEqDm0mE3F/ngpPjL4Jj0IGadeMcKNKFRSBgiLdfn
-----END PRIVATE KEY-----
`;
const TEST_CERT = `-----BEGIN CERTIFICATE-----
MIIBsDCCAVagAwIBAgIUWbn2Wt5kTxii1UU57NJMt/wTaUgwCgYIKoZIzj0EAwIw
JDEiMCAGA1UEAwwZdDNjb2RlIG91dGJvdW5kIGh0dHAgdGVzdDAgFw0yNjEwMTEy
MjQyMzZaGA8yMTI2MDkxNzIyNDIzNlowJDEiMCAGA1UEAwwZdDNjb2RlIG91dGJv
dW5kIGh0dHAgdGVzdDBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABF9CmguC/+06
wdYIuuIPNrtG5p7LZvuZH+dLqYu7pbv5qCQSoObSYTcX+eCk+MvgmPQgZp14xwo0
oVFIGCIt1+ejZDBiMB0GA1UdDgQWBBSsekAc30Q/zdIE/tvVDQKJL5oiCDAfBgNV
HSMEGDAWgBSsekAc30Q/zdIE/tvVDQKJL5oiCDAPBgNVHRMBAf8EBTADAQH/MA8G
A1UdEQQIMAaHBH8AAAEwCgYIKoZIzj0EAwIDSAAwRQIgebUrkyP56242EJB7nCV7
A+Ke/q0rNPya3fjQa9O5B+kCIQC1SfmdNaFcNJ4JINlus4FfrRnfKiADS2MIJR9f
99BN0A==
-----END CERTIFICATE-----
`;

/** Serves `contents` itself and, with a password, tunnels like a company proxy. */
const startNetwork = Effect.acquireRelease(
  Effect.promise(async () => {
    const tunnels: Array<string> = [];
    const origin = NodeHttps.createServer({ key: TEST_KEY, cert: TEST_CERT }, (_, response) =>
      response.end("contents"),
    );
    const proxy = NodeHttp.createServer();
    proxy.on("connect", (request, client: NodeNet.Socket) => {
      const [user] = Buffer.from(
        (request.headers["proxy-authorization"] ?? "").replace("Basic ", ""),
        "base64",
      )
        .toString()
        .split(":");
      tunnels.push(`${user} ${request.url}`);
      client.on("error", () => {});
      if (!user) {
        client.end("HTTP/1.1 407 Proxy Authentication Required\r\n\r\n");
        return;
      }
      const upstream = NodeNet.connect(portOf(origin), "127.0.0.1", () => {
        client.write("HTTP/1.1 200 Connection established\r\n\r\n");
        upstream.pipe(client);
        client.pipe(upstream);
      });
      upstream.on("error", () => client.destroy());
    });
    for (const server of [origin, proxy]) {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    }
    return { origin, proxy, tunnels };
  }),
  ({ origin, proxy }) =>
    Effect.sync(() => {
      for (const server of [origin, proxy]) {
        server.close();
        server.closeAllConnections();
      }
    }),
);
const portOf = (server: NodeNet.Server) => (server.address() as NodeNet.AddressInfo).port;

describe("downloads behind a proxy", () => {
  const trusted = NodeTls.getCACertificates("default");
  beforeAll(() => NodeTls.setDefaultCACertificates([...trusted, TEST_CERT]));
  afterAll(() => NodeTls.setDefaultCACertificates(trusted));

  const download = Effect.fn("test.download")(function* (
    settings: (proxy: string) => { readonly env?: NodeJS.ProcessEnv; readonly npmrc?: string },
  ) {
    const fs = yield* FileSystem.FileSystem;
    const network = yield* startNetwork;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "cq-proxy-" });
    const { env = {}, npmrc = "" } = settings(`127.0.0.1:${portOf(network.proxy)}`);
    yield* fs.writeFileString(`${home}/.npmrc`, npmrc);
    const result = yield* downloadVerified({
      displayName: "Example",
      // Only the proxy knows where this leads.
      url: "https://127.0.0.1:65001/file",
      sha256: NodeCrypto.createHash("sha256").update("contents").digest("hex"),
      maxBytes: 100,
      destination: `${home}/file`,
    }).pipe(
      Effect.provideService(HostProcess.Environment, env),
      Effect.provideService(HostProcess.HomeDirectory, home),
      Effect.match({ onFailure: ({ detail }) => detail, onSuccess: String }),
    );
    return { result, tunnels: network.tunnels };
  });
  const layer = Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer);

  it.live.each<{
    readonly name: string;
    readonly settings: Parameters<typeof download>[0];
    readonly expected: string;
    readonly tunnels: ReadonlyArray<string>;
  }>([
    {
      name: "the usual variables",
      settings: (proxy) => ({ env: { HTTPS_PROXY: `http://me:secret@${proxy}` } }),
      expected: "8",
      tunnels: ["me 127.0.0.1:65001"],
    },
    {
      name: "npm's settings",
      settings: (proxy) => ({ npmrc: `proxy="http://me:secret@${proxy}"\n` }),
      expected: "8",
      tunnels: ["me 127.0.0.1:65001"],
    },
    {
      name: "NO_PROXY",
      settings: (proxy) => ({ env: { https_proxy: proxy, NO_PROXY: "127.0.0.1" } }),
      expected: "the proxy set in HTTPS_PROXY",
      tunnels: [],
    },
    {
      name: "a missing sign-in",
      settings: (proxy) => ({ env: { https_proxy: proxy } }),
      expected: "HTTP 407",
      tunnels: [" 127.0.0.1:65001"],
    },
    {
      name: "a proxy it cannot use",
      settings: () => ({ npmrc: "https-proxy=pac+http://proxy.example/proxy.pac" }),
      expected: "cannot use the proxy set in your npm settings",
      tunnels: [],
    },
    { name: "no proxy", settings: () => ({}), expected: "set HTTPS_PROXY", tunnels: [] },
  ])("follows $name", ({ settings, expected, tunnels }) =>
    Effect.gen(function* () {
      const answer = yield* download(settings);
      assert.include(answer.result, expected);
      assert.notInclude(answer.result, "secret");
      assert.deepEqual(answer.tunnels, tunnels);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});
