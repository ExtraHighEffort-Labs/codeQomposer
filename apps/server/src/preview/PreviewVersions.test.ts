// oxlint-disable effecttsgo/node-builtin-import -- mirrors the store's folder names to plant crash leftovers.
import * as NodeCrypto from "node:crypto";

import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  CheckpointId,
  type OrchestrationV2Run,
  PREVIEW_VERSION_SIZES,
  ProjectId,
  ProviderInstanceId,
  PreviewVersionError,
  type PreviewVersionFrame,
  type PreviewVersionSaveInput,
  type PreviewVersionVariantTarget,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import { issueAssetUrl } from "../assets/AssetAccess.ts";
import * as AssetSigner from "../assets/AssetSigner.ts";
import * as WorkspacePreviewRevisions from "../assets/WorkspacePreviewRevisions.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as DesignFixtures from "../../testkit/DesignFixtures.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectFaviconResolver from "../project/ProjectFaviconResolver.ts";
import * as BuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as PreviewManager from "./Manager.ts";
import * as PreviewVersions from "./PreviewVersions.ts";
import * as ServerBrowser from "./ServerBrowser.ts";

interface ThreadFixture {
  readonly thread: {
    readonly id: ThreadId;
    readonly projectId: ProjectId;
    branch: string | null;
    worktreePath: string | null;
    deletedAt: string | null;
  };
  readonly runs: Array<{
    readonly id: RunId;
    readonly threadId: ThreadId;
    readonly ordinal: number;
    status: OrchestrationV2Run["status"];
    startedAt: string | null;
    readonly checkpointId: CheckpointId | null;
  }>;
  readonly checkpoints: Array<{
    readonly id: CheckpointId;
    readonly runId: RunId;
    readonly status: "ready" | "missing";
  }>;
}

interface World {
  readonly threads: Map<ThreadId, ThreadFixture>;
  projectRoot: string;
  readonly captured: Array<PreviewVersionSaveInput>;
  /** The design each thread is building. */
  readonly references: Map<ThreadId, string>;
  readonly deletedDesigns: Set<string>;
  capture: (
    input: PreviewVersionSaveInput,
  ) => Effect.Effect<PreviewVersionFrame, PreviewVersionError>;
}

const PROJECT_ID = ProjectId.make("project-site");
const ORIGIN = "http://127.0.0.1:3773";
const designId = (number: number) => `00000000-0000-4000-8000-00000000000${number}`;

const makeWorld = (): World => ({
  threads: new Map(),
  projectRoot: "",
  captured: [],
  references: new Map(),
  deletedDesigns: new Set(),
  capture: () => Effect.die("This save must not capture."),
});

const addThread = (world: World, name: string, worktreePath: string | null): ThreadFixture => {
  const id = ThreadId.make(name);
  const fixture: ThreadFixture = {
    thread: { id, projectId: PROJECT_ID, branch: "main", worktreePath, deletedAt: null },
    runs: [],
    checkpoints: [],
  };
  world.threads.set(id, fixture);
  return fixture;
};

const addRun = (
  fixture: ThreadFixture,
  status: OrchestrationV2Run["status"] = "completed",
  startedAt: string | null = "2026-12-17T10:00:00.000Z",
) => {
  const ordinal = fixture.runs.length + 1;
  const id = RunId.make(`${fixture.thread.id}-run-${ordinal}`);
  const checkpointId = CheckpointId.make(`${id}-checkpoint`);
  fixture.runs.push({ id, threadId: fixture.thread.id, ordinal, status, startedAt, checkpointId });
  fixture.checkpoints.push({ id: checkpointId, runId: id, status: "ready" });
  return id;
};

const threadNotFound = (threadId: ThreadId) =>
  Effect.fail(new ProjectionStore.ProjectionStoreThreadNotFoundError({ threadId }));

const layerFor = (
  world: World,
  limits: { readonly maxVersionsPerThread?: number; readonly maxStoreBytes?: number } = {},
) => {
  const config = ServerConfig.layerTest(process.cwd(), { prefix: "t3-preview-versions-" });
  const dependencies = Layer.mergeAll(
    PreviewManager.layer,
    WorkspacePaths.layer,
    WorkspacePreviewRevisions.layer,
    AssetSigner.layer.pipe(Layer.provideMerge(ServerSecretStore.layer)),
    // issueAssetUrl's type names every asset kind's services; workspace files reach none.
    Layer.mock(BuiltInDrivers.SourceControlDrivers)({ kinds: [], loaded: () => [] }),
    Layer.mock(ProjectFaviconResolver.ProjectFaviconResolver)({}),
    Layer.mock(Orchestrator.OrchestratorV2)({}),
    DesignFixtures.makeLayer({
      snapshotIndex: (threadId) =>
        Effect.succeed({
          referenceSnapshotId: world.references.get(threadId) ?? null,
          ids: new Set([1, 2, 3, 4, 5].map(designId).filter((id) => !world.deletedDesigns.has(id))),
        }),
    }),
    // Captures go through world.capture instead.
    Layer.mock(ServerBrowser.ServerBrowser)({}),
    Layer.mock(ProjectStore.ProjectStoreV2)({
      get: (projectId) =>
        Effect.succeed(
          projectId === PROJECT_ID
            ? Option.some({ workspaceRoot: world.projectRoot } as never)
            : Option.none(),
        ),
    }),
    Layer.mock(ProjectionStore.ProjectionStoreV2)({
      getThreadShell: (threadId) => {
        const fixture = world.threads.get(threadId);
        return Effect.succeed({
          ...fixture?.thread,
          archivedAt: null,
          providerInstanceId: ProviderInstanceId.make("codex"),
          activeRunId: fixture?.runs.findLast((run) => run.status === "running")?.id ?? null,
        } as never);
      },
      findThread: (threadId) =>
        Effect.succeed((world.threads.get(threadId)?.thread ?? null) as never),
      getThreadRecords: (threadId, _fields, filter) => {
        const fixture = world.threads.get(threadId);
        if (!fixture) return threadNotFound(threadId);
        const runs = fixture.runs
          .filter((run) => filter?.runIds?.includes(run.id) ?? true)
          .map((run) => ({ ...run, providerInstanceId: ProviderInstanceId.make("codex") }));
        return Effect.succeed({ thread: fixture.thread, runs } as never);
      },
      getCheckpointContext: (threadId) => {
        const fixture = world.threads.get(threadId);
        if (!fixture) return threadNotFound(threadId);
        return Effect.succeed({
          runs: fixture.runs.map(({ id, ordinal, status }) => ({ id, ordinal, status })),
          checkpointScopes: [],
          checkpoints: fixture.checkpoints,
        } as never);
      },
    }),
  ).pipe(
    Layer.provideMerge(config),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer)),
  );
  return Layer.effect(
    PreviewVersions.PreviewVersions,
    PreviewVersions.make({ capture: (input) => world.capture(input), ...limits }),
  ).pipe(Layer.provideMerge(dependencies));
};

const pngBytes = (width: number, height: number) => {
  const bytes = new Uint8Array(45);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  bytes.set([8, 6, 0, 0, 0], 24);
  bytes.set([0x49, 0x45, 0x4e, 0x44], 37);
  return bytes;
};

const jpegBytes = (width: number, height: number) => {
  const bytes = Uint8Array.from([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0, 0, 0, 0, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01,
    0x03, 0x11, 0x01, 0xff, 0xd9,
  ]);
  new DataView(bytes.buffer).setUint16(7, height);
  new DataView(bytes.buffer).setUint16(9, width);
  return bytes;
};

/** A 2x screenshot of a 32x20 viewport. */
const frameOf = (type: "png" | "jpeg", bytes: Uint8Array): PreviewVersionFrame => ({
  src: `data:image/${type};base64,${Buffer.from(bytes).toString("base64")}`,
  width: 32,
  height: 20,
  scrollX: 0,
  scrollY: 480,
});

/** A capture at one image pixel per CSS pixel of a preset viewport. */
const presetFrame = (
  type: "png" | "jpeg",
  size: { readonly width: number; readonly height: number },
  scrollY: number | null,
): PreviewVersionFrame => ({
  ...frameOf(
    type,
    type === "png" ? pngBytes(size.width, size.height) : jpegBytes(size.width, size.height),
  ),
  ...size,
  scrollY,
});

const reasonOf = <A>(effect: Effect.Effect<A, PreviewVersionError>) =>
  Effect.flip(effect).pipe(Effect.map((error) => error.reason));

const makeSite = Effect.fn("test.makeSite")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspace = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-preview-site-" }),
  );
  yield* fileSystem.makeDirectory(path.join(workspace, "site"), { recursive: true });
  yield* fileSystem.writeFileString(path.join(workspace, "site", "index.html"), "<h1>Mochi</h1>");
  return workspace;
});

const pageUrl = (threadId: ThreadId, workspace: string, file: string) =>
  issueAssetUrl({
    resource: { _tag: "workspace-file", threadId, path: file },
    workspaceRoot: workspace,
  }).pipe(Effect.map(({ relativeUrl }) => `${ORIGIN}${relativeUrl}`));

const openTab = Effect.fn("test.openTab")(function* (
  threadId: ThreadId,
  url: string,
  options: { readonly runtime?: "server"; readonly loaded?: boolean; readonly profileId?: string },
) {
  const manager = yield* PreviewManager.PreviewManager;
  const tab = yield* manager.open({
    threadId,
    url,
    ...(options.runtime === undefined ? {} : { runtime: options.runtime }),
    ...(options.profileId === undefined ? {} : { profileId: options.profileId }),
  });
  if (options.loaded !== false && tab.navStatus._tag === "Loading") {
    yield* manager.reportStatus({
      threadId,
      tabId: tab.tabId,
      navStatus: { _tag: "Success", url: tab.navStatus.url, title: "Mochi" },
      canGoBack: false,
      canGoForward: false,
      serverControlled: options.runtime === "server",
    });
  }
  return tab.tabId;
});

const desktopSave = (
  threadId: ThreadId,
  runId: RunId,
  tabId: string,
  overrides: Partial<PreviewVersionSaveInput> = {},
): PreviewVersionSaveInput => ({
  threadId,
  runId,
  tabId,
  runtime: "desktop",
  profileId: null,
  root: "site",
  route: "/index.html",
  port: null,
  desktopFrame: frameOf("png", pngBytes(64, 40)),
  ...overrides,
});

const storeFolder = (stateDir: string, threadId: ThreadId) =>
  `${stateDir}/preview-versions/${NodeCrypto.createHash("sha256").update(threadId).digest("hex")}`;

describe("PreviewVersions", () => {
  it.effect(
    "saves only the active agent's exact page and rejects a run change during capture",
    () => {
      const world = makeWorld();
      return Effect.gen(function* () {
        const versions = yield* PreviewVersions.PreviewVersions;
        const workspace = yield* makeSite();
        const fixture = addThread(world, "thread-agent", workspace);
        const threadId = fixture.thread.id;
        const runId = addRun(fixture, "running");
        const url = yield* pageUrl(threadId, workspace, "site/index.html");
        const tabId = yield* openTab(threadId, url, { runtime: "server" });
        const agent = {
          threadId,
          tabId,
          runId,
          url,
          providerInstanceId: ProviderInstanceId.make("codex"),
        };
        expect(
          yield* reasonOf(
            versions.save({
              ...desktopSave(threadId, runId, tabId),
              runtime: "server",
              desktopFrame: null,
            }),
          ),
        ).toBe("not-ready");
        expect(
          yield* reasonOf(
            versions.saveForAgent({
              ...agent,
              providerInstanceId: ProviderInstanceId.make("other"),
            }),
          ),
        ).toBe("not-allowed");
        expect(
          yield* reasonOf(versions.agentTarget({ ...agent, url: new URL("voxel.html", url).href })),
        ).toBe("invalid");
        for (const foreign of [
          "https://example.com/index.html",
          "http://localhost/api/assets/invalid.token/index.html",
          yield* pageUrl(threadId, yield* makeSite(), "site/index.html"),
        ]) {
          const otherTab = yield* openTab(threadId, foreign, { runtime: "server" });
          expect(
            yield* reasonOf(versions.agentTarget({ ...agent, tabId: otherTab, url: foreign })),
          ).toBe("not-allowed");
        }
        const local = "http://localhost:5173/index.html";
        const localTab = yield* openTab(threadId, local, { runtime: "server" });
        expect(yield* versions.agentTarget({ ...agent, tabId: localTab, url: local })).not.toBe(
          yield* versions.agentTarget(agent),
        );
        world.capture = (input) => {
          world.captured.push(input);
          return Effect.succeed(frameOf("png", pngBytes(64, 40)));
        };
        const first = yield* versions.saveForAgent(agent);
        expect(first).toMatchObject({
          runId,
          tabId,
          root: "site",
          route: "/index.html",
          checkpoint: null,
        });
        expect(yield* versions.saveForAgent(agent)).toEqual(first);
        expect(world.captured).toHaveLength(1);
        const next = addRun(fixture, "running");
        expect(yield* reasonOf(versions.saveForAgent(agent))).toBe("not-allowed");
        world.capture = () => {
          addRun(fixture, "running");
          return Effect.succeed(frameOf("png", pngBytes(64, 40)));
        };
        expect(yield* reasonOf(versions.saveForAgent({ ...agent, runId: next }))).toBe(
          "not-allowed",
        );
        expect((yield* versions.list({ threadId })).versions).toEqual([first]);
      }).pipe(Effect.provide(layerFor(world)));
    },
  );

  it.effect("saves one version per finished reply, newest first, and reads each image back", () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      const versions = yield* PreviewVersions.PreviewVersions;
      const fileSystem = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      const workspace = yield* makeSite();
      const fixture = addThread(world, "thread-site", workspace);
      const threadId = fixture.thread.id;
      const first = addRun(fixture);
      const url = yield* pageUrl(threadId, workspace, "site/index.html");
      const tabId = yield* openTab(threadId, url, {});
      const input = desktopSave(threadId, first, tabId);

      const saved = yield* versions.save(input);
      expect(saved).toMatchObject({
        threadId,
        runId: first,
        tabId,
        runtime: "desktop",
        profileId: null,
        root: "site",
        route: "/index.html",
        port: null,
        version: 1,
        branch: "main",
        checkpoint: `${first}-checkpoint`,
        width: 32,
        height: 20,
        scrollX: 0,
        scrollY: 480,
      });
      expect(saved.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      // A retry, even after the tab moved on, returns the stored version instead of a copy.
      expect(yield* versions.save({ ...input, tabId: "tab_closed" })).toEqual(saved);
      expect(yield* reasonOf(versions.save({ ...input, route: "/other.html" }))).toBe("conflict");
      expect(yield* versions.read({ threadId, id: saved.id })).toEqual({
        src: input.desktopFrame?.src,
      });

      // The page's signed asset URL is a credential; only the route is stored.
      const folder = storeFolder(config.stateDir, threadId);
      const names = yield* fileSystem.readDirectory(folder);
      expect(names.toSorted()).toEqual([`${saved.id}.json`, `${saved.id}.png`]);
      const metadata = yield* fileSystem.readFileString(`${folder}/${saved.id}.json`);
      expect(metadata).not.toContain("/api/assets");
      expect(metadata).not.toContain(url.split("/")[5]);

      yield* TestClock.adjust("1 minute");
      const second = addRun(fixture);
      const jpegFrame = frameOf("jpeg", jpegBytes(64, 40));
      const path = yield* Path.Path;
      yield* fileSystem.writeFileString(
        path.join(workspace, "site", "voxel.html"),
        "<h1>Voxel</h1>",
      );
      const voxel = yield* pageUrl(threadId, workspace, "site/voxel.html");
      const next = yield* versions.save({
        ...input,
        runId: second,
        tabId: yield* openTab(threadId, voxel, {}),
        route: "/voxel.html",
        desktopFrame: jpegFrame,
      });
      expect(next).toMatchObject({ version: 2, siteKey: saved.siteKey, route: "/voxel.html" });
      expect(yield* versions.read({ threadId, id: saved.id })).toEqual({
        src: input.desktopFrame?.src,
      });
      expect((yield* versions.list({ threadId })).versions).toEqual([next, saved]);
      expect(yield* versions.read({ threadId, id: next.id })).toEqual({ src: jpegFrame.src });
    }).pipe(Effect.provide(layerFor(world)));
  });

  it.effect("adds one capture per preset size and region to the reply's version", () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      const versions = yield* PreviewVersions.PreviewVersions;
      const fileSystem = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      const workspace = yield* makeSite();
      const fixture = addThread(world, "thread-sizes", workspace);
      const threadId = fixture.thread.id;
      const run = addRun(fixture);
      const url = yield* pageUrl(threadId, workspace, "site/index.html");
      const tabId = yield* openTab(threadId, url, {});
      const input = desktopSave(threadId, run, tabId);
      const saved = yield* versions.save(input);
      const sizeSave = (
        target: PreviewVersionVariantTarget,
        desktopFrame: PreviewVersionFrame,
        overrides: Partial<PreviewVersionSaveInput> = {},
      ) =>
        versions.save({
          ...input,
          desktopFrame,
          variant: { ...target, versionId: saved.id },
          ...overrides,
        });
      const phoneFooter = presetFrame("jpeg", PREVIEW_VERSION_SIZES.phone, 1_600);

      const phone = yield* sizeSave({ device: "phone", region: "footer" }, phoneFooter);
      const phoneId = phone.captures?.[0]?.id ?? "";
      expect(phone).toEqual({
        ...saved,
        captures: [
          {
            device: "phone",
            region: "footer",
            id: phoneId,
            width: 390,
            height: 844,
            scrollX: 0,
            scrollY: 1_600,
          },
        ],
      });
      expect(phoneId).not.toBe(saved.id);
      expect(yield* versions.read({ threadId, id: phoneId })).toEqual({ src: phoneFooter.src });
      expect(yield* versions.read({ threadId, id: saved.id })).toEqual({
        src: input.desktopFrame?.src,
      });
      // A retry, even with another frame, returns the stored capture instead of a copy.
      const retry = presetFrame("png", PREVIEW_VERSION_SIZES.phone, 1_600);
      expect(yield* sizeSave({ device: "phone", region: "footer" }, retry)).toEqual(phone);

      const tablet = yield* sizeSave(
        { device: "tablet", region: "top" },
        presetFrame("png", PREVIEW_VERSION_SIZES.tablet, 0),
      );
      const tabletId = tablet.captures?.[1]?.id ?? "";
      expect(tablet).toEqual({
        ...phone,
        captures: [
          phone.captures?.[0],
          {
            device: "tablet",
            region: "top",
            id: tabletId,
            width: 820,
            height: 1_180,
            scrollX: 0,
            scrollY: 0,
          },
        ],
      });
      expect((yield* versions.list({ threadId })).versions).toEqual([tablet]);

      // Only the version's reply, tab, browser and page add a capture, at the device's size.
      const desktopTop = presetFrame("png", PREVIEW_VERSION_SIZES.desktop, 0);
      const refuse = (
        frame: PreviewVersionFrame,
        overrides: Partial<PreviewVersionSaveInput> = {},
      ) => reasonOf(sizeSave({ device: "desktop", region: "top" }, frame, overrides));
      expect(yield* refuse(presetFrame("png", PREVIEW_VERSION_SIZES.tablet, 0))).toBe("invalid");
      expect(yield* refuse({ ...desktopTop, scrollY: 40 })).toBe("invalid");
      expect(yield* refuse({ ...desktopTop, scrollY: null })).toBe("invalid");
      expect(yield* refuse(desktopTop, { tabId: yield* openTab(threadId, url, {}) })).toBe(
        "invalid",
      );
      expect(yield* refuse(desktopTop, { profileId: "work" })).toBe("invalid");
      expect(yield* refuse(desktopTop, { route: "/other.html" })).toBe("invalid");
      const unknown = "00000000-0000-4000-8000-000000000000";
      expect(
        yield* refuse(desktopTop, {
          variant: { device: "desktop", region: "top", versionId: unknown },
        }),
      ).toBe("not-found");
      // A later reply may have changed the page; a retry still returns what was stored.
      addRun(fixture, "running");
      expect(yield* refuse(desktopTop)).toBe("not-allowed");
      expect(yield* sizeSave({ device: "phone", region: "footer" }, retry)).toEqual(tablet);

      const folder = storeFolder(config.stateDir, threadId);
      expect((yield* fileSystem.readDirectory(folder)).toSorted()).toEqual(
        [
          `${saved.id}.json`,
          `${saved.id}.png`,
          `${saved.id}.${phoneId}.jpg`,
          `${saved.id}.${tabletId}.png`,
        ].toSorted(),
      );
    }).pipe(Effect.provide(layerFor(world)));
  });

  it.effect("captures server tabs in the environment browser and keeps its failures", () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      const versions = yield* PreviewVersions.PreviewVersions;
      world.projectRoot = yield* makeSite();
      const fixture = addThread(world, "thread-server", null);
      const threadId = fixture.thread.id;
      const first = addRun(fixture);
      // Still loading: the capture waits for a load in flight, so the save does not refuse it.
      const tabId = yield* openTab(threadId, "localhost:5173", {
        runtime: "server",
        loaded: false,
      });
      const frame = frameOf("jpeg", jpegBytes(64, 40));
      world.capture = (input) =>
        Effect.sync(() => {
          world.captured.push(input);
          return frame;
        });
      const input: PreviewVersionSaveInput = {
        threadId,
        runId: first,
        tabId,
        runtime: "server",
        profileId: null,
        root: "",
        route: "/",
        port: 5173,
        desktopFrame: null,
      };

      const saved = yield* versions.save(input);
      expect(saved).toMatchObject({ runtime: "server", port: 5173, route: "/", version: 1 });
      expect(world.captured).toEqual([input]);
      expect(yield* versions.read({ threadId, id: saved.id })).toEqual({ src: frame.src });

      const second = addRun(fixture);
      expect(
        yield* reasonOf(
          versions.save({
            ...input,
            runId: second,
            desktopFrame: frameOf("png", pngBytes(64, 40)),
          }),
        ),
      ).toBe("invalid");
      expect(world.captured).toHaveLength(1);

      world.capture = () =>
        Effect.fail(new PreviewVersionError({ reason: "not-ready", detail: "The page is busy." }));
      expect(yield* Effect.flip(versions.save({ ...input, runId: second }))).toMatchObject({
        reason: "not-ready",
        detail: "The page is busy.",
      });
      world.capture = () => Effect.succeed({ ...frame, width: 20 });
      expect(yield* reasonOf(versions.save({ ...input, runId: second }))).toBe("invalid");

      // A dropped connection interrupts the save; the retry below starts clean.
      const capturing = yield* Deferred.make<void>();
      world.capture = () =>
        Deferred.succeed(capturing, undefined).pipe(Effect.andThen(Effect.never));
      const dropped = yield* Effect.forkChild(versions.save({ ...input, runId: second }));
      yield* Deferred.await(capturing);
      yield* Fiber.interrupt(dropped);
      expect((yield* versions.list({ threadId })).versions).toEqual([saved]);

      world.capture = () => Effect.succeed(frame);
      // The same page spelled another way continues the site's versions.
      const latest = yield* versions.save({ ...input, runId: second, route: "/index.html" });
      expect(latest).toMatchObject({ version: 2, siteKey: saved.siteKey });

      // The environment captures an extra size too, told which device and region.
      const sized = {
        ...input,
        runId: second,
        route: "/index.html",
        variant: { device: "tablet", region: "footer", versionId: latest.id },
      } satisfies PreviewVersionSaveInput;
      const tabletFooter = presetFrame("jpeg", PREVIEW_VERSION_SIZES.tablet, 2_400);
      world.capture = (captureInput) =>
        Effect.sync(() => {
          world.captured.push(captureInput);
          return tabletFooter;
        });
      expect((yield* versions.save(sized)).captures).toMatchObject([
        { device: "tablet", region: "footer", width: 820, height: 1_180, scrollY: 2_400 },
      ]);
      expect(world.captured.at(-1)).toEqual(sized);
      const native = {
        ...sized,
        variant: { ...sized.variant, device: "desktop", region: "top" },
        desktopFrame: presetFrame("png", PREVIEW_VERSION_SIZES.desktop, 0),
      } satisfies PreviewVersionSaveInput;
      const host = { subject: "desktop-bootstrap" };
      expect(yield* reasonOf(versions.save(native, { subject: "paired-browser" }))).toBe("invalid");
      expect(yield* reasonOf(versions.save({ ...input, desktopFrame: frame }, host))).toBe(
        "invalid",
      );
      expect(yield* reasonOf(versions.save(native, host))).toBe("not-ready");
      const manager = yield* PreviewManager.PreviewManager;
      yield* manager.reportStatus({
        threadId,
        tabId,
        navStatus: { _tag: "Success", url: "http://localhost:5173/", title: "Mochi" },
        canGoBack: false,
        canGoForward: false,
        serverControlled: true,
      });
      expect((yield* versions.save(native, host)).captures).toEqual([
        expect.objectContaining({ device: "tablet", region: "footer" }),
        expect.objectContaining({ device: "desktop", region: "top" }),
      ]);
      // A reply that starts while the environment captures may have changed the page.
      world.capture = () =>
        Effect.sync(() => {
          addRun(fixture, "running");
          return presetFrame("png", PREVIEW_VERSION_SIZES.phone, 0);
        });
      expect(
        yield* reasonOf(
          versions.save({
            ...sized,
            variant: { ...sized.variant, device: "phone", region: "top" },
          }),
        ),
      ).toBe("not-allowed");
    }).pipe(Effect.provide(layerFor(world)));
  });

  it.effect("refuses runs that are not this thread's finished, latest reply", () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      const versions = yield* PreviewVersions.PreviewVersions;
      const workspace = yield* makeSite();
      const fixture = addThread(world, "thread-runs", workspace);
      const other = addThread(world, "thread-other", workspace);
      const threadId = fixture.thread.id;
      const url = yield* pageUrl(threadId, workspace, "site/index.html");
      const tabId = yield* openTab(threadId, url, {});
      const run = addRun(fixture);
      const save = (runId: RunId, overrides: Partial<PreviewVersionSaveInput> = {}) =>
        reasonOf(versions.save(desktopSave(threadId, runId, tabId, overrides)));

      expect(yield* save(addRun(other))).toBe("not-found");
      expect(yield* save(RunId.make("run-unknown"))).toBe("not-found");
      expect(yield* save(run, { threadId: ThreadId.make("thread-unknown") })).toBe("not-found");
      expect(yield* save(run, { profileId: "incognito" })).toBe("not-allowed");

      fixture.runs[0]!.status = "running";
      expect(yield* save(run)).toBe("not-ready");
      fixture.runs[0]!.status = "failed";
      expect(yield* save(run)).toBe("not-allowed");
      fixture.runs[0]!.status = "completed";

      addRun(fixture, "running");
      expect(yield* save(run)).toBe("not-allowed");
      fixture.runs[1]!.status = "cancelled";
      fixture.runs[1]!.startedAt = null;
      addRun(fixture, "queued", null);
      // Neither a run cancelled before it started nor a queued one touched the files.
      expect((yield* versions.save(desktopSave(threadId, run, tabId))).runId).toBe(run);

      fixture.thread.deletedAt = "2026-12-17T12:00:00.000Z";
      expect(yield* save(run)).toBe("not-found");
    }).pipe(Effect.provide(layerFor(world)));
  });

  it.effect("refuses tabs, pages and frames that don't show the named site", () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      const versions = yield* PreviewVersions.PreviewVersions;
      const workspace = yield* makeSite();
      const elsewhere = yield* makeSite();
      const fixture = addThread(world, "thread-pages", workspace);
      const threadId = fixture.thread.id;
      const run = addRun(fixture);
      const url = yield* pageUrl(threadId, workspace, "site/index.html");
      const tabId = yield* openTab(threadId, url, {});
      const save = (overrides: Partial<PreviewVersionSaveInput>) =>
        reasonOf(versions.save(desktopSave(threadId, run, tabId, overrides)));

      expect(yield* save({ tabId: "tab_missing" })).toBe("not-found");
      expect(yield* save({ runtime: "server", desktopFrame: null })).toBe("invalid");
      expect(yield* save({ profileId: "work" })).toBe("invalid");
      expect(yield* save({ desktopFrame: null })).toBe("invalid");
      expect(yield* save({ route: "/index.html", root: "other" })).toBe("invalid");
      expect(yield* save({ route: "/styles.css" })).toBe("invalid");

      const loading = yield* openTab(threadId, url, { loaded: false });
      expect(yield* save({ tabId: loading })).toBe("not-ready");

      const [payload, signature] = url.split("/")[5]!.split(".");
      const forged = url.replace(`${payload}.${signature}`, `${payload}.${signature!.slice(1)}A`);
      expect(yield* save({ tabId: yield* openTab(threadId, forged, {}) })).toBe("not-allowed");
      const foreign = yield* pageUrl(threadId, elsewhere, "site/index.html");
      expect(yield* save({ tabId: yield* openTab(threadId, foreign, {}) })).toBe("not-allowed");

      const local = yield* openTab(threadId, "localhost:5173/app", {});
      expect(yield* save({ tabId: local, port: 5174, route: "/app" })).toBe("invalid");
      expect(yield* save({ tabId: local, port: 5173, route: "/admin" })).toBe("invalid");
      const remote = yield* openTab(threadId, "https://example.com:5173/app", {});
      expect(yield* save({ tabId: remote, port: 5173, route: "/app" })).toBe("not-allowed");

      expect(yield* save({ desktopFrame: frameOf("jpeg", pngBytes(64, 40)) })).toBe("invalid");
      expect(yield* save({ desktopFrame: frameOf("png", pngBytes(64, 64)) })).toBe("invalid");
      expect(
        yield* save({
          desktopFrame: { ...frameOf("png", pngBytes(64, 40)), src: "data:image/png;base64,AAA" },
        }),
      ).toBe("invalid");

      const saved = yield* versions.save(
        desktopSave(threadId, run, local, { root: "", route: "/app", port: 5173 }),
      );
      expect(saved).toMatchObject({ port: 5173, route: "/app", root: "" });
    }).pipe(Effect.provide(layerFor(world)));
  });

  it.effect("reads versions only through the live thread that saved them", () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      const versions = yield* PreviewVersions.PreviewVersions;
      const fileSystem = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      const workspace = yield* makeSite();
      const fixture = addThread(world, "thread-owner", workspace);
      const stranger = addThread(world, "thread-stranger", workspace);
      const threadId = fixture.thread.id;
      const url = yield* pageUrl(threadId, workspace, "site/index.html");
      const saved = yield* versions.save(
        desktopSave(threadId, addRun(fixture), yield* openTab(threadId, url, {})),
      );

      const strangerId = stranger.thread.id;
      expect(yield* reasonOf(versions.read({ threadId: strangerId, id: saved.id }))).toBe(
        "not-found",
      );
      expect(yield* versions.list({ threadId: strangerId })).toEqual({ versions: [] });
      expect(yield* reasonOf(versions.list({ threadId: ThreadId.make("thread-gone") }))).toBe(
        "not-found",
      );

      const folder = storeFolder(config.stateDir, threadId);
      yield* fileSystem.remove(`${folder}/${saved.id}.png`);
      expect(yield* reasonOf(versions.read({ threadId, id: saved.id }))).toBe("not-found");
      // A missing image stays listed, so clients can say which capture is gone.
      expect((yield* versions.list({ threadId })).versions).toEqual([saved]);

      fixture.thread.deletedAt = "2026-12-17T12:00:00.000Z";
      expect(yield* reasonOf(versions.list({ threadId }))).toBe("not-found");
      expect(yield* reasonOf(versions.read({ threadId, id: saved.id }))).toBe("not-found");
      expect(yield* fileSystem.exists(`${folder}/${saved.id}.json`)).toBe(true);
    }).pipe(Effect.provide(layerFor(world)));
  });

  it.effect(
    "keeps each thread and the whole store within bounds and clears crash leftovers",
    () => {
      const world = makeWorld();
      const imageBytes = pngBytes(64, 40).length;
      return Effect.gen(function* () {
        const versions = yield* PreviewVersions.PreviewVersions;
        const fileSystem = yield* FileSystem.FileSystem;
        const config = yield* ServerConfig.ServerConfig;
        world.projectRoot = yield* makeSite();
        const first = addThread(world, "thread-first", null);
        const second = addThread(world, "thread-second", null);
        const saveRun = Effect.fn("test.saveRun")(function* (fixture: ThreadFixture) {
          yield* TestClock.adjust("1 minute");
          const threadId = fixture.thread.id;
          const tabId = yield* openTab(threadId, "localhost:5173", {});
          return yield* versions.save(
            desktopSave(threadId, addRun(fixture), tabId, { root: "", route: "/", port: 5173 }),
          );
        });

        const folder = storeFolder(config.stateDir, first.thread.id);
        const orphan = "00000000-0000-4000-8000-000000000000";
        const damaged = "11111111-1111-4111-8111-111111111111";
        yield* fileSystem.makeDirectory(folder, { recursive: true });
        yield* fileSystem.writeFileString(`${folder}/.tmp-interrupted`, "partial");
        yield* fileSystem.writeFile(`${folder}/${orphan}.png`, pngBytes(64, 40));
        yield* fileSystem.writeFileString(`${folder}/${damaged}.json`, "{ not json");

        const v1 = yield* saveRun(first);
        const v2 = yield* saveRun(first);
        expect(yield* fileSystem.exists(`${folder}/.tmp-interrupted`)).toBe(false);
        expect(yield* fileSystem.exists(`${folder}/${orphan}.png`)).toBe(false);
        // Unreadable metadata is skipped, never deleted by a read.
        expect(yield* fileSystem.exists(`${folder}/${damaged}.json`)).toBe(true);
        expect((yield* versions.list({ threadId: first.thread.id })).versions).toEqual([v2, v1]);

        const v3 = yield* saveRun(first);
        expect((yield* versions.list({ threadId: first.thread.id })).versions).toEqual([v3, v2]);
        expect(yield* fileSystem.exists(`${folder}/${v1.id}.png`)).toBe(false);

        // A third image passes the cap; pruning frees the oldest in any thread, never the new one.
        const other = yield* saveRun(second);
        expect((yield* versions.list({ threadId: second.thread.id })).versions).toEqual([other]);
        expect((yield* versions.list({ threadId: first.thread.id })).versions).toEqual([v3]);
        expect(yield* versions.read({ threadId: second.thread.id, id: other.id })).toBeTruthy();

        // A capture's image counts toward the cap and leaves with its version; captures no
        // metadata lists are crash leftovers.
        const unlisted = `${folder}/${v3.id}.${orphan}.png`;
        const ownerless = `${folder}/22222222-2222-4222-8222-222222222222.${orphan}.png`;
        yield* fileSystem.writeFile(unlisted, pngBytes(64, 40));
        yield* fileSystem.writeFile(ownerless, pngBytes(64, 40));
        const sized = yield* versions.save(
          desktopSave(second.thread.id, other.runId, other.tabId, {
            root: "",
            route: "/",
            port: 5173,
            desktopFrame: presetFrame("png", PREVIEW_VERSION_SIZES.phone, 0),
            variant: { device: "phone", region: "top", versionId: other.id },
          }),
        );
        expect(yield* fileSystem.exists(unlisted)).toBe(false);
        expect(yield* fileSystem.exists(ownerless)).toBe(false);
        expect((yield* versions.list({ threadId: first.thread.id })).versions).toEqual([]);
        expect((yield* versions.list({ threadId: second.thread.id })).versions).toEqual([sized]);
        const captureId = sized.captures?.[0]?.id ?? "";
        expect(yield* versions.read({ threadId: second.thread.id, id: captureId })).toBeTruthy();
        const captureFile = `${storeFolder(config.stateDir, second.thread.id)}/${other.id}.${captureId}.png`;
        const next = yield* saveRun(second);
        expect((yield* versions.list({ threadId: second.thread.id })).versions).toEqual([next]);
        expect(yield* fileSystem.exists(captureFile)).toBe(false);
      }).pipe(
        Effect.provide(
          layerFor(world, { maxVersionsPerThread: 2, maxStoreBytes: Math.floor(imageBytes * 2.5) }),
        ),
      );
    },
  );

  it.effect("never prunes a kept version or one being compared, and says how full it is", () => {
    const world = makeWorld();
    const imageBytes = pngBytes(64, 40).length;
    return Effect.gen(function* () {
      const versions = yield* PreviewVersions.PreviewVersions;
      const fixture = addThread(world, "thread-kept", null);
      const other = addThread(world, "thread-other", null);
      world.projectRoot = yield* makeSite();
      const saveRun = Effect.fn("test.saveRun")(function* (thread: ThreadFixture) {
        yield* TestClock.adjust("1 minute");
        const threadId = thread.thread.id;
        const tabId = yield* openTab(threadId, "localhost:5173", {});
        return yield* versions.save(
          desktopSave(threadId, addRun(thread), tabId, { root: "", route: "/", port: 5173 }),
        );
      });
      const threadId = fixture.thread.id;
      const listed = versions
        .list({ threadId })
        .pipe(Effect.map((result) => result.versions.map((entry) => entry.version)));

      const v1 = yield* saveRun(fixture);
      expect(yield* versions.keep({ threadId, id: v1.id, kept: true })).toEqual({
        ...v1,
        kept: true,
      });
      const v2 = yield* saveRun(fixture);
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* versions.hold({ ids: [v2.id] });
          yield* saveRun(fixture);
          yield* saveRun(fixture);
          expect(yield* listed).toEqual([4, 2, 1]);
          // The store's own cap passes over them too.
          yield* saveRun(other);
          yield* saveRun(other);
          expect(yield* listed).toEqual([2, 1]);
        }),
      );
      expect(yield* versions.sweep).toEqual({
        bytes: imageBytes * 4,
        maxBytes: Math.floor(imageBytes * 4.5),
        maxPerThread: 3,
      });

      // Neither is protected once the comparison closes and the reference moves on.
      yield* versions.keep({ threadId, id: v1.id, kept: false });
      yield* saveRun(fixture);
      expect(yield* listed).toEqual([3, 2]);
    }).pipe(
      Effect.provide(
        layerFor(world, { maxVersionsPerThread: 3, maxStoreBytes: Math.floor(imageBytes * 4.5) }),
      ),
    );
  });

  it.effect(
    "keeps designs beside a reply's own version, and the one being built from pruning",
    () => {
      const world = makeWorld();
      return Effect.gen(function* () {
        const versions = yield* PreviewVersions.PreviewVersions;
        const fixture = addThread(world, "thread-design", null);
        world.projectRoot = yield* makeSite();
        const threadId = fixture.thread.id;
        const runId = addRun(fixture);
        const { desktop, phone } = PREVIEW_VERSION_SIZES;
        const design = (number: number) => ({
          threadId,
          runId,
          snapshotId: designId(number),
          number,
          frame: presetFrame("png", desktop, 0),
          captures: [
            {
              target: { device: "phone", region: "top" } as const,
              frame: presetFrame("jpeg", phone, 0),
            },
          ],
        });
        const first = yield* versions.saveDesign(design(1));
        expect(first).toMatchObject({ version: 1, runId, route: "/D1", source: { number: 1 } });
        expect(yield* versions.saveDesign(design(1))).toEqual(first);
        expect((yield* versions.read({ threadId, id: first.captures![0]!.id })).src).toBe(
          design(1).captures[0]!.frame.src,
        );

        const tabId = yield* openTab(threadId, "localhost:5173", {});
        const site = yield* versions.save(
          desktopSave(threadId, runId, tabId, { root: "", route: "/", port: 5173 }),
        );
        expect(site.version).toBe(1);
        expect((yield* versions.list({ threadId })).versions).toEqual([site]);
        const all = versions
          .list({ threadId, includeDesign: true })
          .pipe(Effect.map((result) => result.versions.map((version) => version.route).toSorted()));
        expect(yield* all).toEqual(["/", "/D1"]);

        world.references.set(threadId, design(1).snapshotId);
        for (const number of [2, 3, 4]) {
          yield* TestClock.adjust("1 minute");
          yield* versions.saveDesign(design(number));
        }
        expect(yield* all).toEqual(["/", "/D1", "/D3", "/D4"]);
        world.references.set(threadId, design(4).snapshotId);
        yield* TestClock.adjust("1 minute");
        yield* versions.saveDesign(design(5));
        expect(yield* all).toEqual(["/", "/D3", "/D4", "/D5"]);
        const last = yield* versions.saveDesign(design(5));
        world.deletedDesigns.add(designId(5));
        yield* versions.removeDesign(threadId, designId(5));
        expect(yield* all).toEqual(["/", "/D3", "/D4"]);
        const folder = storeFolder((yield* ServerConfig.ServerConfig).stateDir, threadId);
        const files = yield* (yield* FileSystem.FileSystem).readDirectory(folder);
        expect(files.some((name) => name.startsWith(last.id))).toBe(false);
        // A capture that started before deletion finishes after it.
        expect((yield* Effect.flip(versions.saveDesign(design(5)))).reason).toBe("not-found");
        world.deletedDesigns.add(designId(3));
        yield* versions.sweep;
        expect(yield* all).toEqual(["/", "/D4"]);
      }).pipe(Effect.provide(layerFor(world, { maxVersionsPerThread: 3 })));
    },
  );

  it.effect("makes room in a full store with designs before any version of the site", () => {
    const world = makeWorld();
    const imageBytes = pngBytes(64, 40).length;
    return Effect.gen(function* () {
      const versions = yield* PreviewVersions.PreviewVersions;
      const site = addThread(world, "thread-site", null);
      const designing = addThread(world, "thread-designing", null);
      world.projectRoot = yield* makeSite();
      const saveSite = Effect.fn("test.saveSite")(function* () {
        yield* TestClock.adjust("1 minute");
        const tabId = yield* openTab(site.thread.id, "localhost:5173", {});
        yield* versions.save(
          desktopSave(site.thread.id, addRun(site), tabId, { root: "", route: "/", port: 5173 }),
        );
      });
      const saveDesign = Effect.fn("test.saveDesign")(function* (number: number) {
        yield* TestClock.adjust("1 minute");
        yield* versions.saveDesign({
          threadId: designing.thread.id,
          runId: null,
          snapshotId: designId(number),
          number,
          frame: presetFrame("png", PREVIEW_VERSION_SIZES.desktop, 0),
          captures: [],
        });
      });
      const listed = Effect.forEach([site, designing], ({ thread }) =>
        versions
          .list({ threadId: thread.id, includeDesign: true })
          .pipe(Effect.map((result) => result.versions.map((entry) => entry.version))),
      );
      yield* saveSite();
      yield* saveSite();
      yield* saveDesign(1);
      expect(yield* listed).toEqual([[2, 1], [1]]);
      yield* saveDesign(2);
      expect(yield* listed).toEqual([[2, 1], [2]]);
      yield* saveSite();
      expect(yield* listed).toEqual([[3, 2], []]);
    }).pipe(Effect.provide(layerFor(world, { maxStoreBytes: Math.floor(imageBytes * 2.5) })));
  });

  it.effect("removes the files of deleted conversations and leaves the rest", () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      const versions = yield* PreviewVersions.PreviewVersions;
      const fileSystem = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      const workspace = yield* makeSite();
      const save = Effect.fn("test.save")(function* (name: string) {
        const fixture = addThread(world, name, workspace);
        const threadId = fixture.thread.id;
        const url = yield* pageUrl(threadId, workspace, "site/index.html");
        const saved = yield* versions.save(
          desktopSave(threadId, addRun(fixture), yield* openTab(threadId, url, {})),
        );
        const folder = storeFolder(config.stateDir, threadId);
        return { fixture, folder, image: `${folder}/${saved.id}.png` };
      });
      const deleted = yield* save("thread-deleted");
      const live = yield* save("thread-live");
      const unknown = yield* save("thread-unknown");
      yield* fileSystem.writeFileString(`${live.folder}/.tmp-interrupted`, "partial");
      deleted.fixture.thread.deletedAt = "2026-12-17T12:00:00.000Z";
      world.threads.delete(unknown.fixture.thread.id);

      expect((yield* versions.sweep).bytes).toBe(pngBytes(64, 40).length * 2);
      expect(yield* fileSystem.exists(deleted.folder)).toBe(false);
      expect(yield* fileSystem.exists(`${live.folder}/.tmp-interrupted`)).toBe(false);
      expect(yield* fileSystem.exists(live.image)).toBe(true);
      // A conversation the database can't place may be one a restored backup brings back.
      expect(yield* fileSystem.exists(unknown.image)).toBe(true);
    }).pipe(Effect.provide(layerFor(world)));
  });
});
