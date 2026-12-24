import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  MachineHandoffFile,
  MachineHandoffInput,
  MachineHandoffPreviewTabId,
  MACHINE_HANDOFF_DRAFT_MAX_LENGTH,
  type AuthSessionId,
  type MachineHandoff,
} from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { X } from "lucide-react";
import { useRef, useState } from "react";
import {
  composerDraftHasNonPromptContent,
  useComposerDraftStore,
  useComposerThreadDraft,
} from "~/composerDraftStore";
import { randomUUID } from "~/lib/utils";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { readThreadShell } from "~/state/entities";
import { readEnvironment } from "~/state/environments";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentSessionState,
} from "~/state/session";
import { useThreadForPlan } from "~/state/threads";
import { readTimelinePosition } from "../chat/timelineScrollAnchoring";
import { harborCommandConfirmed, harborOpenFile, type HarborArrival } from "./Harbor.logic";
import { HarborHeader } from "./HarborHeader";
import { useHarborPreview } from "./HarborPreview";
import { HarborShelf } from "./HarborShelf";
import { HarborStage } from "./HarborStage";
import type { HarborFile, HarborProps, HarborScreen } from "./HarborTypes";
import { HarborWorkspace } from "./HarborWorkspace";
import { sendFromMachine } from "./machineSend";
import type { MachineWorkspaceProps } from "./types";
import { useHarborConnection } from "./useHarborConnection";
import { useHarborEvidence } from "./useHarborEvidence";
import { useMachineHandoff } from "./useMachineHandoff";
import "./Harbor.css";

const isTransferFile = Schema.is(MachineHandoffFile);
const isTransferTab = Schema.is(MachineHandoffPreviewTabId);
const isTransferPosition = Schema.is(MachineHandoffInput.fields.timeline);

function handoffPosition(threadKey: string): MachineHandoffInput["timeline"] {
  const current = readTimelinePosition(threadKey);
  if (!current) return undefined;
  const { rowId, offsetWithinRow, scrollOffset, atEnd } = current;
  const position = { rowId, offsetWithinRow, scrollOffset, atEnd };
  return isTransferPosition(position) ? position : undefined;
}

export function Harbor(
  props: MachineWorkspaceProps & {
    arrival: HarborArrival | null;
    onReceive: (item: MachineHandoff) => void;
  },
) {
  const gt = useGT();
  const router = useRouter();
  const { machine, project, thread, threadRef, arrival, onChat, onTool } = props;
  const { connected } = machine;
  const transfer = useMachineHandoff(props);
  const connection = useHarborConnection(props);
  const preview = useHarborPreview(props, arrival?.previewTabId ?? null);
  const [selectedFile, setFile] = useState<HarborFile | null>(() =>
    arrival
      ? arrival.file
      : harborOpenFile(
          selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef),
          thread.worktreePath ?? project.workspaceRoot,
        ),
  );
  const [section, setSection] = useState<HarborScreen>("host");
  const [sinceMs, setSince] = useState(
    () => arrival?.sinceMs ?? Date.parse(thread.lastVisitedAt ?? thread.createdAt),
  );
  const evidence = useHarborEvidence(props, sinceMs);
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const [target, setTarget] = useState<AuthSessionId | null>(null);
  const [timeline, setTimeline] = useState<MachineHandoffInput["timeline"]>();
  const [consent, setConsent] = useState<string | null>(null);
  const [pickerOpen, setPicker] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const previous = useRef<MachineHandoffInput | null>(null);
  const draft = useComposerThreadDraft(threadRef);
  const session = useEnvironmentSessionState(machine.id);
  const canOperate = useEnvironmentScope(machine.id, AuthOrchestrationOperateScope);
  const canEdit = session.data === null || session.hasError || canOperate;
  const destination = transfer.targets.find((entry) => entry.id === target) ?? null;
  const file = selectedFile ?? evidence.lastFile;
  const hasExtras = composerDraftHasNonPromptContent(draft);
  const canIncludeDraft =
    canOperate &&
    !hasExtras &&
    draft.prompt.trim() !== "" &&
    draft.prompt.length <= MACHINE_HANDOFF_DRAFT_MAX_LENGTH;
  const includeDraft = canIncludeDraft && consent === draft.prompt;
  const screen = !connected
    ? section === "routes"
      ? "routes"
      : "offline"
    : section === "routes"
      ? "host"
      : section;
  const receiptFor = evidence.command;
  const received = useThreadForPlan(
    threadRef,
    (projection) =>
      projection &&
      receiptFor &&
      harborCommandConfirmed(thread.id, receiptFor.id, projection.visibleTurnItems),
  );
  if (received && receiptFor && confirmed !== receiptFor.id) setConfirmed(receiptFor.id);
  const receipt =
    receiptFor && (received || (!connected && confirmed === receiptFor.id))
      ? gt`${{ command: receiptFor.title }} reached ${{ host: machine.label }}`
      : null;
  const canTransfer = connected && canOperate && evidence.loaded && !!destination && !transfer.busy;
  const reviewInChat =
    !connected ||
    !canOperate ||
    !session.data ||
    session.hasError ||
    !evidence.loaded ||
    thread.hasPendingApprovals ||
    thread.hasPendingUserInput ||
    hasExtras ||
    draft.prompt.trimStart().startsWith("/") ||
    (draft.activeProvider !== null && draft.activeProvider !== thread.providerInstanceId);

  const [wasConnected, setWasConnected] = useState(connected);
  const [lostAtMs, setLostAt] = useState<number | null>(null);
  if (wasConnected !== connected) {
    setWasConnected(connected);
    setLostAt(connected ? null : connection.offlineClockMs);
    setSection("host");
    if (!connected) {
      setSince(connection.offlineClockMs ?? Date.parse(thread.updatedAt));
      setConsent(null);
      setTarget(null);
      setPicker(false);
      setSent(null);
    }
  }

  function onScreen(next: HarborScreen) {
    if (transfer.busy) return;
    if (next === "switch" && !destination) {
      setPicker(true);
      return;
    }
    if (next === "catchup") onTool("preview");
    if (next === "host" && section === "catchup") onTool("files");
    if (next !== "switch") setConsent(null);
    setSection(next);
  }
  function fresh() {
    return (
      readEnvironment(machine.id)?.connection.phase === "connected" &&
      readEnvironmentScope(machine.id, AuthOrchestrationOperateScope) &&
      readThreadShell(threadRef)?.projectId === project.id &&
      (useComposerDraftStore.getState().getComposerDraft(threadRef) ?? draft) === draft &&
      (useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt ?? "") === draft.prompt
    );
  }
  async function sendWorkspace() {
    if (!canTransfer || !destination || !fresh()) return;
    const payload = {
      targetSessionId: destination.id,
      projectId: project.id,
      threadId: thread.id,
      tool: props.tool,
      file: isTransferFile(file) ? file : null,
      previewTabId: isTransferTab(preview.previewTabId) ? preview.previewTabId : null,
      draft: includeDraft ? draft.prompt : null,
      ...(timeline ? { timeline } : {}),
    };
    const last = previous.current;
    const same =
      last &&
      last.targetSessionId === payload.targetSessionId &&
      last.draft === payload.draft &&
      last.file?.path === payload.file?.path &&
      last.file?.line === payload.file?.line &&
      last.timeline?.rowId === payload.timeline?.rowId &&
      last.timeline?.offsetWithinRow === payload.timeline?.offsetWithinRow &&
      last.timeline?.scrollOffset === payload.timeline?.scrollOffset &&
      last.timeline?.atEnd === payload.timeline?.atEnd &&
      last.tool === payload.tool &&
      last.previewTabId === payload.previewTabId;
    const input = same ? last : { ...payload, id: randomUUID(), sinceMs: Date.now() };
    previous.current = input;
    try {
      await transfer.send(input);
    } catch {
      return;
    }
    previous.current = null;
    setSent(destination.label);
    setConsent(null);
    setTarget(null);
    setSection("host");
  }
  const full: HarborProps = {
    ...props,
    ...preview,
    screen,
    connection,
    evidence,
    sinceMs,
    lostAtMs,
    lastSeenMs: lostAtMs ?? Date.parse(thread.updatedAt),
    receipt,
    viewer: transfer.viewerLabel,
    hasTimeline: timeline !== undefined,
    destination,
    file,
    onFile: setFile,
    draft: draft.prompt,
    canEdit,
    reviewInChat,
    onDraft: (text) => {
      if (
        canEdit &&
        (useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt ?? "") ===
          draft.prompt
      )
        useComposerDraftStore.getState().setPrompt(threadRef, text);
    },
    onSend: () => {
      if (reviewInChat || !fresh()) {
        onChat();
        return;
      }
      if (draft.prompt.trim())
        void sendFromMachine(router, threadRef, thread.providerInstanceId, draft.prompt);
    },
    canIncludeDraft,
    includeDraft,
    onIncludeDraft: (checked) => setConsent(checked && canIncludeDraft ? draft.prompt : null),
    onTransfer: () => void sendWorkspace(),
    canTransfer,
    transferring: transfer.busy,
    transferError: transfer.error,
    onCancel: () => {
      previous.current = null;
      setTarget(null);
      onScreen("host");
    },
    onChooseViewer: () => {
      if (!transfer.busy) setPicker(true);
    },
    onScreen,
  };
  return (
    <div data-harbor={screen}>
      <HarborHeader
        props={full}
        targets={transfer.targets}
        pickerOpen={pickerOpen}
        onClosePicker={() => setPicker(false)}
        onPick={(id) => {
          setPicker(false);
          setConsent(null);
          setTimeline(handoffPosition(scopedThreadKey(threadRef)));
          setTarget(id);
          setSent(null);
          setSection("switch");
        }}
        onReceive={props.onReceive}
      />
      {screen === "host" || screen === "catchup" ? (
        <HarborWorkspace {...full} />
      ) : (
        <HarborStage {...full} />
      )}
      <HarborShelf {...full} />
      {sent && (
        <aside data-harbor-sent="" role="status">
          {gt`On ${{ device: sent }}, open Machines → Incoming workspaces within one hour.`}
          <button type="button" aria-label={gt`Dismiss`} onClick={() => setSent(null)}>
            <X size={16} aria-hidden />
          </button>
        </aside>
      )}
    </div>
  );
}
