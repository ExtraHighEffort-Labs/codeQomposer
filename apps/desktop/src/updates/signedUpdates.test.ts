// oxlint-disable effecttsgo/node-builtin-import -- drives electron-updater's real NsisUpdater against a local server.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  desktopInstallerFileName,
  mockUpdateTrust,
  signUpdateManifest,
} from "@t3tools/shared/updateManifest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type { NsisUpdater } from "electron-updater";
import { vi } from "vite-plus/test";

// electron-updater requires Electron natively, outside vi.mock's reach.
const autoUpdater = vi.hoisted(() => {
  const NodeModule = process.getBuiltinModule("node:module");
  const NodeEvents = process.getBuiltinModule("node:events");
  const require = NodeModule.createRequire(import.meta.url);
  const electronPath = NodeModule.createRequire(require.resolve("electron-updater")).resolve(
    "electron",
  );
  const electronModule = new NodeModule.Module(electronPath);
  electronModule.filename = electronPath;
  electronModule.loaded = true;
  electronModule.exports = {
    app: { isPackaged: true, getVersion: () => "0.1.0" },
    dialog: {},
    autoUpdater: new NodeEvents.EventEmitter(),
  };
  require.cache[electronPath] = electronModule;
  // electron-updater picks its singleton's class by platform when it is first read.
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  try {
    return (require("electron-updater") as typeof import("electron-updater"))
      .autoUpdater as NsisUpdater;
  } finally {
    Object.defineProperty(process, "platform", platform);
  }
});

import * as ElectronUpdater from "../electron/ElectronUpdater.ts";
import * as DesktopUpdates from "./DesktopUpdates.ts";
import { makeHarness } from "./updatesTestHarness.ts";

const requireUpdater = NodeModule.createRequire(
  NodeModule.createRequire(import.meta.url).resolve("electron-updater"),
);
const { NsisUpdater: RealNsisUpdater } = requireUpdater(
  "electron-updater",
) as typeof import("electron-updater");
const runtime = requireUpdater("builder-util-runtime");

class LocalHttpExecutor extends runtime.HttpExecutor {
  createRequest(
    options: NodeHttp.RequestOptions,
    callback: (response: NodeHttp.IncomingMessage) => void,
  ) {
    return NodeHttp.request({ ...options, protocol: "http:" }, callback);
  }
  download(url: URL, destination: string, options: any) {
    return options.cancellationToken.createPromise(
      (resolve: (path: string) => void, reject: (error: Error) => void, onCancel: unknown) => {
        const request = { headers: options.headers };
        runtime.configureRequestUrl(url, request);
        this.doDownload(
          request,
          {
            destination,
            options,
            onCancel,
            callback: (error: Error | null) => (error ? reject(error) : resolve(destination)),
            responseHandler: null,
          },
          0,
        );
      },
    );
  }
}

const development = NodeCrypto.generateKeyPairSync("ed25519");
const stranger = NodeCrypto.generateKeyPairSync("ed25519");
const publicKey = development.publicKey.export({ type: "spki", format: "der" }).toString("base64");
const INSTALLER = Buffer.from("inert installer ".repeat(4096));
const sha512 = NodeCrypto.createHash("sha512").update(INSTALLER).digest("base64");
const REFUSED = "could not be verified";

type Manifest = ReturnType<typeof signUpdateManifest>;

/** A local feed, a cache folder shared by every app started on it, and what they fetched or ran. */
const makeFeed = Effect.gen(function* () {
  const root = yield* Effect.acquireRelease(
    Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "cq-feed-"))),
    (folder) => Effect.promise(() => NodeFSP.rm(folder, { recursive: true, force: true })),
  );
  let body = "";
  let offline = false;
  const requests: string[] = [];
  const server = yield* Effect.acquireRelease(
    Effect.callback<NodeHttp.Server>((resume) => {
      const listening = NodeHttp.createServer((request, response) => {
        const path = (request.url ?? "").split("?")[0] ?? "";
        requests.push(path);
        if (offline) return void request.socket.destroy();
        if (path === "/latest.yml") return void response.end(body);
        if (path.endsWith(".exe")) return void response.end(INSTALLER);
        response.writeHead(404).end();
      });
      listening.listen(0, "127.0.0.1", () => resume(Effect.succeed(listening)));
    }),
    (listening) =>
      Effect.callback<void>((resume) => {
        listening.closeAllConnections();
        listening.close(() => resume(Effect.void));
      }),
  );
  const url = `http://127.0.0.1:${(server.address() as NodeNet.AddressInfo).port}`;
  const trust = mockUpdateTrust({ publicKey, url });
  const feedConfig = `provider: generic\nurl: ${url}\nchannel: latest\nupdaterCacheDirName: cache\n`;
  yield* Effect.promise(() => NodeFSP.writeFile(NodePath.join(root, "app-update.yml"), feedConfig));
  const downloads = yield* FileSystem.FileSystem;
  const spawned: Array<{ readonly command: string; readonly args: ReadonlyArray<string> }> = [];

  return {
    requests,
    spawned,
    installerRequests: () => requests.filter((path) => path.endsWith(".exe")).length,
    signed: (version: string, key = development.privateKey): Manifest =>
      signUpdateManifest(
        { version, size: INSTALLER.length, sha512, releaseDate: "2026-12-25T00:00:00.000Z" },
        key,
        trust,
      ),
    setOffline: (value: boolean) => {
      offline = value;
    },
    serve: (manifest: unknown) => {
      body = typeof manifest === "string" ? manifest : JSON.stringify(manifest);
    },
    /** Starts the updater service over a fresh real NsisUpdater, as a launch of this version does. */
    launch: (appVersion: string, whileStopping: Effect.Effect<void> = Effect.void) => {
      const fresh = new RealNsisUpdater(null, {
        version: appVersion,
        name: "codeQomposer",
        isPackaged: true,
        appUpdateConfigPath: NodePath.join(root, "app-update.yml"),
        userDataPath: root,
        baseCachePath: root,
        whenReady: () => Promise.resolve(),
        quit: () => undefined,
        relaunch: () => undefined,
        onQuit: () => undefined,
      } as never);
      fresh.logger = null;
      // The service holds the singleton, so a new launch gives it a new updater's whole state.
      const updater = Object.assign(autoUpdater, fresh, {
        httpExecutor: new LocalHttpExecutor(),
        // Linux and macOS would otherwise ask for their own feed file.
        _testOnlyOptions: { platform: "win32", isUseDifferentialDownload: false },
        spawnLog: (command: string, args: ReadonlyArray<string>) => {
          spawned.push({ command, args });
          return Promise.resolve(true);
        },
      });
      return {
        updater,
        layer: makeHarness({
          platform: "win32",
          appVersion,
          isCodeQomposerBuild: true,
          // Profiles from before the fork's own numbering can still hold this track.
          savedChannel: "nightly",
          updater: ElectronUpdater.layer,
          stopBackend: whileStopping,
          downloads,
          packagedFiles: {
            "app-update.yml": feedConfig,
            "package.json": JSON.stringify({ codeQomposerMockUpdates: { publicKey, url } }),
          },
        }).layer,
      };
    },
  };
});

const withFile = (manifest: Manifest, file: object) => ({
  ...manifest,
  files: [{ ...manifest.files[0], ...file }],
});

describe("signed updates through electron-updater", () => {
  it.effect.each([
    ["0.1.0", "0.1.1"],
    ["0.9.0", "0.10.0"],
  ] as const)("%s finds, downloads and installs a signed %s", ([current, version]) =>
    Effect.gen(function* () {
      const feed = yield* makeFeed;
      feed.serve(feed.signed(version));
      yield* Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        const offered = (yield* updates.check("menu")).state;
        assert.equal(offered.status, "available");
        assert.equal(offered.availableVersion, version);
        assert.equal(offered.channel, "latest");
        assert.isTrue((yield* updates.download).completed);
        assert.equal((yield* updates.getState).downloadedVersion, version);
        assert.isTrue((yield* updates.install).accepted);
      }).pipe(Effect.provide(feed.launch(current).layer));
      assert.equal(feed.spawned.length, 1);
      assert.equal(
        NodePath.basename(feed.spawned[0]?.command ?? ""),
        desktopInstallerFileName(version),
      );
      assert.deepEqual(feed.spawned[0]?.args, ["--updated", "/S", "--force-run"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  type Feed = Effect.Success<typeof makeFeed>;
  const next = "0.1.1";
  const other = "0.1.2";
  const refusals: ReadonlyArray<readonly [string, (feed: Feed) => unknown]> = [
    [
      "an unsigned manifest",
      (feed) => ({ ...feed.signed(next), codeQomposerSignature: undefined }),
    ],
    ["another key's signature", (feed) => feed.signed(next, stranger.privateKey)],
    ["a signed version of the app before 0.1.0", (feed) => feed.signed("0.0.34-myharness-d")],
    [
      "another key's signature under a trusted key id",
      (feed) => {
        const trusted = feed.signed(next).codeQomposerSignature;
        const forged = feed.signed(next, stranger.privateKey).codeQomposerSignature;
        return {
          ...feed.signed(next),
          codeQomposerSignature: { ...trusted, value: forged.value },
        };
      },
    ],
    [
      "a garbage signature",
      (feed) => {
        const manifest = feed.signed(next);
        return {
          ...manifest,
          codeQomposerSignature: { ...manifest.codeQomposerSignature, value: "%%%" },
        };
      },
    ],
    [
      "an altered version",
      (feed) => ({
        ...feed.signed(next),
        version: other,
        files: feed.signed(other).files,
      }),
    ],
    [
      "an altered sha512",
      (feed) =>
        withFile(feed.signed(next), {
          sha512: NodeCrypto.createHash("sha512").update("other").digest("base64"),
        }),
    ],
    ["an altered size", (feed) => withFile(feed.signed(next), { size: 1 })],
    [
      "an altered file name",
      (feed) => {
        const manifest = feed.signed(next);
        return withFile(manifest, {
          url: manifest.files[0]?.url.replace("Setup", "Setup2"),
        });
      },
    ],
    [
      "a foreign address",
      (feed) =>
        withFile(feed.signed(next), {
          url: `https://example.com/${desktopInstallerFileName(next)}`,
        }),
    ],
    [
      "a second file",
      (feed) => {
        const manifest = feed.signed(next);
        return { ...manifest, files: [...manifest.files, ...manifest.files] };
      },
    ],
    [
      "a request for administrator rights",
      (feed) => withFile(feed.signed(next), { isAdminRightsRequired: true }),
    ],
    [
      "a web installer package",
      (feed) => ({
        ...feed.signed(next),
        packages: { x64: { path: "http://127.0.0.1/evil.7z", sha512 } },
      }),
    ],
  ];

  it.effect.each(refusals)("refuses %s before anything downloads", ([, tamper]) =>
    Effect.gen(function* () {
      const feed = yield* makeFeed;
      const app = feed.launch("0.1.0");
      feed.serve(tamper(feed));
      yield* Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        const state = (yield* updates.check("menu")).state;
        assert.equal(state.status, "error");
        assert.include(state.message ?? "", REFUSED);
        assert.isNull(state.availableVersion);
        assert.isFalse((yield* updates.download).accepted);
        assert.isFalse((yield* updates.install).accepted);
        // Even past the service, electron-updater holds nothing it could download.
        yield* Effect.promise(() =>
          app.updater.downloadUpdate().then(
            () => assert.fail("electron-updater downloaded a refused update"),
            () => undefined,
          ),
        );
      }).pipe(Effect.provide(app.layer));
      assert.equal(feed.installerRequests(), 0);
      assert.deepEqual(feed.spawned, []);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("explains a failed check and download in plain words", () =>
    Effect.gen(function* () {
      const feed = yield* makeFeed;
      feed.serve(feed.signed(next));
      yield* Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        feed.setOffline(true);
        assert.equal(
          (yield* updates.check("menu")).state.message,
          "Could not check for updates. Check your connection and try again.",
        );
        feed.setOffline(false);
        assert.equal((yield* updates.check("menu")).state.status, "available");
        feed.setOffline(true);
        assert.equal(
          (yield* updates.download).state.message,
          "Could not download the update. Check your connection and free disk space, then try again.",
        );
      }).pipe(Effect.provide(feed.launch("0.1.0").layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("ignores a replayed older release", () =>
    Effect.gen(function* () {
      const feed = yield* makeFeed;
      feed.serve(feed.signed("0.1.0"));
      yield* Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        const { state } = yield* updates.check("menu", { allowDowngrade: true });
        assert.equal(state.status, "up-to-date");
      }).pipe(Effect.provide(feed.launch("0.1.1").layer));
      assert.equal(feed.installerRequests(), 0);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("checks the signature again before downloading an earlier offer", () =>
    Effect.gen(function* () {
      const feed = yield* makeFeed;
      feed.serve(feed.signed(next));
      yield* Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        assert.equal((yield* updates.check("menu")).state.status, "available");
        feed.serve(feed.signed(other, stranger.privateKey));
        const download = yield* updates.download;
        assert.isFalse(download.completed);
        assert.include(download.state.message ?? "", REFUSED);
      }).pipe(Effect.provide(feed.launch("0.1.0").layer));
      assert.equal(feed.installerRequests(), 0);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("uses an earlier launch's download only for a manifest that verifies", () =>
    Effect.gen(function* () {
      const feed = yield* makeFeed;
      const run = (manifest: unknown) =>
        Effect.gen(function* () {
          feed.serve(manifest);
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          yield* updates.check("menu");
          yield* updates.download;
          return yield* updates.getState;
        }).pipe(Effect.provide(feed.launch("0.1.0").layer));

      assert.equal((yield* run(feed.signed(next))).status, "downloaded");
      const refused = yield* run({ ...feed.signed(next), codeQomposerSignature: undefined });
      assert.equal(refused.status, "error");
      assert.isNull(refused.downloadedVersion);
      assert.equal((yield* run(feed.signed(next))).status, "downloaded");
      assert.equal(feed.installerRequests(), 1);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("does not run an installer changed after its download, and recovers on retry", () =>
    Effect.gen(function* () {
      const feed = yield* makeFeed;
      feed.serve(feed.signed(next));
      let installer = "";
      const swap = Effect.promise(() => NodeFSP.writeFile(installer, "swapped"));
      let swapWhileStopping = true;
      const app = feed.launch(
        "0.1.0",
        Effect.suspend(() => (swapWhileStopping ? swap : Effect.void)),
      );
      app.updater.on("update-downloaded", (event) => {
        installer = event.downloadedFile;
      });
      yield* Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* updates.check("menu");
        yield* updates.download;
        yield* swap;
        const before = yield* updates.install;
        assert.include(before.state.message ?? "", "0.1.1 no longer matches");
        // The retry downloads again, and this copy changes at the last moment.
        const during = yield* updates.install;
        assert.include(during.state.message ?? "", "0.1.1 no longer matches");
        assert.equal(feed.installerRequests(), 2);
        assert.deepEqual(feed.spawned, []);

        swapWhileStopping = false;
        assert.isTrue((yield* updates.install).accepted);
        assert.equal(feed.spawned.length, 1);
        assert.equal(feed.installerRequests(), 3);
        assert.isTrue((yield* Effect.promise(() => NodeFSP.readFile(installer))).equals(INSTALLER));
      }).pipe(Effect.provide(app.layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
