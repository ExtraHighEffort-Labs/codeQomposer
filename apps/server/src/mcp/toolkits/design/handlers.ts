import {
  type DesignError,
  type DesignState,
  OrchestratorMcpFailure,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { DesignPictures } from "../../../design/DesignPictures.ts";
import { NEW_PAGE_STEPS } from "../../../design/DesignPromptComposer.ts";
import { DesignSandbox, type DesignSnapshotRequest } from "../../../design/DesignSandbox.ts";
import { isStarterPage, loadDesignScaffold } from "../../../design/designStarters.ts";
import { ThreadManagementService } from "../../../orchestration-v2/ThreadManagementService.ts";
import { PreviewVersions } from "../../../preview/PreviewVersions.ts";
import { designOwners } from "../../../roles/DesignHandoffRouting.ts";
import { RoleStore } from "../../../roles/RoleStore.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import { readDesignTurn } from "../../designTurn.ts";
import { redactMcpSecrets } from "../../GuideProviders.ts";
import {
  isDesignTicketChild,
  McpInvocationContext,
  requireThreadScope,
} from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { roleAccess } from "../../roleAccess.ts";
import { jsonBytes, MCP_RESULT_MAX_BYTES, textPage } from "../../resultPages.ts";
import {
  assertLiveCaller,
  dispatchFailure,
  newCommandId,
  readCaller,
  unavailable,
} from "../../threadAccess.ts";
import * as Revisions from "../preview/revisions.ts";
import { DesignSnapshotToolkit, DesignStandardToolkit, type DesignToolkit } from "./tools.ts";

const problem = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const designError = (error: DesignError) =>
  error.reason === "storage" || error.reason === "capture"
    ? new OrchestratorMcpFailure({ code: "orchestration_error", message: error.detail })
    : problem(
        error.reason === "conflict"
          ? `${error.detail} Read the file again with design_read before retrying.`
          : error.detail,
      );

const notDesigning = () => problem("This conversation isn't in Design. Call design_open first.");

const caller = Effect.fn("DesignToolkit.caller")(function* () {
  const scope = yield* requireThreadScope(yield* McpInvocationContext, "This tool");
  if (!scope.capabilities.has("design") || (scope.thread.subagent && !isDesignTicketChild(scope))) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "This conversation's provider doesn't support Design.",
    });
  }
  const { threadId } = scope.thread;
  const turn = yield* readDesignTurn(yield* ThreadManagementService, threadId);
  return { scope, threadId, turn };
});

type Caller = Effect.Success<ReturnType<typeof caller>>;

/**
 * Refuses to change a design from another role's chat, or a task it delegated, while the project has
 * a role that designs. A Design turn is no exception, even one the user chose.
 */
const makeOwnership = Effect.gen(function* () {
  const store = yield* Effect.serviceOption(RoleStore);
  const settings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  return Effect.fn("DesignToolkit.ownership")(function* ({ scope, threadId }: Caller) {
    if (Option.isNone(store)) return;
    if (Option.isSome(settings)) {
      const { features } = yield* settings.value.getSettings.pipe(Effect.mapError(unavailable));
      if (!features.roles) return;
    }
    const threads = yield* ThreadManagementService;
    const thread = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
    if (!thread) return yield* unavailable();
    const { projectId } = thread;
    const role = yield* store.value
      .forThread({ projectId, threadId }, { inheritLimits: true })
      .pipe(Effect.mapError(unavailable));
    if (!role) return;
    const { roles } = yield* store.value.team({ projectId }).pipe(Effect.mapError(unavailable));
    const owners = designOwners(role, roles);
    if (owners.length === 0) return;
    const names = owners.map(({ id, name }) => `${name} (${id})`).join(" or ");
    const targets = owners.map(({ id }) => `"${id}"`).join(" or ");
    const access = yield* roleAccess(store.value, thread, scope.thread);
    const next =
      access?.access === "propose"
        ? `Call role_propose_handoff with targetRoleId ${targets}, and put the D# and the user's request in the summary. If a card with the same request already waits, say so instead. If the user changed or added to it, call it again with everything they still want: that updates the waiting card.`
        : scope.thread.subagent
          ? "Stop this task and report to the agent that gave it to you that it needs a handoff to that role."
          : "Tell the user to ask that role.";
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: `Designs in this project belong to ${names}. ${next} Don't make the design another way.`,
    });
  });
});
type Ownership = Effect.Success<typeof makeOwnership>;

const designing = Effect.fn("DesignToolkit.designing")(function* (ownership?: Ownership) {
  const current = yield* caller();
  const { scope, threadId, turn } = current;
  if (ownership) yield* ownership(current);
  if (turn.pill !== "design" && turn.run?.design?.mode !== "design") {
    return yield* notDesigning();
  }
  return { scope, threadId };
});

const written = ({ revision, findings }: DesignState) => ({ revision, findings });

const saveSnapshot = Effect.fn("DesignToolkit.saveSnapshot")(function* (
  threadId: ThreadId,
  runId: RunId | null,
  options: Pick<DesignSnapshotRequest, "name" | "newVersion">,
) {
  const sandbox = yield* DesignSandbox;
  const pictures = yield* DesignPictures;
  const state = yield* sandbox.state(threadId).pipe(Effect.mapError(designError));
  if (!state.files.some(({ file }) => file === "index.html")) {
    return yield* problem("Nothing is drawn yet. Write index.html first.");
  }
  const { content } = yield* sandbox
    .read({ threadId, file: "index.html" })
    .pipe(Effect.mapError(designError));
  if (yield* isStarterPage(content)) {
    return yield* problem(
      "This is still the starter's sample page, so there is no design to save. The user can keep it with Save version in the Design tab.",
    );
  }
  return yield* pictures
    .snapshot({
      ...options,
      threadId,
      expectedRevision: state.revision,
      appearance: "light",
      createdBy: "agent",
      runId,
    })
    .pipe(Effect.mapError(designError));
});

const styleFiles = Effect.fn("DesignToolkit.styleFiles")(function* (threadId: ThreadId) {
  const sandbox = yield* DesignSandbox;
  const read = (file: "tokens.css" | "DESIGN.md") =>
    sandbox.read({ threadId, file }).pipe(
      Effect.map(({ content }) => content),
      Effect.mapError(designError),
    );
  const files = { "tokens.css": yield* read("tokens.css"), "DESIGN.md": yield* read("DESIGN.md") };
  // A project's own files can be long. design_read has them in pages.
  return jsonBytes(files) > MCP_RESULT_MAX_BYTES / 2 ? {} : { styleFiles: files };
});

/** Undefined when the picture is missing: the design is saved either way. */
const picture = Effect.fn("DesignToolkit.picture")(
  function* (threadId: ThreadId, id: string) {
    const store = yield* PreviewVersions;
    const { versions } = yield* store.list({ threadId, includeDesign: true });
    const version = versions.find((candidate) => candidate.id === id);
    if (version === undefined) return undefined;
    const { src } = yield* store.read({ threadId, id });
    return {
      mimeType: src.startsWith("data:image/png;")
        ? ("image/png" as const)
        : ("image/jpeg" as const),
      data: src.slice(src.indexOf(",") + 1),
      width: version.width,
      height: version.height,
    };
  },
  Effect.orElseSucceed(() => undefined),
);

const DESIGN_SELECTOR = /^\[data-od-id="([A-Za-z0-9_-]{1,64})"\]$/u;

const handlers = (ownership: Ownership): McpToolAccess.Handlers<typeof DesignToolkit.tools> => ({
  design_open: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const current = yield* caller();
      const { threadId, turn } = current;
      yield* ownership(current);
      const readOnlyTurn = turn.run?.design?.mode === "design";
      // First, so a refused starter leaves the conversation in Code.
      const sandbox = yield* DesignSandbox;
      const state = yield* sandbox
        .requestOpen({ threadId, ...input })
        .pipe(Effect.mapError(designError));
      // A user who chose Code while a Design turn runs keeps that choice.
      if (!readOnlyTurn && turn.pill !== "design") {
        const threads = yield* ThreadManagementService;
        yield* threads
          .dispatch({
            type: "thread.design.set",
            commandId: yield* newCommandId(),
            threadId,
            design: { mode: "design" },
          })
          .pipe(Effect.mapError(dispatchFailure));
      }
      return {
        revision: state.revision,
        files: state.files,
        snapshots: state.snapshots.map(({ id, number, name }) => ({
          snapshotId: id,
          number,
          ...(name === undefined ? {} : { name }),
        })),
        ...(input.style === undefined ? {} : yield* styleFiles(threadId)),
        next: readOnlyTurn
          ? "The design is open beside the chat. Change it with the design tools."
          : `${state.files.some(({ file }) => file === "index.html") ? "" : `${NEW_PAGE_STEPS} `}The conversation switches to Design from the next message. This turn can still write to the project, but don't: stop project edits now and change only the design, with the design tools.`,
      };
    }),
  ),
  design_inspect: McpToolAccess.readsAsCaller(({ operation }) =>
    Effect.gen(function* () {
      const context = yield* readCaller();
      const { caller: thread, threads, scope } = context;
      yield* assertLiveCaller(context);
      if (
        !thread ||
        !scope.thread ||
        scope.client ||
        !scope.capabilities.has("design") ||
        ((scope.thread.subagent || thread.lineage.relationshipToParent === "subagent") &&
          !isDesignTicketChild(scope)) ||
        thread.activeRunId === null
      ) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Only the active Design caller can inspect this workspace.",
        });
      }
      const { runs } = yield* threads
        .getThreadRecords(thread.id, ["runs"], { runIds: [thread.activeRunId] })
        .pipe(Effect.mapError(unavailable));
      const run = runs.find(({ id }) => id === thread.activeRunId);
      if (
        run?.design?.mode !== "design" ||
        run.threadId !== scope.thread.threadId ||
        run.providerInstanceId !== scope.thread.providerInstanceId ||
        (run.status !== "running" && run.status !== "waiting")
      ) {
        return yield* problem("Workspace inspection requires an active Design turn.");
      }
      const sandbox = yield* DesignSandbox;
      const result = yield* sandbox
        .inspect(thread.id, operation)
        .pipe(Effect.mapError(designError));
      return { ...result, lines: result.lines.map(redactMcpSecrets) };
    }),
  ),
  design_read: McpToolAccess.readsAsCaller(({ file, snapshotId, offset = 0 }) =>
    Effect.gen(function* () {
      const { threadId, turn } = yield* caller();
      // A turn that builds a design reads the one it was given.
      if (turn.pill !== "design" && turn.run?.design === undefined) {
        return yield* notDesigning();
      }
      const sandbox = yield* DesignSandbox;
      const scaffold = file === "scaffold.html";
      const { content, revision } = scaffold
        ? {
            content: yield* loadDesignScaffold,
            revision: (yield* sandbox.state(threadId).pipe(Effect.mapError(designError))).revision,
          }
        : yield* sandbox
            .read({ threadId, file, ...(snapshotId === undefined ? {} : { snapshotId }) })
            .pipe(Effect.mapError(designError));
      // Findings describe the draft, so a saved design has none to show.
      const findings =
        snapshotId === undefined && !scaffold
          ? (yield* sandbox.state(threadId).pipe(Effect.mapError(designError))).findings
          : [];
      const envelope = { file, revision, findings };
      const page = textPage(
        content,
        offset,
        // Many findings must not leave a page too small to be useful.
        Math.max(MCP_RESULT_MAX_BYTES - jsonBytes(envelope) - 100, MCP_RESULT_MAX_BYTES / 2),
      );
      return {
        ...envelope,
        pageContent: page.text,
        ...(page.nextOffset === undefined ? {} : { nextOffset: page.nextOffset }),
      };
    }),
  ),
  design_write_artifact: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { threadId } = yield* designing(ownership);
      const sandbox = yield* DesignSandbox;
      return written(
        yield* sandbox.write({ threadId, ...input }).pipe(Effect.mapError(designError)),
      );
    }),
  ),
  design_update: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { threadId } = yield* designing(ownership);
      const sandbox = yield* DesignSandbox;
      return written(
        yield* sandbox.replace({ threadId, ...input }).pipe(Effect.mapError(designError)),
      );
    }),
  ),
  design_read_pins: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { scope } = yield* designing();
      const notes = yield* Revisions.designNotes(scope, input);
      return {
        notes: notes.map(({ record, note, design }) => ({
          design: design.number,
          comment: note.comment,
          screenshotAttachmentId: note.screenshotAttachmentId,
          pins: (note.pins ?? []).map(({ id, number, rect }) => {
            const index = record.elementIds?.indexOf(id) ?? -1;
            const selector = record.elements?.[index]?.selector ?? "";
            return {
              number,
              designId: DESIGN_SELECTOR.exec(redactMcpSecrets(selector))?.[1] ?? null,
              rect,
            };
          }),
        })),
      };
    }),
  ),
  design_snapshot: McpToolAccess.actsAsCaller((input, activeRunId) =>
    Effect.gen(function* () {
      const { threadId } = yield* designing(ownership);
      const saved = yield* saveSnapshot(threadId, activeRunId, input);
      const screenshot =
        saved.previewVersionId === null
          ? undefined
          : yield* picture(threadId, saved.previewVersionId);
      return {
        snapshotId: saved.id,
        number: saved.number,
        ...(saved.name === undefined ? {} : { name: saved.name }),
        message: `${input.name === undefined || input.name === saved.name ? "Saved as" : "This page was already saved as"} D${saved.number}.${screenshot === undefined ? " It has no picture yet." : ""}`,
        ...(screenshot === undefined ? {} : { screenshot }),
      };
    }),
  ),
});

const make = Effect.map(makeOwnership, handlers);

export const layerStandard = McpToolAccess.toLayer(
  DesignStandardToolkit,
  Effect.map(make, ({ design_snapshot: _snapshot, ...standard }) => standard),
);
export const layerSnapshot = McpToolAccess.toLayer(
  DesignSnapshotToolkit,
  Effect.map(make, ({ design_snapshot }) => ({ design_snapshot })),
);
