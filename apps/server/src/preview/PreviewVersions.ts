// oxlint-disable effecttsgo/node-builtin-import -- sha256 names store folders and site keys.
import * as NodeCrypto from "node:crypto";

import {
  INCOGNITO_BROWSER_PROFILE_ID,
  PREVIEW_VERSION_FRAME_MAX_LENGTH,
  PREVIEW_VERSION_SIZES,
  PreviewVersion,
  PreviewVersionError,
  type OrchestrationV2AppThread,
  type OrchestrationV2Run,
  type PreviewVersionFrame,
  type PreviewVersionHoldInput,
  type PreviewVersionKeepInput,
  type PreviewVersionListInput,
  type PreviewVersionListResult,
  type PreviewVersionReadInput,
  type PreviewVersionReadResult,
  PreviewVersionSaveInput,
  RunId,
  type PreviewVersionUsage,
  type ProviderInstanceId,
  type PreviewVersionVariant,
  type PreviewVersionVariantTarget,
  type ThreadId,
} from "@t3tools/contracts";
import { isWindowsRenameLock } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { readImageDimensions } from "@t3tools/shared/imageDimensions";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { isLoopbackHost } from "@t3tools/shared/preview";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import { ASSET_ROUTE_PREFIX } from "../assets/AssetAccess.ts";
import * as AssetSigner from "../assets/AssetSigner.ts";
import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { DesignSandbox } from "../design/DesignSandbox.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as PreviewManager from "./Manager.ts";
import { capturePreviewVersion, versionTargetMismatch } from "./PreviewVersionCapture.ts";
import * as ServerBrowser from "./ServerBrowser.ts";

interface AgentPage extends Pick<PreviewVersionSaveInput, "threadId" | "runId" | "tabId"> {
  readonly providerInstanceId: ProviderInstanceId;
  readonly url: string;
}

export class PreviewVersions extends Context.Service<
  PreviewVersions,
  {
    readonly agentTarget: (page: AgentPage) => Effect.Effect<string, PreviewVersionError>;
    readonly saveForAgent: (page: AgentPage) => Effect.Effect<PreviewVersion, PreviewVersionError>;
    readonly list: (
      input: PreviewVersionListInput,
    ) => Effect.Effect<PreviewVersionListResult, PreviewVersionError>;
    readonly read: (
      input: PreviewVersionReadInput,
    ) => Effect.Effect<PreviewVersionReadResult, PreviewVersionError>;
    readonly save: (
      input: PreviewVersionSaveInput,
      caller?: Pick<AuthenticatedSession, "subject">,
    ) => Effect.Effect<PreviewVersion, PreviewVersionError>;
    /** Saves the pictures of a design, once per snapshot. The first is its desktop top. */
    readonly saveDesign: (input: {
      readonly threadId: ThreadId;
      readonly runId: RunId | null;
      readonly snapshotId: string;
      readonly number: number;
      readonly frame: PreviewVersionFrame;
      readonly captures: ReadonlyArray<{
        readonly target: PreviewVersionVariantTarget;
        readonly frame: PreviewVersionFrame;
      }>;
    }) => Effect.Effect<PreviewVersion, PreviewVersionError>;
    readonly removeDesign: (threadId: ThreadId, snapshotId: string) => Effect.Effect<void>;
    /** A kept version is never removed to make room. */
    readonly keep: (
      input: PreviewVersionKeepInput,
    ) => Effect.Effect<PreviewVersion, PreviewVersionError>;
    /** Until the scope closes, these versions are never removed to make room. */
    readonly hold: (input: PreviewVersionHoldInput) => Effect.Effect<void, never, Scope.Scope>;
    /** Removes deleted conversations' files and crash leftovers, then says what is left. */
    readonly sweep: Effect.Effect<PreviewVersionUsage, PreviewVersionError>;
  }
>()("t3/preview/PreviewVersions") {}

type CaptureFrame = (
  input: PreviewVersionSaveInput,
) => Effect.Effect<PreviewVersionFrame, PreviewVersionError, ServerBrowser.ServerBrowser>;

const STORE_FOLDER = "preview-versions";
const MAX_VERSIONS_PER_THREAD = 60;
const MAX_STORE_BYTES = 768 * 1024 * 1024;
/** Pruning goes below the cap, so the saves after it skip the whole-store scan. */
const PRUNE_TARGET_RATIO = 0.9;
const MAX_METADATA_BYTES = 64 * 1024;
const MAX_IMAGE_DIMENSION = 16_384;
/** Re-encoded behind the longer prefix, a stored image still fits a read result. */
const MAX_IMAGE_BYTES =
  Math.floor((PREVIEW_VERSION_FRAME_MAX_LENGTH - "data:image/jpeg;base64,".length) / 4) * 3;
const CAPTURE_TIMEOUT = "45 seconds";
const ACTIVE_RUN_STATUSES: ReadonlySet<OrchestrationV2Run["status"]> = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);
const UNSTARTED_RUN_STATUSES: ReadonlySet<OrchestrationV2Run["status"]> = new Set([
  "preparing",
  "queued",
]);

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const UUID_PATTERN = new RegExp(`^${UUID}$`);
const THREAD_FOLDER_PATTERN = /^[0-9a-f]{64}$/;
const VERSION_FILE_PATTERN = new RegExp(`^(${UUID})\\.(json|png|jpg)$`);
/** An extra capture's image is named for its version too, so a scan knows whose it is. */
const CAPTURE_FILE_PATTERN = new RegExp(`^(${UUID})\\.(${UUID})\\.(png|jpg)$`);
const TEMPORARY_PREFIX = ".tmp-";
const FRAME_SRC_PATTERN = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]*={0,2})$/;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const ImageType = Schema.Literals(["png", "jpeg"]);
type ImageType = typeof ImageType.Type;
const IMAGE_EXTENSION: Record<ImageType, "png" | "jpg"> = { png: "png", jpeg: "jpg" };

const StoredImage = Schema.Struct({
  type: ImageType,
  bytes: Schema.Int.check(Schema.isGreaterThan(0)),
});

const StoredVersion = Schema.Struct({
  format: Schema.Literal(1),
  version: PreviewVersion,
  image: StoredImage,
  /** The image of each of version.captures, by the capture's id. */
  captureImages: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.String.check(Schema.isPattern(UUID_PATTERN)),
        ...StoredImage.fields,
      }),
    ),
  ),
});
type StoredVersion = typeof StoredVersion.Type;
const StoredVersionJson = Schema.fromJsonString(StoredVersion);
const decodeStoredVersion = Schema.decodeUnknownOption(StoredVersionJson);
const encodeStoredVersion = Schema.encodeSync(StoredVersionJson);

/** The claims AssetAccess signs for an HTML page it serves from a workspace. */
const decodeWorkspacePageClaims = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.Literal(1),
      kind: Schema.Literal("workspace-file"),
      workspaceRoot: Schema.String,
      baseRelativePath: Schema.String,
      expiresAt: Schema.Number,
    }),
  ),
);

type VersionDraft = Omit<PreviewVersion, "id" | "version" | "createdAt">;

interface FrameImage {
  readonly type: ImageType;
  readonly bytes: Uint8Array;
}

interface StoreEntry {
  readonly directory: string;
  readonly id: string;
  /** Null when the metadata is unreadable. */
  readonly threadId: ThreadId | null;
  readonly kept: boolean;
  readonly source: PreviewVersion["source"];
  readonly createdAt: string;
  /** The version's own image and its captures' images. */
  readonly images: ReadonlyArray<string>;
  readonly bytes: number;
}

const DETAIL = {
  threadGone: "This conversation no longer exists.",
  projectGone: "This conversation's project no longer exists.",
  folderGone: "This conversation's project folder is missing.",
  runGone: "That reply isn't part of this conversation.",
  runWorking: "The reply is still working, so there's no finished page to save yet.",
  runUnfinished: "Only a reply that finished can save a version.",
  runSuperseded: "A newer reply has started, so this page may no longer match this reply.",
  tabGone: "The Preview tab for this page was closed.",
  tabRuntime: "This Preview tab runs in a different browser than the request says.",
  tabProfile: "This Preview tab uses a different browser profile than the request says.",
  tabEmpty: "The Preview tab has no page open.",
  pageLoading: "The page is still loading.",
  pageFailed: "The page didn't load, so there's nothing to save yet.",
  notAuthorized:
    "Only pages from this conversation's project files or local server can be saved as versions.",
  privateTab: "Pages in a private tab aren't saved as versions.",
  serverFrame:
    "Server tabs are captured by the environment, so the request can't include an image.",
  desktopFrame: "A desktop tab needs its captured image to save a version.",
  notHtml: "A version of a project file must be an HTML page.",
  badFrame: "The captured image is damaged or doesn't match the page size.",
  captureSlow: "Capturing the page took too long. Try again.",
  conflict: "This reply already saved a version of a different page.",
  readThread: "The conversation couldn't be read. Try again.",
  storage: "The version couldn't be saved. Try again.",
  keep: "The version couldn't be updated. Try again.",
  listFailed: "Saved versions couldn't be read. Try again.",
  versionGone: "This version is no longer saved.",
  imageGone: "This version's image is missing or damaged.",
  captureMismatch: "This page no longer matches the saved version.",
  captureSize: "The page couldn't be captured at this device's size.",
  captureTop: "The page couldn't be captured scrolled to its top.",
} as const;

const fail = (reason: PreviewVersionError["reason"], detail: string) =>
  new PreviewVersionError({ reason, detail });
const isPreviewVersionError = Schema.is(PreviewVersionError);
const isVersionInput = Schema.is(PreviewVersionSaveInput);
const isNotFound = (error: PlatformError.PlatformError) => error.reason._tag === "NotFound";
const sha256 = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
/** Designs share their run with the version of the site it built. */
const isSiteVersionOf = (runId: RunId) => (entry: StoredVersion) =>
  entry.version.source === undefined && entry.version.runId === runId;
const isDesign = ({ version }: StoredVersion) => version.source !== undefined;
const compareText = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
const newestFirst = (left: PreviewVersion, right: PreviewVersion) =>
  compareText(right.createdAt, left.createdAt) ||
  right.version - left.version ||
  compareText(right.id, left.id);

const captureFileName = (
  versionId: string,
  image: { readonly id: string; readonly type: ImageType },
) => `${versionId}.${image.id}.${IMAGE_EXTENSION[image.type]}`;

/** A stored version's image files and their sizes, its captures' included. */
const imagesOf = (stored: StoredVersion) => [
  { name: `${stored.version.id}.${IMAGE_EXTENSION[stored.image.type]}`, bytes: stored.image.bytes },
  ...(stored.captureImages ?? []).map((image) => ({
    name: captureFileName(stored.version.id, image),
    bytes: image.bytes,
  })),
];

const findCapture = (version: PreviewVersion, target: PreviewVersionVariantTarget) =>
  version.captures?.find(
    (capture) => capture.device === target.device && capture.region === target.region,
  );

/** Maps unexpected failures to one user-facing sentence and logs the cause. */
const failedWith =
  (detail: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, PreviewVersionError, R> =>
    effect.pipe(
      Effect.tapError((cause) =>
        isPreviewVersionError(cause)
          ? Effect.void
          : Effect.logWarning("Preview version storage failed.", { cause }),
      ),
      Effect.mapError((cause) => (isPreviewVersionError(cause) ? cause : fail("failed", detail))),
    );

const threadRead = <A>(effect: Effect.Effect<A, ProjectionStore.ProjectionStoreV2Error>) =>
  effect.pipe(
    Effect.catch((error) =>
      error._tag === "ProjectionStoreThreadNotFoundError"
        ? Effect.fail(fail("not-found", DETAIL.threadGone))
        : Effect.logWarning("Could not read a thread for preview versions.", {
            cause: error,
          }).pipe(Effect.andThen(Effect.fail(fail("failed", DETAIL.readThread)))),
    ),
  );

const hasSignature = (type: ImageType, bytes: Uint8Array) =>
  type === "png"
    ? PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)
    : bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;

/** Null unless the frame is a PNG or JPEG with the viewport's shape; a pixel ratio may scale it. */
const decodeFrame = (frame: PreviewVersionFrame): FrameImage | null => {
  const match =
    frame.src.length <= PREVIEW_VERSION_FRAME_MAX_LENGTH ? FRAME_SRC_PATTERN.exec(frame.src) : null;
  const data = match?.[2];
  if (!match || data === undefined || data.length === 0 || data.length % 4 !== 0) return null;
  const type: ImageType = match[1] === "png" ? "png" : "jpeg";
  const bytes: Uint8Array = Buffer.from(data, "base64");
  if (bytes.length > MAX_IMAGE_BYTES || !hasSignature(type, bytes)) return null;
  const size = readImageDimensions(bytes);
  if (!size || Math.max(size.width, size.height, frame.width, frame.height) > MAX_IMAGE_DIMENSION) {
    return null;
  }
  const scale = size.width / frame.width;
  const expectedHeight = frame.height * scale;
  return scale >= 0.25 &&
    scale <= 8 &&
    Math.abs(size.height - expectedHeight) <= Math.max(2, size.height * 0.03)
    ? { type, bytes }
    : null;
};

const decodedRoute = (route: string) => {
  try {
    return decodeURIComponent(route);
  } catch {
    return route;
  }
};

const siteKeyOf = (
  thread: OrchestrationV2AppThread,
  workspaceRoot: string,
  input: PreviewVersionSaveInput,
  platform: NodeJS.Platform,
) => {
  // The page versionTargetMismatch matches: `/about/` is `/about`, `/index.html` is `/`, and
  // Windows file names ignore case.
  const page = decodedRoute(input.route)
    .replace(/(^|\/)index\.html?$/i, "$1")
    .replace(/\/+$/, "");
  const fold = (text: string) =>
    input.port === null && platform === "win32" ? text.toLowerCase() : text;
  return sha256(
    JSON.stringify([
      "preview-site/1",
      thread.projectId,
      workspaceRoot,
      thread.branch,
      fold(input.root),
      // Sibling HTML revisions share the existing index.html history, with the route on each capture.
      input.port === null ? "" : page,
      input.runtime,
      input.profileId,
      input.port === null ? "file" : "server",
    ]),
  );
};

/** @public */
export const make = Effect.fn("PreviewVersions.make")(function* (options: {
  readonly capture: CaptureFrame;
  readonly maxVersionsPerThread?: number;
  readonly maxStoreBytes?: number;
}) {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const previewManager = yield* PreviewManager.PreviewManager;
  const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const workspacePaths = yield* WorkspacePaths.WorkspacePaths;
  const signer = yield* AssetSigner.AssetSigner;
  const serverBrowser = yield* ServerBrowser.ServerBrowser;
  const designs = yield* DesignSandbox;
  const platform = yield* HostProcess.Platform;
  const isWindows = platform === "win32";
  const maxVersionsPerThread = options.maxVersionsPerThread ?? MAX_VERSIONS_PER_THREAD;
  const maxStoreBytes = options.maxStoreBytes ?? MAX_STORE_BYTES;
  const storeRoot = path.join(config.stateDir, STORE_FOLDER);
  const threadLocks = yield* KeyedLock.make<ThreadId>();
  // Writes, pruning and the byte count change only with this permit.
  const storeLock = yield* Semaphore.make(1);
  let storeBytes: number | undefined;
  /** How many open comparisons show each version. */
  const held = new Map<string, number>();

  const threadDirectory = (threadId: ThreadId) => path.join(storeRoot, sha256(threadId));

  const listDirectory = (directory: string) =>
    fileSystem
      .readDirectory(directory)
      .pipe(Effect.catchIf(isNotFound, () => Effect.succeed<ReadonlyArray<string>>([])));

  const removeIfPresent = (file: string) =>
    fileSystem.remove(file).pipe(Effect.catchIf(isNotFound, () => Effect.void));

  const sizeOf = (file: string) =>
    fileSystem.stat(file).pipe(
      Effect.map((info) => Number(info.size)),
      Effect.orElseSucceed(() => 0),
    );

  const readStored = Effect.fn("PreviewVersions.readStored")(function* (file: string) {
    const info = yield* fileSystem.stat(file);
    if (info.type !== "File" || Number(info.size) > MAX_METADATA_BYTES) {
      return Option.none<StoredVersion>();
    }
    return decodeStoredVersion(yield* fileSystem.readFileString(file));
  });

  /** Unreadable or foreign entries are skipped and left on disk. */
  const readThreadVersions = Effect.fn("PreviewVersions.readThreadVersions")(function* (
    threadId: ThreadId,
  ) {
    const directory = threadDirectory(threadId);
    const ids = (yield* listDirectory(directory)).flatMap((name) => {
      const match = VERSION_FILE_PATTERN.exec(name);
      return match?.[1] !== undefined && match[2] === "json" ? [match[1]] : [];
    });
    const stored = yield* Effect.forEach(
      ids,
      (id) =>
        readStored(path.join(directory, `${id}.json`)).pipe(
          Effect.map(
            Option.filter(
              (entry) => entry.version.id === id && entry.version.threadId === threadId,
            ),
          ),
          Effect.catch((cause) =>
            Effect.logWarning("Skipped an unreadable preview version.", { cause }).pipe(
              Effect.as(Option.none<StoredVersion>()),
            ),
          ),
        ),
      { concurrency: 8 },
    );
    return stored.flatMap((entry) => (Option.isSome(entry) ? [entry.value] : []));
  });

  /** None when the thread has no readable metadata for the version `id`. */
  const readOwnStored = (threadId: ThreadId, id: string) =>
    readStored(path.join(threadDirectory(threadId), `${id}.json`)).pipe(
      Effect.catchIf(isNotFound, () => Effect.succeed(Option.none<StoredVersion>())),
      Effect.map(
        Option.filter((entry) => entry.version.id === id && entry.version.threadId === threadId),
      ),
    );

  /** The file and type of the image `id` reads: a version's own, or a capture its version lists. */
  const locateImage = Effect.fn("PreviewVersions.locateImage")(function* (
    threadId: ThreadId,
    id: string,
  ) {
    const directory = threadDirectory(threadId);
    const stored = yield* readOwnStored(threadId, id);
    if (Option.isSome(stored)) {
      const { type } = stored.value.image;
      return Option.some({ file: path.join(directory, `${id}.${IMAGE_EXTENSION[type]}`), type });
    }
    // A capture has no metadata of its own; its file name names the version that lists it.
    const [owner] = (yield* listDirectory(directory)).flatMap((name) => {
      const match = CAPTURE_FILE_PATTERN.exec(name);
      return match?.[1] !== undefined && match[2] === id ? [match[1]] : [];
    });
    if (owner === undefined) return Option.none();
    const parent = yield* readOwnStored(threadId, owner);
    const image =
      Option.isSome(parent) && parent.value.version.captures?.some((capture) => capture.id === id)
        ? parent.value.captureImages?.find((entry) => entry.id === id)
        : undefined;
    return image === undefined
      ? Option.none()
      : Option.some({
          file: path.join(directory, captureFileName(owner, image)),
          type: image.type,
        });
  });

  /** Readers see the file it replaces or the whole new one. */
  const writeAtomically = Effect.fn("PreviewVersions.writeAtomically")(function* (
    directory: string,
    name: string,
    bytes: Uint8Array,
  ) {
    const temporary = path.join(directory, `${TEMPORARY_PREFIX}${yield* random.uuidV4()}`);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const file = yield* fileSystem.open(temporary, { flag: "wx", mode: 0o600 });
        yield* file.writeAll(bytes);
        // Without the sync, a crash soon after the rename can leave the file empty.
        yield* file.sync;
      }),
    ).pipe(
      // Closed first: Windows refuses to rename open files, and scanners hold new ones briefly.
      Effect.andThen(
        fileSystem.rename(temporary, path.join(directory, name)).pipe(
          Effect.retry({
            while: (error) => isWindows && isWindowsRenameLock(error),
            times: 20,
            schedule: Schedule.spaced("50 millis"),
          }),
        ),
      ),
      Effect.onError(() => fileSystem.remove(temporary).pipe(Effect.ignore)),
    );
  });

  const syncDirectory = (directory: string) =>
    isWindows
      ? Effect.void
      : fileSystem.open(directory, { flag: "r" }).pipe(
          Effect.flatMap((handle) => handle.sync),
          Effect.scoped,
          Effect.ignore,
        );

  /** Metadata goes first, so a crash midway leaves orphan images the next scan removes. */
  const removeVersion = (directory: string, id: string, images: ReadonlyArray<string>) =>
    removeIfPresent(path.join(directory, `${id}.json`)).pipe(
      Effect.andThen(
        Effect.forEach(images, (name) => removeIfPresent(path.join(directory, name)), {
          discard: true,
        }),
      ),
    );

  const removeLeftovers = (directory: string, names: ReadonlyArray<string>) =>
    Effect.forEach(
      names,
      (name) => removeIfPresent(path.join(directory, name)).pipe(Effect.ignore),
      { discard: true },
    );

  /**
   * Writes happen under the store lock, so temporary files, images without metadata and captures
   * their metadata doesn't list are crash leftovers.
   */
  const scanStore = Effect.fn("PreviewVersions.scanStore")(function* () {
    const entries: StoreEntry[] = [];
    for (const folder of yield* listDirectory(storeRoot)) {
      if (!THREAD_FOLDER_PATTERN.test(folder)) continue;
      const directory = path.join(storeRoot, folder);
      const files = new Map<string, Array<string>>();
      for (const name of yield* listDirectory(directory)) {
        if (name.startsWith(TEMPORARY_PREFIX)) {
          yield* removeIfPresent(path.join(directory, name)).pipe(Effect.ignore);
          continue;
        }
        const id = (VERSION_FILE_PATTERN.exec(name) ?? CAPTURE_FILE_PATTERN.exec(name))?.[1];
        if (id !== undefined) files.set(id, [...(files.get(id) ?? []), name]);
      }
      for (const [id, names] of files) {
        const metadata = `${id}.json`;
        if (!names.includes(metadata)) {
          yield* removeLeftovers(directory, names);
          continue;
        }
        const images = names.filter((name) => name !== metadata);
        const stored = yield* readStored(path.join(directory, metadata)).pipe(
          Effect.orElseSucceed(() => Option.none<StoredVersion>()),
        );
        // Unreadable metadata can't tell its captures from leftovers, so it keeps them all.
        const listed = Option.isSome(stored)
          ? new Set((stored.value.captureImages ?? []).map((image) => captureFileName(id, image)))
          : null;
        const leftovers = images.filter(
          (name) => listed !== null && CAPTURE_FILE_PATTERN.test(name) && !listed.has(name),
        );
        yield* removeLeftovers(directory, leftovers);
        const kept = images.filter((name) => !leftovers.includes(name));
        let bytes = 0;
        for (const name of kept) bytes += yield* sizeOf(path.join(directory, name));
        entries.push({
          directory,
          id,
          threadId: Option.isSome(stored) ? stored.value.version.threadId : null,
          kept: Option.isSome(stored) && stored.value.version.kept === true,
          source: Option.isSome(stored) ? stored.value.version.source : undefined,
          // Unreadable metadata sorts oldest, so it goes first when space runs out.
          createdAt: Option.isSome(stored) ? stored.value.version.createdAt : "",
          images: kept,
          bytes,
        });
      }
    }
    return entries;
  });

  /** The design being built stays, so the site can always be compared with it. */
  const isReference = (threadId: ThreadId | null, source: PreviewVersion["source"]) =>
    threadId === null || source === undefined
      ? Effect.succeed(false)
      : designs.snapshotIndex(threadId).pipe(
          Effect.map((index) => index === null || index.referenceSnapshotId === source.snapshotId),
          Effect.orElseSucceed(() => true),
        );

  /** Callers pass only site versions or only designs, so neither takes the other's slots. */
  const pruneThread = Effect.fn("PreviewVersions.pruneThread")(function* (
    directory: string,
    existing: ReadonlyArray<StoredVersion>,
  ) {
    let freed = 0;
    const removable: Array<StoredVersion> = [];
    for (const entry of existing) {
      const { version } = entry;
      if (version.kept === true || held.has(version.id)) continue;
      if (!(yield* isReference(version.threadId, version.source))) removable.push(entry);
    }
    // The new version and every protected one hold a slot.
    const slots = maxVersionsPerThread - 1 - (existing.length - removable.length);
    const stale = removable
      .toSorted((left, right) => newestFirst(left.version, right.version))
      .slice(Math.max(0, slots));
    for (const entry of stale) {
      const images = imagesOf(entry);
      yield* removeVersion(
        directory,
        entry.version.id,
        images.map((image) => image.name),
      );
      for (const image of images) freed += image.bytes;
    }
    return freed;
  });

  const pruneStore = Effect.fn("PreviewVersions.pruneStore")(function* (
    entries: ReadonlyArray<StoreEntry>,
    newId: string | null,
  ) {
    let total = entries.reduce((sum, entry) => sum + entry.bytes, 0);
    const removeOldest = Effect.fnUntraced(function* (removable: ReadonlyArray<StoreEntry>) {
      if (total <= maxStoreBytes) return;
      for (const entry of removable.toSorted((left, right) =>
        compareText(left.createdAt, right.createdAt),
      )) {
        if (total <= maxStoreBytes * PRUNE_TARGET_RATIO) break;
        // Removing a version without an image frees nothing, so it stays listed.
        if (entry.id === newId || entry.kept || held.has(entry.id) || entry.bytes === 0) continue;
        if (yield* isReference(entry.threadId, entry.source)) continue;
        yield* removeVersion(entry.directory, entry.id, entry.images);
        total -= entry.bytes;
      }
    });
    const isSite = (entry: StoreEntry) => entry.threadId !== null && entry.source === undefined;
    yield* removeOldest(entries.filter((entry) => !isSite(entry)));
    // A design can be drawn again and an old site can't, so saving a design never removes one,
    // even when that leaves the store over its limit.
    if (!entries.some((entry) => entry.id === newId && entry.source !== undefined)) {
      yield* removeOldest(entries.filter(isSite));
    }
    storeBytes = total;
    return total;
  });

  const enforceStoreBound = Effect.fn("PreviewVersions.enforceStoreBound")(function* (
    newId: string,
    addedBytes: number,
  ) {
    if (storeBytes !== undefined && storeBytes + addedBytes <= maxStoreBytes) {
      storeBytes += addedBytes;
      return;
    }
    yield* pruneStore(yield* scanStore(), newId);
  });

  /** The save already landed; space upkeep that fails is retried by the next save. */
  const keepWithinBounds = <E, R>(upkeep: Effect.Effect<void, E, R>) =>
    upkeep.pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Preview version pruning failed.", { cause }).pipe(
          Effect.andThen(
            Effect.sync(() => {
              storeBytes = undefined;
            }),
          ),
        ),
      ),
    );

  const commit = Effect.fn("PreviewVersions.commit")(function* (
    draft: VersionDraft,
    image: FrameImage,
  ) {
    const existing = yield* readThreadVersions(draft.threadId);
    const saved = existing.find(isSiteVersionOf(draft.runId));
    if (saved) {
      if (
        saved.version.siteKey === draft.siteKey &&
        (draft.port !== null || saved.version.route === draft.route)
      )
        return saved.version;
      return yield* fail("conflict", DETAIL.conflict);
    }
    const id = yield* random.uuidV4();
    const version: PreviewVersion = {
      ...draft,
      id,
      version:
        1 +
        Math.max(
          0,
          ...existing
            .filter((entry) => entry.version.siteKey === draft.siteKey)
            .map((entry) => entry.version.version),
        ),
      createdAt: DateTime.formatIso(yield* DateTime.now),
    };
    const directory = threadDirectory(draft.threadId);
    yield* fileSystem.makeDirectory(directory, { recursive: true, mode: 0o700 });
    yield* writeAtomically(directory, `${id}.${IMAGE_EXTENSION[image.type]}`, image.bytes);
    yield* writeAtomically(
      directory,
      `${id}.json`,
      new TextEncoder().encode(
        encodeStoredVersion({
          format: 1,
          version,
          image: { type: image.type, bytes: image.bytes.length },
        }),
      ),
    );
    yield* syncDirectory(directory);
    yield* keepWithinBounds(
      pruneThread(
        directory,
        existing.filter((entry) => !isDesign(entry)),
      ).pipe(Effect.flatMap((freed) => enforceStoreBound(id, image.bytes.length - freed))),
    );
    return version;
  }, failedWith(DETAIL.storage));

  /** The image goes first, so a crash before the metadata lists it leaves a leftover a scan removes. */
  const commitCapture = Effect.fn("PreviewVersions.commitCapture")(function* (
    threadId: ThreadId,
    versionId: string,
    target: PreviewVersionVariantTarget,
    frame: PreviewVersionFrame,
    image: FrameImage,
  ) {
    // Another thread's save may have pruned the version since it was checked.
    const stored = yield* readOwnStored(threadId, versionId);
    if (Option.isNone(stored)) return yield* fail("not-found", DETAIL.versionGone);
    if (findCapture(stored.value.version, target)) return stored.value.version;
    const capture: PreviewVersionVariant = {
      device: target.device,
      region: target.region,
      id: yield* random.uuidV4(),
      width: frame.width,
      height: frame.height,
      scrollX: frame.scrollX,
      scrollY: frame.scrollY,
    };
    const version: PreviewVersion = {
      ...stored.value.version,
      captures: [...(stored.value.version.captures ?? []), capture],
    };
    const captureImage = { id: capture.id, type: image.type, bytes: image.bytes.length };
    const directory = threadDirectory(threadId);
    const imageName = captureFileName(versionId, captureImage);
    yield* writeAtomically(directory, imageName, image.bytes);
    yield* writeAtomically(
      directory,
      `${versionId}.json`,
      new TextEncoder().encode(
        encodeStoredVersion({
          ...stored.value,
          version,
          captureImages: [...(stored.value.captureImages ?? []), captureImage],
        }),
      ),
    ).pipe(
      Effect.onError(() => removeIfPresent(path.join(directory, imageName)).pipe(Effect.ignore)),
    );
    yield* syncDirectory(directory);
    yield* keepWithinBounds(enforceStoreBound(versionId, image.bytes.length));
    return version;
  }, failedWith(DETAIL.storage));

  const commitDesign = Effect.fn("PreviewVersions.commitDesign")(function* (
    draft: Omit<PreviewVersion, "id" | "createdAt" | "captures">,
    image: FrameImage,
    captures: ReadonlyArray<{
      readonly target: PreviewVersionVariantTarget;
      readonly frame: PreviewVersionFrame;
      readonly image: FrameImage;
    }>,
  ) {
    const existing = yield* readThreadVersions(draft.threadId);
    const saved = existing.find(
      ({ version }) => version.source?.snapshotId === draft.source?.snapshotId && version.source,
    );
    if (saved) return saved.version;
    const id = yield* random.uuidV4();
    const directory = threadDirectory(draft.threadId);
    yield* fileSystem.makeDirectory(directory, { recursive: true, mode: 0o700 });
    yield* writeAtomically(directory, `${id}.${IMAGE_EXTENSION[image.type]}`, image.bytes);
    const variants: Array<PreviewVersionVariant> = [];
    const captureImages: Array<{ id: string; type: ImageType; bytes: number }> = [];
    let bytes = image.bytes.length;
    for (const { target, frame, image: extra } of captures) {
      const { src: _src, ...size } = frame;
      const captureImage = {
        id: yield* random.uuidV4(),
        type: extra.type,
        bytes: extra.bytes.length,
      };
      yield* writeAtomically(directory, captureFileName(id, captureImage), extra.bytes);
      variants.push({ ...target, id: captureImage.id, ...size });
      captureImages.push(captureImage);
      bytes += captureImage.bytes;
    }
    const version: PreviewVersion = {
      ...draft,
      id,
      createdAt: DateTime.formatIso(yield* DateTime.now),
      captures: variants,
    };
    yield* writeAtomically(
      directory,
      `${id}.json`,
      new TextEncoder().encode(
        encodeStoredVersion({
          format: 1,
          version,
          image: { type: image.type, bytes: image.bytes.length },
          captureImages,
        }),
      ),
    );
    yield* syncDirectory(directory);
    yield* keepWithinBounds(
      pruneThread(directory, existing.filter(isDesign)).pipe(
        Effect.flatMap((freed) => enforceStoreBound(id, bytes - freed)),
      ),
    );
    return version;
  }, failedWith(DETAIL.storage));

  const requireThread = Effect.fn("PreviewVersions.requireThread")(function* (threadId: ThreadId) {
    const thread = yield* threadRead(projectionStore.findThread(threadId));
    if (thread === null || thread.deletedAt !== null) {
      return yield* fail("not-found", DETAIL.threadGone);
    }
    return thread;
  });

  const readRun = Effect.fn("PreviewVersions.readRun")(function* (
    input: Pick<PreviewVersionSaveInput, "threadId" | "runId">,
  ) {
    const { thread, runs } = yield* threadRead(
      projectionStore.getThreadRecords(input.threadId, ["runs"], { runIds: [input.runId] }),
    );
    if (thread.deletedAt !== null) return yield* fail("not-found", DETAIL.threadGone);
    const run = runs.find((entry) => entry.id === input.runId && entry.threadId === input.threadId);
    if (!run) return yield* fail("not-found", DETAIL.runGone);
    return { thread, run };
  });

  const readWorkspaceRoot = Effect.fn("PreviewVersions.readWorkspaceRoot")(function* (
    thread: OrchestrationV2AppThread,
  ) {
    const project = yield* projectStore.get(thread.projectId).pipe(failedWith(DETAIL.readThread));
    if (Option.isNone(project)) return yield* fail("not-found", DETAIL.projectGone);
    return thread.worktreePath ?? project.value.workspaceRoot;
  });

  /** The run's own ready checkpoint, once no later run can have changed its files. */
  const verifyLatestRun = Effect.fn("PreviewVersions.verifyLatestRun")(function* (
    run: OrchestrationV2Run,
  ) {
    if (run.status !== "completed") {
      return yield* ACTIVE_RUN_STATUSES.has(run.status)
        ? fail("not-ready", DETAIL.runWorking)
        : fail("not-allowed", DETAIL.runUnfinished);
    }
    const context = yield* threadRead(projectionStore.getCheckpointContext(run.threadId));
    const later = context.runs
      .filter((entry) => entry.ordinal > run.ordinal && !UNSTARTED_RUN_STATUSES.has(entry.status))
      .map((entry) => entry.id);
    if (later.length > 0) {
      const { runs } = yield* threadRead(
        projectionStore.getThreadRecords(run.threadId, ["runs"], { runIds: later }),
      );
      // A run cancelled while queued never touched the files.
      if (runs.some((entry) => ACTIVE_RUN_STATUSES.has(entry.status) || entry.startedAt !== null)) {
        return yield* fail("not-allowed", DETAIL.runSuperseded);
      }
    }
    const checkpoint = context.checkpoints.find(
      (entry) => entry.id === run.checkpointId && entry.runId === run.id,
    );
    return checkpoint?.status === "ready" ? checkpoint.id : null;
  });

  const verifyTab = Effect.fn("PreviewVersions.verifyTab")(function* (
    input: PreviewVersionSaveInput,
  ) {
    const { sessions } = yield* previewManager.list({ threadId: input.threadId });
    const session = sessions.find((entry) => entry.tabId === input.tabId);
    if (!session) return yield* fail("not-found", DETAIL.tabGone);
    // Desktop clients open their tabs without a runtime.
    if ((session.runtime ?? "desktop") !== input.runtime) {
      return yield* fail("invalid", DETAIL.tabRuntime);
    }
    if ((session.profileId ?? null) !== input.profileId) {
      return yield* fail("invalid", DETAIL.tabProfile);
    }
    const status = session.navStatus;
    if (status._tag === "Idle") return yield* fail("invalid", DETAIL.tabEmpty);
    if (input.desktopFrame && input.runtime === "server" && session.headless) {
      return yield* fail("invalid", DETAIL.serverFrame);
    }
    // A client already took its frame. A server capture waits for a load in flight itself.
    if (input.desktopFrame && status._tag === "Loading") {
      return yield* fail("not-ready", DETAIL.pageLoading);
    }
    if (input.desktopFrame && status._tag === "LoadFailed") {
      return yield* fail("not-ready", DETAIL.pageFailed);
    }
    return status.url;
  });

  /** A workspace page counts only behind an asset token this server signed for the thread's folder. */
  const verifyWorkspaceToken = Effect.fn("PreviewVersions.verifyWorkspaceToken")(function* (
    page: URL,
    workspaceRoot: string,
  ) {
    const prefix = `${ASSET_ROUTE_PREFIX}/`;
    const suffix = page.pathname.startsWith(prefix) ? page.pathname.slice(prefix.length) : "";
    const separator = suffix.indexOf("/");
    const [payload, signature, extra] = suffix.slice(0, Math.max(0, separator)).split(".");
    if (separator <= 0 || !payload || !signature || extra !== undefined) {
      return yield* fail("not-allowed", DETAIL.notAuthorized);
    }
    const signed = yield* signer.verify(payload, signature).pipe(failedWith(DETAIL.storage));
    const json = signed ? Base64Url.decodeString(payload) : null;
    const claims =
      json !== null && Result.isSuccess(json)
        ? decodeWorkspacePageClaims(json.success)
        : Option.none();
    if (Option.isNone(claims)) return yield* fail("not-allowed", DETAIL.notAuthorized);
    const canonicalRoot = yield* workspacePaths.normalizeWorkspaceRoot(workspaceRoot).pipe(
      Effect.flatMap((root) => fileSystem.realPath(root)),
      Effect.mapError(() => fail("not-found", DETAIL.folderGone)),
    );
    if (claims.value.workspaceRoot !== canonicalRoot) {
      return yield* fail("not-allowed", DETAIL.notAuthorized);
    }
    return { ...claims.value, route: suffix.slice(separator) };
  });

  const resolveAgentPage = Effect.fn("PreviewVersions.resolveAgentPage")(function* (
    agent: AgentPage,
  ) {
    const { threadId, tabId, runId } = agent;
    const shell = yield* threadRead(projectionStore.getThreadShell(threadId));
    if (
      !shell ||
      shell.archivedAt !== null ||
      shell.activeRunId !== runId ||
      shell.providerInstanceId !== agent.providerInstanceId
    ) {
      return yield* fail("not-allowed", "The calling agent no longer owns this run.");
    }
    const { sessions } = yield* previewManager.list({ threadId });
    const tab = sessions.find((entry) => entry.tabId === tabId && entry.threadId === threadId);
    if (!tab) return yield* fail("not-found", DETAIL.tabGone);
    if (tab.runtime !== "server") return yield* fail("not-allowed", "Use a server Preview tab.");
    if (tab.profileId === INCOGNITO_BROWSER_PROFILE_ID)
      return yield* fail("not-allowed", DETAIL.privateTab);
    if (tab.navStatus._tag !== "Success" || tab.navStatus.url !== agent.url) {
      return yield* fail("invalid", DETAIL.captureMismatch);
    }
    const page = URL.parse(agent.url);
    if (!page || !/^https?:$/.test(page.protocol) || page.username || page.password) {
      return yield* fail("not-allowed", DETAIL.notAuthorized);
    }
    const { thread, run } = yield* readRun(agent);
    if (run.status !== "running" || run.providerInstanceId !== agent.providerInstanceId) {
      return yield* fail("not-allowed", "The calling agent no longer owns this run.");
    }
    const workspace = yield* readWorkspaceRoot(thread);
    let root = "";
    let route = page.pathname;
    let port: number | null = Number(page.port || (page.protocol === "https:" ? 443 : 80));
    if (route.startsWith(`${ASSET_ROUTE_PREFIX}/`)) {
      const claims = yield* verifyWorkspaceToken(page, workspace);
      if (
        claims.expiresAt <= DateTime.toEpochMillis(yield* DateTime.now) ||
        !/\.html?$/i.test(claims.route)
      ) {
        return yield* fail("not-allowed", DETAIL.notAuthorized);
      }
      root = claims.baseRelativePath === "." ? "" : claims.baseRelativePath.replaceAll("\\", "/");
      route = claims.route;
      port = null;
    } else if (!isLoopbackHost(page.hostname)) {
      return yield* fail("not-allowed", DETAIL.notAuthorized);
    }
    const input = {
      threadId,
      tabId,
      runId,
      root,
      route,
      port,
      runtime: tab.runtime,
      profileId: tab.profileId ?? null,
      desktopFrame: null,
    };
    if (!isVersionInput(input) || versionTargetMismatch(agent.url, input, platform)) {
      return yield* fail("invalid", DETAIL.captureMismatch);
    }
    return {
      input,
      thread,
      run,
      agent,
      workspaceRoot: workspace,
      siteKey: siteKeyOf(thread, workspace, input, platform),
    };
  });

  const verifyPage = Effect.fn("PreviewVersions.verifyPage")(function* (
    url: string,
    input: PreviewVersionSaveInput,
    workspaceRoot: string,
  ) {
    const page = URL.parse(url);
    if (!page || (page.protocol !== "http:" && page.protocol !== "https:")) {
      return yield* fail("not-allowed", DETAIL.notAuthorized);
    }
    if (input.port === null) yield* verifyWorkspaceToken(page, workspaceRoot);
    // The capture applies the same match to the live page.
    const mismatch = versionTargetMismatch(url, input, platform);
    if (mismatch === null) return;
    return yield* input.port !== null && !isLoopbackHost(page.hostname)
      ? fail("not-allowed", DETAIL.notAuthorized)
      : fail("invalid", mismatch);
  });

  // A backstop above the capture's own load and settle waits.
  const captureServerFrame = (input: PreviewVersionSaveInput) =>
    options.capture(input).pipe(
      Effect.provideService(ServerBrowser.ServerBrowser, serverBrowser),
      Effect.timeoutOrElse({
        duration: CAPTURE_TIMEOUT,
        orElse: () => Effect.fail(fail("failed", DETAIL.captureSlow)),
      }),
    );

  const saveVerified = Effect.fn("PreviewVersions.saveVerified")(function* (
    input: PreviewVersionSaveInput,
    active?: Effect.Success<ReturnType<typeof resolveAgentPage>>,
  ) {
    const { thread, run } = active ?? (yield* readRun(input));
    const workspaceRoot = active?.workspaceRoot ?? (yield* readWorkspaceRoot(thread));
    const siteKey = active?.siteKey ?? siteKeyOf(thread, workspaceRoot, input, platform);
    // A retry after the tab moved on still returns what the first save stored.
    const saved = (yield* readThreadVersions(input.threadId).pipe(
      failedWith(DETAIL.listFailed),
    )).find(isSiteVersionOf(input.runId));
    if (saved) {
      if (
        active &&
        (saved.version.tabId !== input.tabId ||
          saved.version.route !== input.route ||
          saved.version.port !== input.port)
      )
        return yield* fail("conflict", DETAIL.conflict);
      if (
        saved.version.siteKey === siteKey &&
        (input.port !== null || saved.version.route === input.route)
      )
        return saved.version;
      return yield* fail("conflict", DETAIL.conflict);
    }
    const checkpoint = active ? null : yield* verifyLatestRun(run);
    if (!active) yield* verifyPage(yield* verifyTab(input), input, workspaceRoot);
    const frame = input.desktopFrame ?? (yield* captureServerFrame(input));
    const image = decodeFrame(frame);
    if (!image) return yield* fail("invalid", DETAIL.badFrame);
    return yield* storeLock.withPermits(1)(
      Effect.gen(function* () {
        if (active && (yield* resolveAgentPage(active.agent)).siteKey !== siteKey) {
          return yield* fail("invalid", DETAIL.captureMismatch);
        }
        return yield* commit(
          {
            threadId: input.threadId,
            runId: input.runId,
            tabId: input.tabId,
            runtime: input.runtime,
            profileId: input.profileId,
            root: input.root,
            route: input.route,
            port: input.port,
            siteKey,
            branch: thread.branch,
            checkpoint,
            width: frame.width,
            height: frame.height,
            scrollX: frame.scrollX,
            scrollY: frame.scrollY,
          },
          image,
        );
      }),
    );
  });

  /** Adds a frame at a preset size to this run's version while it is still the thread's latest. */
  const saveCapture = Effect.fn("PreviewVersions.saveCapture")(function* (
    input: PreviewVersionSaveInput,
    variant: NonNullable<PreviewVersionSaveInput["variant"]>,
  ) {
    const { thread, run } = yield* readRun(input);
    const workspaceRoot = yield* readWorkspaceRoot(thread);
    const versionId = variant.versionId.toLowerCase();
    const stored = UUID_PATTERN.test(versionId)
      ? yield* readOwnStored(input.threadId, versionId).pipe(failedWith(DETAIL.listFailed))
      : Option.none<StoredVersion>();
    if (Option.isNone(stored)) return yield* fail("not-found", DETAIL.versionGone);
    const version = stored.value.version;
    if (
      version.runId !== input.runId ||
      version.tabId !== input.tabId ||
      version.runtime !== input.runtime ||
      version.profileId !== input.profileId ||
      version.root !== input.root ||
      version.route !== input.route ||
      version.port !== input.port ||
      version.siteKey !== siteKeyOf(thread, workspaceRoot, input, platform)
    ) {
      return yield* fail("invalid", DETAIL.captureMismatch);
    }
    // A retry returns what the first save stored, without capturing again.
    if (findCapture(version, variant)) return version;
    yield* verifyLatestRun(run);
    const url = yield* verifyTab(input);
    yield* verifyPage(url, input, workspaceRoot);
    const frame = input.desktopFrame ?? (yield* captureServerFrame(input));
    const size = PREVIEW_VERSION_SIZES[variant.device];
    if (frame.width !== size.width || frame.height !== size.height) {
      return yield* fail("invalid", DETAIL.captureSize);
    }
    if (variant.region === "top" && frame.scrollY !== 0) {
      return yield* fail("invalid", DETAIL.captureTop);
    }
    const image = decodeFrame(frame);
    if (!image) return yield* fail("invalid", DETAIL.badFrame);
    // A reply that started during the server capture may have changed the page.
    if (input.desktopFrame === null) yield* verifyLatestRun(run);
    return yield* storeLock.withPermits(1)(
      commitCapture(input.threadId, version.id, variant, frame, image),
    );
  });

  const save: PreviewVersions["Service"]["save"] = Effect.fn("PreviewVersions.save")(
    function* (input, caller) {
      if (input.profileId === INCOGNITO_BROWSER_PROFILE_ID) {
        return yield* fail("not-allowed", DETAIL.privateTab);
      }
      // The host draws non-headless server tabs in Electron. Only that authenticated desktop
      // can supply extra sizes, and the server always takes the original capture.
      if (
        input.runtime === "server" &&
        input.desktopFrame !== null &&
        (!input.variant || caller?.subject !== "desktop-bootstrap")
      ) {
        return yield* fail("invalid", DETAIL.serverFrame);
      }
      if (input.runtime === "desktop" && input.desktopFrame === null) {
        return yield* fail("invalid", DETAIL.desktopFrame);
      }
      if (input.port === null && !/\.html?$/i.test(input.route)) {
        return yield* fail("invalid", DETAIL.notHtml);
      }
      return yield* threadLocks.withLock(
        input.threadId,
        input.variant === undefined ? saveVerified(input) : saveCapture(input, input.variant),
      );
    },
  );

  const saveDesign: PreviewVersions["Service"]["saveDesign"] = Effect.fn(
    "PreviewVersions.saveDesign",
  )(function* (input) {
    const image = decodeFrame(input.frame);
    if (!image) return yield* fail("invalid", DETAIL.badFrame);
    const captures: Array<Parameters<typeof commitDesign>[2][number]> = [];
    for (const { target, frame } of input.captures) {
      const extra = decodeFrame(frame);
      if (!extra) return yield* fail("invalid", DETAIL.badFrame);
      captures.push({ target, frame, image: extra });
    }
    return yield* storeLock.withPermits(1)(
      Effect.gen(function* () {
        const thread = yield* requireThread(input.threadId);
        // Under the same permit as removal, so a late capture can't recreate deleted pictures.
        const index = yield* designs
          .snapshotIndex(input.threadId)
          .pipe(failedWith(DETAIL.readThread));
        if (!index?.ids.has(input.snapshotId)) return yield* fail("not-found", DETAIL.versionGone);
        return yield* commitDesign(
          {
            threadId: input.threadId,
            runId: input.runId ?? RunId.make(`design:${input.snapshotId}`),
            tabId: "design",
            runtime: "server",
            profileId: null,
            root: "",
            route: `/D${input.number}`,
            port: null,
            siteKey: sha256(`preview-design/1:${thread.projectId}:${input.threadId}`),
            version: input.number,
            branch: thread.branch,
            checkpoint: null,
            width: input.frame.width,
            height: input.frame.height,
            scrollX: input.frame.scrollX,
            scrollY: input.frame.scrollY,
            source: { kind: "design", snapshotId: input.snapshotId, number: input.number },
          },
          image,
          captures,
        );
      }),
    );
  });

  const removeDesign = Effect.fn("PreviewVersions.removeDesign")(function* (
    threadId: ThreadId,
    snapshotId: string,
  ) {
    yield* storeLock.withPermits(1)(
      keepWithinBounds(
        Effect.gen(function* () {
          const existing = yield* readThreadVersions(threadId);
          for (const entry of existing) {
            if (entry.version.source?.snapshotId !== snapshotId) continue;
            const images = imagesOf(entry);
            yield* removeVersion(
              threadDirectory(threadId),
              entry.version.id,
              images.map(({ name }) => name),
            );
            if (storeBytes !== undefined) {
              for (const image of images) storeBytes -= image.bytes;
            }
          }
        }),
      ),
    );
  });

  const list: PreviewVersions["Service"]["list"] = Effect.fn("PreviewVersions.list")(
    function* (input) {
      yield* requireThread(input.threadId);
      const stored = yield* readThreadVersions(input.threadId).pipe(failedWith(DETAIL.listFailed));
      return {
        versions: stored
          .map((entry) => entry.version)
          .filter((version) => input.includeDesign === true || version.source === undefined)
          .toSorted(newestFirst),
      };
    },
  );

  const read: PreviewVersions["Service"]["read"] = Effect.fn("PreviewVersions.read")(
    function* (input) {
      yield* requireThread(input.threadId);
      const id = input.id.toLowerCase();
      if (!UUID_PATTERN.test(id)) return yield* fail("not-found", DETAIL.versionGone);
      const located = yield* locateImage(input.threadId, id).pipe(failedWith(DETAIL.listFailed));
      if (Option.isNone(located)) return yield* fail("not-found", DETAIL.versionGone);
      const { file, type } = located.value;
      const bytes = yield* fileSystem.stat(file).pipe(
        Effect.flatMap((info) =>
          info.type === "File" && Number(info.size) <= MAX_IMAGE_BYTES
            ? fileSystem.readFile(file)
            : Effect.succeed(null),
        ),
        Effect.catchIf(isNotFound, () => Effect.succeed(null)),
        failedWith(DETAIL.listFailed),
      );
      if (bytes === null || bytes.length > MAX_IMAGE_BYTES || !hasSignature(type, bytes)) {
        return yield* fail("not-found", DETAIL.imageGone);
      }
      return { src: `data:image/${type};base64,${Buffer.from(bytes).toString("base64")}` };
    },
  );

  const agentTarget = Effect.fn("PreviewVersions.agentTarget")(function* (agent: AgentPage) {
    return (yield* resolveAgentPage(agent)).siteKey;
  });
  const saveForAgent = Effect.fn("PreviewVersions.saveForAgent")(function* (agent: AgentPage) {
    return yield* threadLocks.withLock(
      agent.threadId,
      resolveAgentPage(agent).pipe(Effect.flatMap((page) => saveVerified(page.input, page))),
    );
  });

  const keep: PreviewVersions["Service"]["keep"] = Effect.fn("PreviewVersions.keep")(
    function* (input) {
      yield* requireThread(input.threadId);
      const id = input.id.toLowerCase();
      return yield* storeLock.withPermits(1)(
        Effect.gen(function* () {
          const stored = yield* readOwnStored(input.threadId, id);
          if (Option.isNone(stored)) return yield* fail("not-found", DETAIL.versionGone);
          const { kept = false, ...rest } = stored.value.version;
          if (kept === input.kept) return stored.value.version;
          const version: PreviewVersion = input.kept ? { ...rest, kept: true } : rest;
          const directory = threadDirectory(input.threadId);
          yield* writeAtomically(
            directory,
            `${id}.json`,
            new TextEncoder().encode(encodeStoredVersion({ ...stored.value, version })),
          );
          yield* syncDirectory(directory);
          return version;
        }).pipe(failedWith(DETAIL.keep)),
      );
    },
  );

  const hold: PreviewVersions["Service"]["hold"] = ({ ids }) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        for (const id of ids) held.set(id, (held.get(id) ?? 0) + 1);
      }),
      () =>
        Effect.sync(() => {
          for (const id of ids) {
            const others = (held.get(id) ?? 1) - 1;
            if (others > 0) held.set(id, others);
            else held.delete(id);
          }
        }),
    );

  const sweep: PreviewVersions["Service"]["sweep"] = storeLock.withPermits(1)(
    Effect.gen(function* () {
      const entries = yield* scanStore();
      const deleted = new Set<ThreadId>();
      const withDesigns = new Set(
        entries.flatMap((entry) => (entry.source ? [entry.threadId] : [])),
      );
      const saved = new Map<ThreadId, ReadonlySet<string>>();
      for (const threadId of new Set(entries.flatMap((entry) => entry.threadId ?? []))) {
        // An unknown conversation keeps its files; a restored database may bring it back.
        const thread = yield* threadRead(projectionStore.findThread(threadId));
        if (thread === null) continue;
        if (thread.deletedAt === null) {
          if (withDesigns.has(threadId)) {
            const index = yield* designs
              .snapshotIndex(threadId)
              .pipe(Effect.orElseSucceed(() => null));
            if (index !== null) saved.set(threadId, index.ids);
          }
          continue;
        }
        yield* fileSystem.remove(threadDirectory(threadId), { recursive: true, force: true });
        deleted.add(threadId);
      }
      const remaining: StoreEntry[] = [];
      for (const entry of entries) {
        const { threadId, source } = entry;
        if (threadId !== null && deleted.has(threadId)) continue;
        if (
          threadId !== null &&
          source &&
          saved.get(threadId)?.has(source.snapshotId) === false &&
          entry.directory === threadDirectory(threadId)
        ) {
          yield* removeVersion(entry.directory, entry.id, entry.images);
        } else remaining.push(entry);
      }
      const bytes = yield* pruneStore(remaining, null);
      return { bytes, maxBytes: maxStoreBytes, maxPerThread: maxVersionsPerThread };
    }).pipe(Effect.withSpan("PreviewVersions.sweep"), failedWith(DETAIL.listFailed)),
  );

  return PreviewVersions.of({
    list,
    read,
    save,
    agentTarget,
    saveForAgent,
    saveDesign,
    removeDesign,
    keep,
    hold,
    sweep,
  });
});

export const PreviewVersionsLive = Layer.effect(
  PreviewVersions,
  make({ capture: capturePreviewVersion }),
);
