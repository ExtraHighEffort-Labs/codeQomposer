import {
  type DesignCaptureFrameInput,
  type DesignCaptureSnapshotInput,
  type DesignEditInput,
  DesignElementId,
  DesignError,
  type DesignFrame,
  type DesignSnapshot,
  type DesignState,
  PREVIEW_FEEDBACK_HINT_MAX_ELEMENTS,
  PREVIEW_FEEDBACK_HINT_STYLE_KEYS,
  PREVIEW_VERSION_SIZES,
  type PreviewVersion,
  type PreviewVersionVariantTarget,
  type ThreadId,
} from "@t3tools/contracts";
import { sanitizeRect, sanitizeStyles } from "@t3tools/shared/previewFeedbackHints";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as HtmlRender from "../htmlRender/HtmlRender.ts";
import * as PreviewVersions from "../preview/PreviewVersions.ts";
import { buildDesignDocument, designCsp } from "./designDocument.ts";
import { DesignSandbox, type DesignSnapshotRequest, readDesignPage } from "./DesignSandbox.ts";

/** Draws designs in the capture browser, which sits above the orchestrator. */
export class DesignPictures extends Context.Service<
  DesignPictures,
  {
    readonly edit: (input: DesignEditInput) => Effect.Effect<DesignState, DesignError>;
    /**
     * Saves the design, then draws it. A failed drawing leaves `previewVersionId` null. The pictures
     * of a snapshot it replaces are removed.
     */
    readonly snapshot: (input: DesignSnapshotRequest) => Effect.Effect<DesignSnapshot, DesignError>;
    /**
     * `DesignSandbox.copySnapshot` with the pictures Compare needs. Pictures that can't be copied
     * leave `previewVersionId` null, and Compare offers to draw them.
     */
    readonly copySnapshot: DesignSandbox["Service"]["copySnapshot"];
    /** Draws a saved snapshot that has no pictures; otherwise returns it as is. */
    readonly captureSnapshot: (
      input: DesignCaptureSnapshotInput,
    ) => Effect.Effect<DesignSnapshot, DesignError>;
    readonly captureFrame: (
      input: DesignCaptureFrameInput,
    ) => Effect.Effect<DesignFrame, DesignError>;
  }
>()("t3/design/DesignPictures") {}

/** The first is the version's own picture. Compare lines the rest up by device and region. */
const SNAPSHOT_TARGETS = [
  { device: "desktop", region: "top" },
  { device: "tablet", region: "top" },
  { device: "phone", region: "top" },
  { device: "desktop", region: "footer" },
  { device: "tablet", region: "footer" },
  { device: "phone", region: "footer" },
] as const satisfies ReadonlyArray<PreviewVersionVariantTarget>;

const ELEMENTS_EXPRESSION = `(() => {
  const found = [];
  for (const element of document.querySelectorAll("[data-od-id]")) {
    if (found.length >= ${PREVIEW_FEEDBACK_HINT_MAX_ELEMENTS}) break;
    if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const box = element.getBoundingClientRect();
    const left = Math.max(0, box.left);
    const top = Math.max(0, box.top);
    const width = Math.min(innerWidth, box.right) - left;
    const height = Math.min(innerHeight, box.bottom) - top;
    if (width < 2 || height < 2) continue;
    const computed = getComputedStyle(element);
    found.push({
      tag: element.localName.toLowerCase(),
      designId: element.getAttribute("data-od-id"),
      rect: [left / innerWidth, top / innerHeight, width / innerWidth, height / innerHeight],
      styles: Object.fromEntries(${JSON.stringify(PREVIEW_FEEDBACK_HINT_STYLE_KEYS)}.map((key) => [key, computed.getPropertyValue(key)])),
    });
  }
  return found;
})()`;

const decodeHints = Schema.decodeUnknownOption(
  Schema.Array(
    Schema.Struct({
      tag: Schema.String,
      designId: Schema.String,
      rect: Schema.Unknown,
      styles: Schema.Unknown,
    }),
  ),
);
const isDesignElementId = Schema.is(DesignElementId);

const elementsOf = (hints: unknown): DesignFrame["elements"] => {
  const decoded = decodeHints(hints);
  if (decoded._tag === "None") return [];
  return decoded.value.flatMap(({ tag, designId, rect: rawRect, styles }) => {
    const rect = sanitizeRect(rawRect);
    return rect !== null && isDesignElementId(designId) && /^[a-z][a-z0-9-]{0,31}$/.test(tag)
      ? [{ tag, designId, rect, styles: sanitizeStyles(styles) }]
      : [];
  });
};

type PictureSize = Pick<PreviewVersion, "id" | "width" | "height" | "scrollX" | "scrollY">;

const captureError = (cause: { readonly message: string }) =>
  new DesignError({
    reason: "capture",
    detail: `The design couldn't be drawn. ${cause.message}`.trim(),
  });

/** @public */
export const make = Effect.fn("DesignPictures.make")(function* (
  captureFrames: HtmlRender.HtmlRender["Service"]["captureFrames"],
) {
  const sandbox = yield* DesignSandbox;
  const versions = yield* PreviewVersions.PreviewVersions;
  const random = yield* SecureRandom.SecureRandom;

  const edit = Effect.fn("DesignPictures.edit")(function* (input: DesignEditInput) {
    const state = yield* sandbox.edit(input);
    if (input.action._tag === "delete-snapshot") {
      yield* versions.removeDesign(input.threadId, input.action.snapshotId);
    }
    return state;
  });

  const draw = Effect.fn("DesignPictures.draw")(function* (
    page: { readonly html: string; readonly tokensCss: string },
    options: Pick<Parameters<typeof captureFrames>[0], "appearance" | "views" | "hintsExpression">,
  ) {
    if (page.html === "") {
      return yield* new DesignError({ reason: "invalid", detail: "There is no page to draw yet." });
    }
    const scriptNonce = yield* random.uuidV4();
    return yield* captureFrames({
      ...options,
      html: buildDesignDocument({ ...page, scriptNonce }),
      csp: designCsp(scriptNonce),
    }).pipe(Effect.mapError(captureError));
  });

  const drawSnapshot = Effect.fn("DesignPictures.drawSnapshot")(function* (
    threadId: ThreadId,
    snapshot: DesignSnapshot,
  ) {
    const page = yield* readDesignPage({ threadId, snapshotId: snapshot.id }).pipe(
      Effect.provideService(DesignSandbox, sandbox),
    );
    const [own, ...extras] = yield* draw(page, {
      appearance: snapshot.appearance,
      views: SNAPSHOT_TARGETS.map(({ device, region }) => ({
        ...PREVIEW_VERSION_SIZES[device],
        scroll: region,
      })),
    });
    const version = yield* versions
      .saveDesign({
        threadId,
        runId: snapshot.runId,
        snapshotId: snapshot.id,
        number: snapshot.number,
        frame: own!.frame,
        captures: extras.map(({ frame }, index) => ({
          target: SNAPSHOT_TARGETS[index + 1]!,
          frame,
        })),
      })
      .pipe(Effect.mapError((cause) => captureError({ message: cause.detail })));
    return yield* sandbox.setSnapshotPictures({
      threadId,
      snapshotId: snapshot.id,
      previewVersionId: version.id,
    });
  });

  const drawMissing = Effect.fn("DesignPictures.drawMissing")(function* (
    threadId: ThreadId,
    saved: DesignSnapshot,
  ) {
    if (saved.previewVersionId === null) return yield* drawSnapshot(threadId, saved);
    // Old pictures are removed to make room; the design itself never is.
    const listed = yield* versions
      .list({ threadId, includeDesign: true })
      .pipe(Effect.mapError((cause) => captureError({ message: cause.detail })));
    return listed.versions.some((version) => version.id === saved.previewVersionId)
      ? saved
      : yield* drawSnapshot(threadId, saved);
  });

  const findSnapshot = Effect.fn("DesignPictures.findSnapshot")(function* (
    threadId: ThreadId,
    isWanted: (snapshot: DesignSnapshot) => boolean,
  ) {
    const { snapshots } = yield* sandbox.state(threadId);
    const saved = snapshots.find(isWanted);
    if (saved === undefined) {
      return yield* new DesignError({
        reason: "not-found",
        detail: "That saved design no longer exists.",
      });
    }
    return saved;
  });

  const snapshot = Effect.fn("DesignPictures.snapshot")(function* (input: DesignSnapshotRequest) {
    const { threadId } = input;
    const { replacedId, ...saved } = yield* sandbox.saveSnapshot(input);
    if (replacedId !== undefined) yield* versions.removeDesign(threadId, replacedId);
    return yield* drawMissing(threadId, saved).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("A saved design has no pictures yet.", { cause }).pipe(
          // A slow capture may have raced a rename or deletion in another client, or the run's next
          // save, which keeps only the number.
          Effect.andThen(findSnapshot(threadId, ({ number }) => number === saved.number)),
        ),
      ),
    );
  });

  const copyPictures = Effect.fn("DesignPictures.copyPictures")(function* (
    sourceThreadId: ThreadId,
    threadId: ThreadId,
    copy: DesignSnapshot,
  ) {
    const listed = yield* versions.list({ threadId: sourceThreadId, includeDesign: true });
    const version = listed.versions.find(({ source }) => source?.snapshotId === copy.id);
    if (version === undefined) return copy;
    const frameOf = ({ id, width, height, scrollX, scrollY }: PictureSize) =>
      versions
        .read({ threadId: sourceThreadId, id })
        .pipe(Effect.map(({ src }) => ({ src, width, height, scrollX, scrollY })));
    const saved = yield* versions.saveDesign({
      threadId,
      runId: null,
      snapshotId: copy.id,
      number: copy.number,
      frame: yield* frameOf(version),
      captures: yield* Effect.forEach(version.captures ?? [], (capture) =>
        frameOf(capture).pipe(
          Effect.map((frame) => ({
            target: { device: capture.device, region: capture.region },
            frame,
          })),
        ),
      ),
    });
    return yield* sandbox.setSnapshotPictures({
      threadId,
      snapshotId: copy.id,
      previewVersionId: saved.id,
    });
  });

  const copySnapshot: DesignPictures["Service"]["copySnapshot"] = Effect.fn(
    "DesignPictures.copySnapshot",
  )(function* (input) {
    const copy = yield* sandbox.copySnapshot(input);
    if (copy.previewVersionId !== null) return copy;
    return yield* copyPictures(input.sourceThreadId, input.targetThreadId, copy).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("A copied design has no pictures yet.", { cause }).pipe(Effect.as(copy)),
      ),
    );
  });

  const captureSnapshot = Effect.fn("DesignPictures.captureSnapshot")(function* (
    input: DesignCaptureSnapshotInput,
  ) {
    const { threadId, snapshotId } = input;
    return yield* drawMissing(
      threadId,
      yield* findSnapshot(threadId, ({ id }) => id === snapshotId),
    );
  });

  const captureFrame = Effect.fn("DesignPictures.captureFrame")(function* (
    input: DesignCaptureFrameInput,
  ) {
    const { threadId, snapshotId, appearance, width, height, scrollX, scrollY } = input;
    const page = yield* readDesignPage({
      threadId,
      ...(snapshotId === undefined ? {} : { snapshotId }),
    }).pipe(Effect.provideService(DesignSandbox, sandbox));
    if (snapshotId === undefined && page.revision !== input.revision) {
      return yield* new DesignError({
        reason: "conflict",
        detail: "The design changed since you last saw it.",
      });
    }
    const [drawn] = yield* draw(page, {
      appearance,
      views: [{ width, height, scroll: { x: scrollX, y: scrollY } }],
      hintsExpression: ELEMENTS_EXPRESSION,
    });
    return { frame: drawn!.frame, elements: elementsOf(drawn!.hints) };
  });

  return DesignPictures.of({ edit, snapshot, copySnapshot, captureSnapshot, captureFrame });
});

export const layer = Layer.effect(
  DesignPictures,
  HtmlRender.HtmlRender.pipe(Effect.flatMap(({ captureFrames }) => make(captureFrames))),
).pipe(Layer.provide(HtmlRender.layer));
