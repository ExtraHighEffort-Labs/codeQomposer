import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  DesignEditAction,
  DesignSnapshot,
  DesignStarterId,
  DesignState,
  ProjectId,
  ProjectRole,
} from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react";
import {
  ChevronDownIcon,
  EraserIcon,
  FileTextIcon,
  HammerIcon,
  MonitorIcon,
  Redo2Icon,
  SaveIcon,
  SlidersHorizontalIcon,
  SmartphoneIcon,
  TabletIcon,
  TextCursorInputIcon,
  Undo2Icon,
} from "lucide-react";
import { type ComponentProps, use, useId, useRef, useState } from "react";

import { composerDraftHasUserContent, useComposerDraftStore } from "~/composerDraftStore";
import { announce } from "~/lib/announce";
import { designEnvironment } from "~/state/design";
import { useQuietThreadShellSelector } from "~/state/entities";
import { useAtomCommand } from "~/state/use-atom-command";
import { DesignPinButton, DesignPinCover, useDesignPins } from "../preview/DesignPins";
import { ApproveButton } from "../GitApprove";
import { StudioTool } from "../preview/StudioTool";
import { Button } from "../ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";
import type { DesignDevice } from "./Design.logic";
import { DesignDrafting } from "./DesignDrafting";
import { DesignFindings } from "./DesignFindings";
import { DesignFrame, type DesignFrameHandle } from "./DesignFrame";
import { DesignPreviewAction } from "./DesignPreviewAction";
import { DesignPromptBar } from "./DesignPromptBar";
import { DesignStarters } from "./DesignStarters";
import { type DesignSwarm, DesignSwarmChoice } from "./DesignSwarmChoice";
import { type DesignChat, type DesignStudio, DesignStudioContext } from "./designStudio";
import { DesignSystemFiles } from "./DesignSystemFiles";
import { DesignTextEditor } from "./DesignTextEditor";
import { DesignTweaks } from "./DesignTweaks";
import { DesignVersionActions, DesignVersions } from "./DesignVersions";
import { useDesignCanvas } from "./useDesignCanvas";
import { type DesignHandoff, useDesignHandoff } from "./useDesignHandoff";
import { useDesignEdits } from "./useDesignEdits";
import { useDesignDraft } from "./useDesignDraft";
import { useDesignText } from "./useDesignText";
import { useProjectStyle } from "./useProjectStyle";

const selectProjectId = (shell: EnvironmentThreadShell | null) => shell?.projectId ?? null;

/** The conversation's prototype, which lives outside its project. */
export function DesignPanel({ visible }: { readonly visible: boolean }) {
  const gt = useGT();
  const studio = use(DesignStudioContext);
  const projectId = useQuietThreadShellSelector(studio?.threadRef ?? null, selectProjectId);
  if (studio === null)
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>{gt`Design isn't available here`}</EmptyTitle>
          <EmptyDescription>
            {gt`This conversation or its codeQomposer server doesn't support Design.`}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  // Nothing chosen or still saving in one chat may carry over to the next.
  const key = scopedThreadKey(studio.threadRef);
  return projectId === null ? (
    <DesignWorkspace key={key} studio={studio} visible={visible} team={null} />
  ) : (
    <DesignTeamWorkspace key={key} studio={studio} visible={visible} projectId={projectId} />
  );
}

function DesignTeamWorkspace({
  projectId,
  ...props
}: Omit<ComponentProps<typeof DesignWorkspace>, "team"> & { readonly projectId: ProjectId }) {
  return <DesignWorkspace {...props} team={useDesignHandoff(props.studio.threadRef, projectId)} />;
}

function DesignWorkspace({
  studio,
  team,
  visible,
}: {
  readonly studio: DesignStudio & DesignChat;
  /** The roles that can build this chat's design; null or none builds it in this chat. */
  readonly team: DesignHandoff | null;
  readonly visible: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const filesId = useId();
  const [filesOpen, setFilesOpen] = useState(false);
  const [working, setWorking] = useState<"save" | "draw" | "implement" | null>(null);
  const [tool, setTool] = useState<"edit" | "tweaks" | null>("edit");
  const implementing = useRef(false);
  const frame = useRef<DesignFrameHandle>(null);
  const { threadRef, state, viewing, view, viewOnly, started, mode, blocked, locked, running } =
    studio;
  const { environmentId, threadId } = threadRef;
  const [device, setDevice] = useState<DesignDevice>(viewOnly === "device" ? "phone" : "desktop");
  const edits = useDesignEdits(studio);
  const busy = working ?? (edits.pending ? "edit" : null);
  const runSnapshot = useAtomCommand(designEnvironment.snapshot, { reportFailure: false });
  const runDraw = useAtomCommand(designEnvironment.captureSnapshot, { reportFailure: false });
  const canSave = useAtomValue(designEnvironment.snapshot.permissionAtom(environmentId));
  const canEdit = useAtomValue(designEnvironment.edit.permissionAtom(environmentId));
  const canDraw = useAtomValue(designEnvironment.captureSnapshot.permissionAtom(environmentId));
  const drafted = useComposerDraftStore((store) =>
    composerDraftHasUserContent(store.getComposerDraft(threadRef)),
  );
  const editable = viewOnly === null;
  const hasPage = state?.files.some(({ file }) => file === "index.html") ?? false;
  const hasStyle = state?.files.some(({ file }) => file !== "index.html") ?? false;
  const hasTokens = state?.files.some(({ file }) => file === "tokens.css") ?? false;
  const projectStyle = useProjectStyle(
    studio,
    visible && viewing === null && hasStyle && (filesOpen || !hasPage),
  );
  const editingPage = editable && viewing === null && hasPage;
  const text = useDesignText({ studio, enabled: editingPage && tool === "edit", edits });
  const canvas = useDesignCanvas({ edits, text, frame, running: studio.designing });
  const switchBlock = locked ?? (mode === "design" ? null : blocked);
  const canAsk = mode === "design" && switchBlock === null;
  const pins = useDesignPins({
    threadRef,
    snapshot: viewing,
    revision: hasPage ? (state?.revision ?? 0) : 0,
    appearance: viewing?.appearance ?? "light",
    visible: visible && (viewing !== null || hasPage),
  });

  const fail = (title: string, result: Parameters<typeof squashAtomCommandFailure>[0]) => {
    const detail = thrownErrorMessage(squashAtomCommandFailure(result), m);
    toastManager.add({ type: "error", title, ...(detail ? { description: detail } : {}) });
  };
  const edit = async (
    action: DesignEditAction,
    done: (state: DesignState) => void,
    expectedRevision?: number,
  ) => {
    // An edit still on its way goes first. Leaving a field to press a button here starts one.
    if (!editable || working !== null) return;
    const result = await edits.apply(action, expectedRevision);
    if (result._tag === "Success") done(result.value);
    else if (!isAtomCommandInterrupted(result)) fail(gt`The design was not changed`, result);
  };
  const undo = () => {
    void edit({ _tag: "undo" }, () => announce(gt`Undone`));
  };
  const redo = () => {
    void edit({ _tag: "redo" }, () => announce(gt`Redone`));
  };
  const start = (starter: DesignStarterId, message: string, replaceStyle = false) =>
    edit({ _tag: "start", starter, replaceStyle }, () => announce(message));
  const discard = () => {
    void edit({ _tag: "discard" }, ({ revision }) => {
      toastManager.add(
        stackedThreadToast({
          type: "success",
          title: gt`Draft cleared`,
          description: gt`Saved versions are still here.`,
          actionProps: {
            children: gt({ context: "button that restores the cleared draft" })`Undo`,
            onClick: () => void edit({ _tag: "undo" }, () => announce(gt`Undone`), revision),
          },
        }),
      );
    });
  };
  /** Text still being typed, and values still being saved, belong to the draft the user sees. */
  const saveTyped = async () => {
    // A value that could not be saved has said so.
    if (!(await edits.settled())) return false;
    if (await text.save()) return true;
    setTool("edit");
    toastManager.add({
      type: "info",
      title: gt`Save or cancel the text you are changing first.`,
    });
    return false;
  };
  const saveDraft = () =>
    runSnapshot({
      environmentId,
      input: { threadId, expectedRevision: edits.revision(), appearance: "light" },
    });
  const saveBlock = canSave ? null : gt`This connection can't save versions of the design.`;
  const save = async () => {
    if (!state || !editable || working !== null) return;
    if (saveBlock !== null) {
      toastManager.add({ type: "info", title: saveBlock });
      return;
    }
    setWorking("save");
    if (!(await saveTyped())) {
      setWorking(null);
      return;
    }
    const result = await saveDraft();
    setWorking(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) fail(gt`The version was not saved`, result);
      return;
    }
    const { id, number, previewVersionId } = result.value;
    const savedToastId = toastManager.add(
      previewVersionId === null
        ? stackedThreadToast({
            type: "warning",
            title: gt`Saved as D${{ number }}, without a picture`,
            actionProps: {
              children: gt`View D${{ number }}`,
              onClick: () => {
                toastManager.close(savedToastId);
                view(id);
              },
            },
          })
        : { type: "success", title: gt`Saved as D${{ number }}` },
    );
  };
  const draw = async () => {
    if (viewing === null || working !== null) return;
    setWorking("draw");
    const result = await runDraw({ environmentId, input: { threadId, snapshotId: viewing.id } });
    setWorking(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result))
      fail(gt`The picture could not be drawn`, result);
  };
  const builder = team?.builders[0] ?? null;
  const implementBlock =
    studio.turnPending && !studio.waiting
      ? gt`The agent is still working. You can implement the design when it finishes.`
      : (studio.buildBlock ??
        (viewing === null && !canSave
          ? gt`This connection can't save a version of the design to build from.`
          : builder === null
            ? (studio.buildHereBlock ?? null)
            : null));
  /** Builds `chosen`, or saves the draft and builds that: in `role`'s chat, or in this one. */
  const implement = async (
    chosen: DesignSnapshot | null,
    role: ProjectRole | null = builder,
    designSwarm?: DesignSwarm,
  ) => {
    // A second press can come before the first one renders.
    if (!editable || working !== null || implementing.current) return;
    if (implementBlock !== null) {
      toastManager.add({ type: "info", title: implementBlock });
      return;
    }
    implementing.current = true;
    setWorking("implement");
    if (role === null || team === null) await studio.implement(chosen ?? saveForBuild);
    else {
      const snapshot = chosen ?? (await saveForBuild());
      if (snapshot !== null) await team.send(snapshot, role, designSwarm);
    }
    implementing.current = false;
    setWorking(null);
  };
  /** An unchanged draft answers with the version it already has, so trying again makes no copy. */
  const saveForBuild = async (): Promise<DesignSnapshot | null> => {
    if (!(await saveTyped())) return null;
    const result = await saveDraft();
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result))
        fail(gt`The draft was not saved, so nothing was sent`, result);
      return null;
    }
    return result.value;
  };
  const previewToken = (name: string, value: string | null) =>
    frame.current?.previewTokens({ [name]: value });
  const saveToken = async (name: string, value: string) => {
    const result = await edits.apply({ _tag: "set-tokens", tokens: [{ name, value }] });
    if (result._tag === "Success") return result.value.revision;
    if (!isAtomCommandInterrupted(result)) fail(gt`That change was not saved`, result);
    return null;
  };
  const building = state?.snapshots.find(({ id }) => id === studio.build?.snapshotId) ?? null;
  const buildStatus = (id: string) => {
    const latestBuild = studio.build?.snapshotId === id ? studio.build : null;
    if (latestBuild?.running) return gt`Building`;
    if (latestBuild?.finished || studio.builtSnapshotId === id) return gt`Built`;
    return (latestBuild && studio.turnPending) || state?.referenceSnapshotId === id
      ? gt`Build reference`
      : null;
  };
  const tools = [
    {
      id: "edit",
      label: gt({ context: "button: change text on the design by clicking it" })`Edit`,
      hint: gt`Change text and links on the page`,
      icon: TextCursorInputIcon,
    },
    {
      id: "tweaks",
      label: gt`Tweaks`,
      hint: gt`Adjust colors, fonts and sizes`,
      icon: SlidersHorizontalIcon,
    },
  ] as const;
  /** Text already in the composer is the user's own, so the request joins it and waits there. */
  const askAgent = (text: string) => {
    if (!canAsk || !studio.ask(text, !drafted)) return;
    if (drafted) toastManager.add({ type: "info", title: gt`Added to your message in the chat` });
  };

  const latest = state?.snapshots.length ? state.snapshots : null;
  const showPage = viewing !== null || hasPage;
  const draft = useDesignDraft(showPage ? null : threadRef);
  // An agent that opened Design in a Code turn can draw in that same turn.
  const drafting =
    running === "design" || (running === "code" && mode === "design" && draft?.opened === true);
  const devices = [
    { id: "desktop", label: gt`Desktop`, icon: MonitorIcon },
    { id: "tablet", label: gt`Tablet`, icon: TabletIcon },
    { id: "phone", label: gt`Phone`, icon: SmartphoneIcon },
  ] as const;
  return (
    <div className="cq-design" data-design-view="">
      <div className="cq-studio" inert={pins.open}>
        <div className="cq-studio-head">
          <div className="cq-studio-title">
            <h2>{gt({ context: "right panel tab: visual prototype" })`Design`}</h2>
            {studio.designing ? (
              <span className="cq-design-status" role="status">
                <Spinner aria-hidden="true" />
                <span>
                  {gt`Designing…`}
                  {hasPage ? (
                    <span className="sr-only">{gt`The page is on the canvas.`}</span>
                  ) : null}
                </span>
              </span>
            ) : building && studio.build?.running ? (
              <span className="cq-design-status" role="status">
                <Spinner aria-hidden="true" />
                <span>{gt`Implementing Design D${{ number: building.number }}…`}</span>
              </span>
            ) : mode === "design" ? (
              <span className="cq-design-status">
                <span>{gt`Project is read-only`}</span>
              </span>
            ) : null}
          </div>
          <div className="cq-design-tools">
            {state && (hasStyle || viewing) ? (
              <StudioTool
                label={gt`Design system: DESIGN.md and tokens.css`}
                aria-expanded={filesOpen}
                aria-controls={filesOpen ? filesId : undefined}
                onClick={() => setFilesOpen(!filesOpen)}
              >
                <FileTextIcon aria-hidden="true" />
                <span>{gt({ context: "button that shows the design system files" })`Style`}</span>
              </StudioTool>
            ) : null}
            {state && hasPage && viewing === null ? (
              <DesignFindings
                findings={state.findings}
                onFix={
                  editable && canAsk
                    ? () => askAgent(gt`Fix the problems the design checks found.`)
                    : null
                }
              />
            ) : null}
            {showPage ? (
              <div className="cq-studio-devices" role="group" aria-label={gt`Design size`}>
                {devices.map(({ id, label, icon: Icon }) => (
                  <StudioTool
                    key={id}
                    label={label}
                    aria-pressed={device === id}
                    onClick={() => setDevice(id)}
                  >
                    <Icon aria-hidden="true" />
                  </StudioTool>
                ))}
              </div>
            ) : null}
          </div>
        </div>
        {viewOnly !== null ? (
          <div className="cq-design-notice">
            <p>
              {viewOnly === "access"
                ? gt`You can look at this design. This connection cannot change it.`
                : gt`You can look at this design here. Open this chat on a computer to change it.`}
            </p>
          </div>
        ) : mode === "code" || switchBlock !== null ? (
          <div className="cq-design-notice">
            <p>
              {switchBlock ??
                (building && studio.build?.finished
                  ? gt`Design D${{ number: building.number }} is built in your project. This chat is in Code.`
                  : building && studio.build?.stopped
                    ? gt`Implementing Design D${{ number: building.number }} stopped before it was finished.`
                    : gt`This chat is in Code, so messages can change the project.`)}
            </p>
            {switchBlock === null ? (
              <Button size="xs" variant="outline" onClick={studio.backToDesign}>
                {building ? gt`Back to Design` : gt`Switch to Design`}
              </Button>
            ) : null}
            {building &&
            studio.build?.stopped &&
            switchBlock === null &&
            studio.buildHereBlock === undefined ? (
              <Button
                size="xs"
                disabled={working !== null}
                onClick={() => void implement(building, null)}
              >
                {gt`Implement D${{ number: building.number }} again`}
              </Button>
            ) : null}
            {building && studio.build?.finished ? (
              <>
                <DesignPreviewAction snapshot={building} />
                <ApproveButton showReason onReview={studio.review} />
              </>
            ) : null}
          </div>
        ) : null}
        {team?.error ? (
          <div className="cq-design-notice">
            <p role="alert">{team.error}</p>
          </div>
        ) : null}
        {latest && state ? (
          <DesignVersions
            threadRef={threadRef}
            snapshots={latest}
            viewing={viewing}
            buildStatus={buildStatus}
            onView={view}
          />
        ) : null}
        {viewing && state ? (
          <DesignVersionActions
            key={viewing.id}
            snapshot={viewing}
            draftChanged={studio.draftChanged}
            disabled={busy !== null}
            drawing={busy === "draw"}
            onImplement={editable && implementBlock === null ? () => void implement(viewing) : null}
            onBack={() => view(null)}
            onRename={
              editable && canEdit
                ? (name, done) =>
                    void edit(
                      { _tag: "rename-snapshot", snapshotId: viewing.id, name },
                      () => {
                        done();
                        announce(gt`Renamed D${{ number: viewing.number }}`);
                      },
                      state.revision,
                    )
                : null
            }
            onDelete={
              editable && canEdit && buildStatus(viewing.id) === null
                ? () =>
                    void edit(
                      { _tag: "delete-snapshot", snapshotId: viewing.id },
                      () => announce(gt`Deleted D${{ number: viewing.number }}`),
                      state.revision,
                    )
                : null
            }
            onRestore={
              editable
                ? () =>
                    void edit({ _tag: "restore", snapshotId: viewing.id }, () => {
                      view(null);
                      announce(gt`D${{ number: viewing.number }} is the draft again`);
                    })
                : null
            }
            onDraw={
              viewing.previewVersionId === null && canDraw && editable ? () => void draw() : null
            }
          />
        ) : null}
        {filesOpen && state && (hasStyle || viewing) ? (
          <DesignSystemFiles
            id={filesId}
            studio={studio}
            projectStyle={projectStyle !== null}
            canSave={editable}
          />
        ) : null}
        {started && state === null ? (
          studio.error === null ? (
            <div role="status" className="cq-design-loading">
              <Spinner aria-hidden="true" />
              <span className="sr-only">{gt`Loading the design`}</span>
            </div>
          ) : (
            <Empty size="compact">
              <EmptyHeader>
                <EmptyTitle>{gt`This design could not be loaded`}</EmptyTitle>
                <EmptyDescription>{studio.error}</EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button size="sm" variant="outline" onClick={studio.refresh}>
                  {gt`Try again`}
                </Button>
              </EmptyContent>
            </Empty>
          )
        ) : showPage ? (
          <DesignFrame
            ref={frame}
            studio={studio}
            device={device}
            inert={pins.open}
            selecting={editingPage && tool === "edit"}
            movable={editingPage && tool === "edit" && canvas.movable}
            onSelect={canvas.onSelect}
            onMove={canvas.onMove}
            onMoveEnd={canvas.onMoveEnd}
          />
        ) : drafting ? (
          <DesignDrafting
            now={draft?.now ?? null}
            readProject={draft?.readProject ?? false}
            hasStyle={hasTokens || projectStyle !== null}
            projectStyle={projectStyle !== null}
            tokens={state?.tokens ?? []}
          />
        ) : editable ? (
          <DesignStarters
            started={started}
            hasStyle={hasStyle}
            hasTokens={hasTokens}
            projectStyle={projectStyle}
            ended={draft?.ended ?? null}
            disabled={busy !== null || (state === null && !canAsk)}
            canScan={canAsk}
            onRetry={() => askAgent(gt`Draw the page I asked for.`)}
            onScan={() =>
              askAgent(
                gt`If this project already has a DESIGN.md or tokens.css at its top level, copy it into this design exactly as it is. For whatever is missing, look at the project's existing look: its CSS, theme files, fonts and main components. Write that style down as this design's DESIGN.md and matching tokens.css. Then draw one page that shows it in use.`,
              )
            }
            onSample={() => {
              if (!hasTokens) {
                askAgent(
                  gt`Write a tokens.css that follows this design's DESIGN.md, and leave DESIGN.md as it is. Then draw one page that shows the style in use.`,
                );
                return;
              }
              void start("default", gt`The sample page is ready`);
            }}
            onFresh={discard}
            onStart={(starter, name) => {
              if (state === null) {
                if (!canAsk) return;
                studio.ask(
                  starter === "default"
                    ? gt`Start a design from the ${{ name }} starter. `
                    : gt`Start a design from the ${{ name }} starter, in its own look. `,
                  false,
                );
                return;
              }
              void start(starter, gt`${{ name }} is ready`, true);
            }}
          />
        ) : (
          <Empty size="compact">
            <EmptyHeader>
              <EmptyTitle>{gt`Nothing designed yet`}</EmptyTitle>
            </EmptyHeader>
          </Empty>
        )}
        {editingPage && tool === "edit" ? (
          <DesignTextEditor
            editing={text}
            canvas={canvas}
            onPin={
              !pins.available || pins.disabled || !canAsk
                ? null
                : () => pins.launch(frame.current?.readView() ?? null)
            }
          />
        ) : editingPage && tool === "tweaks" && state ? (
          <DesignTweaks
            tokens={state.tokens}
            revision={state.revision}
            onPreview={previewToken}
            onCommit={saveToken}
            onSettled={(name, value) => frame.current?.settleToken(name, value)}
          />
        ) : null}
        {editable && state && (viewing !== null || hasPage || state.canUndo || state.canRedo) ? (
          <div className="cq-studio-below">
            <div className="cq-studio-dock" role="group" aria-label={gt`Design tools`}>
              {editingPage
                ? tools.map(({ id, label, hint, icon: Icon }) => (
                    <StudioTool
                      key={id}
                      label={label}
                      hint={hint}
                      className="aria-pressed:bg-accent aria-pressed:text-accent-foreground"
                      aria-pressed={tool === id}
                      onClick={() => setTool(tool === id ? null : id)}
                    >
                      <Icon aria-hidden="true" />
                      <span>{label}</span>
                    </StudioTool>
                  ))
                : null}
              <DesignPinButton
                pins={
                  // Pins go out as a Design message. The notice above says why one can't start.
                  !canAsk && pins.unsent === null ? { ...pins, disabled: true } : pins
                }
                getView={() => frame.current?.readView() ?? null}
              />
              {viewing === null ? (
                <>
                  <StudioTool
                    label={gt({ context: "button: take back the last design change" })`Undo`}
                    disabled={!state.canUndo || working !== null}
                    onClick={undo}
                  >
                    <Undo2Icon aria-hidden="true" />
                    <span>{gt({ context: "button: take back the last design change" })`Undo`}</span>
                  </StudioTool>
                  <StudioTool
                    label={gt({ context: "button: repeat the undone design change" })`Redo`}
                    disabled={!state.canRedo || working !== null}
                    onClick={redo}
                  >
                    <Redo2Icon aria-hidden="true" />
                    <span>{gt({ context: "button: repeat the undone design change" })`Redo`}</span>
                  </StudioTool>
                  <StudioTool
                    label={gt`Clear draft`}
                    hint={gt`Clear the draft. Saved versions stay.`}
                    disabled={!(hasPage || hasStyle) || busy !== null}
                    onClick={discard}
                  >
                    <EraserIcon aria-hidden="true" />
                    <span>{gt`Clear draft`}</span>
                  </StudioTool>
                  <StudioTool
                    className="aria-disabled:opacity-50"
                    label={gt`Save version`}
                    hint={saveBlock ?? gt`Save version`}
                    disabled={!hasPage || working !== null}
                    aria-disabled={saveBlock !== null || undefined}
                    aria-description={saveBlock ?? undefined}
                    onClick={() => void save()}
                  >
                    {busy === "save" ? (
                      <Spinner aria-hidden="true" />
                    ) : (
                      <SaveIcon aria-hidden="true" />
                    )}
                    <span>{busy === "save" ? gt`Saving…` : gt`Save version`}</span>
                  </StudioTool>
                </>
              ) : null}
              {viewing !== null || hasPage ? (
                <StudioTool
                  className="cq-studio-ink aria-disabled:opacity-50"
                  label={
                    viewing
                      ? gt`Implement D${{ number: viewing.number }} in repo`
                      : gt`Implement in repo`
                  }
                  hint={
                    implementBlock ??
                    (builder
                      ? viewing
                        ? gt`Sends D${{ number: viewing.number }} to ${{ role: builder.name }}, who builds it in your project. This chat stays in Design.`
                        : gt`Saves the draft as a version and sends it to ${{ role: builder.name }}, who builds it in your project. This chat stays in Design.`
                      : viewing
                        ? gt`The agent builds D${{ number: viewing.number }} in your project. This chat switches to Code.`
                        : gt`The agent builds the draft in your project, saved as a version first. This chat switches to Code.`)
                  }
                  // Kept pressable, so the reason can be reached by keyboard and shown on tap.
                  aria-disabled={implementBlock !== null || working !== null || undefined}
                  aria-description={implementBlock ?? undefined}
                  onClick={() => void implement(viewing)}
                >
                  {busy === "implement" ? (
                    <Spinner aria-hidden="true" />
                  ) : (
                    <HammerIcon aria-hidden="true" />
                  )}
                  <span>
                    {busy === "implement"
                      ? gt`Sending…`
                      : viewing
                        ? gt`Implement D${{ number: viewing.number }}`
                        : gt`Implement in repo`}
                  </span>
                </StudioTool>
              ) : null}
              {team && builder && (viewing !== null || hasPage) ? (
                <Menu>
                  <MenuTrigger
                    render={
                      <button
                        type="button"
                        aria-label={gt`Choose who implements the design and how`}
                        disabled={implementBlock !== null || working !== null}
                      />
                    }
                  >
                    <ChevronDownIcon aria-hidden="true" />
                  </MenuTrigger>
                  <MenuPopup align="end">
                    {team.builders.map((role) =>
                      team.canSwarm(role) ? (
                        <DesignSwarmChoice
                          key={role.id}
                          role={role}
                          onImplement={(designSwarm) => void implement(viewing, role, designSwarm)}
                        />
                      ) : (
                        <MenuItem key={role.id} onClick={() => void implement(viewing, role)}>
                          {gt`Send to ${{ role: role.name }}`}
                        </MenuItem>
                      ),
                    )}
                    {studio.buildHereBlock === undefined ? (
                      <>
                        <MenuSeparator />
                        <MenuItem onClick={() => void implement(viewing, null)}>
                          {gt`Implement in this chat`}
                        </MenuItem>
                      </>
                    ) : null}
                  </MenuPopup>
                </Menu>
              ) : null}
            </div>
          </div>
        ) : null}
        {studio.maximized && editable ? <DesignPromptBar studio={studio} /> : null}
      </div>
      <DesignPinCover pins={pins} />
    </div>
  );
}
