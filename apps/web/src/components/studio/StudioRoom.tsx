import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { deskPosts, splitRoles } from "@t3tools/client-runtime/state/role-cards";
import { atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import type { StudioBrowseSurface } from "@t3tools/client-runtime/state/studio-composer-layout";
import {
  studioDesks,
  type StudioRoleDesk,
  studioTeamTurns,
} from "@t3tools/client-runtime/state/studio-desks";
import { studioPostLine } from "@t3tools/client-runtime/state/studio-draft";
import {
  type StudioFit,
  studioFit,
  studioLayout,
} from "@t3tools/client-runtime/state/studio-layout";
import { postDesigns, studioPullRequests } from "@t3tools/client-runtime/state/studio-timeline";
import { resolveThreadCurrentPullRequestLink } from "@t3tools/client-runtime/thread-pull-requests";
import {
  type EnvironmentId,
  type KnowledgeNote,
  type ProjectId,
  type ProjectRole,
  type StudioPost,
  studioPostFor,
  type StudioSendInput,
  type ThreadId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { part, plural, useGT, useMessages } from "gt-react";
import {
  ArrowRightIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useHasSoftwareKeyboard, useSoftwareKeyboardOpen } from "~/hooks/useSoftwareKeyboardOpen";
import { lazyPanel } from "~/lib/lazyPanel";
import { observeResize } from "~/lib/observeResize";
import { selectActiveRightPanelSurface, useRightPanelStore } from "~/rightPanelStore";
import { useEnvironmentQuery } from "~/state/query";
import { roleEnvironment } from "~/state/roles";
import { useAtomCommand } from "~/state/use-atom-command";
import { useUiStateStore } from "~/uiStateStore";
import { markdownPlainText } from "../chat/timelineMinimapItems";
import { openDesignVersion } from "../preview/openDesign";
import { type RolesControl, useRoleEditor } from "../roles/RoleEditor";
import { RoleAvatar } from "../roles/RoleIdentity";
import { useRoleModel } from "../roles/useRoleModel";
import { useProjectShells } from "../roles/useRoleChats";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { StudioPending } from "./StudioActions";
import { StudioBrowse } from "./StudioBrowse";
import { StudioComposer } from "./StudioComposer";
import { StudioDeskStrip } from "./StudioDeskStrip";
import { StudioHandoffMode } from "./StudioHandoffMode";
import { StudioPropPeek, useStudioProps } from "./StudioProps";
import { StudioRequests, useStudioRequests } from "./StudioRequests";
import { StudioRoomSheet } from "./StudioRoomSheet";
import { StudioScene } from "./StudioScene";
import { passFocusOnRemoval, StudioStop, StudioStopTeam } from "./StudioStop";
import { StudioTimeline } from "./StudioTimeline";
import { useStudioText } from "./studioLinks";
import type { OpenStudioThread, StudioCompose } from "./StudioReferences";
import { useStudioWork } from "./StudioWorkContext";
import type { BrowseItem, BrowseKind } from "./useStudioBrowse";
import { useDeskReview } from "./useDeskReview";
import { canInterruptTurn, useStudioCollaboration } from "./useStudioCollaboration";
import { useStudioFiles } from "./useStudioFiles";
import "./StudioPanel.css";
import "./StudioRoom.css";

const StudioPanel = lazyPanel(async () => ({
  default: (await import("./StudioPanel")).StudioPanel,
}));

const COMPACT_STORAGE_KEY = "t3code:studio-compact:v1";

// With its scrollbar, which would otherwise come and go as the layout it causes changes.
const measureFit = (pane: HTMLElement) =>
  studioFit({
    width: pane.offsetWidth,
    height: pane.clientHeight,
    rem: Number.parseFloat(getComputedStyle(pane.ownerDocument.documentElement).fontSize),
  });

interface RoomProps {
  readonly roles: RolesControl;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly projectTitle: string;
  readonly host?: string | undefined;
  readonly branch?: string | undefined;
  readonly restoreDesk?: string | undefined;
  readonly onFocusRole: (role: ProjectRole) => void;
}
type Prefill = { key: number; role?: ProjectRole; text?: string; note?: KnowledgeNote };
const none: readonly StudioPost[] = [];
const isProp = (id: string | null) => id === ":swarm" || id === ":knowledge" || id === ":cat";

/** The newest design or spec a desk shows in place of its status. */
function deskBadge({ status }: StudioRoleDesk, post: StudioPost | undefined) {
  if (status === "needs-you" || status === "failed") return undefined;
  const design = post?.designs?.at(-1);
  if (design) return "D" + design.number;
  return post?.specVersion ? "v" + post.specVersion : undefined;
}

export function StudioRoom({
  roles,
  environmentId,
  projectId,
  projectTitle,
  host,
  branch,
  restoreDesk,
  onFocusRole,
}: RoomProps) {
  const gt = useGT();
  const messages = useMessages();
  const { active } = splitRoles(roles.team);
  const visits = useUiStateStore((state) => state.threadLastVisitedAtById);
  const shells = useProjectShells(environmentId, projectId).map((shell) => {
    // Only a host without visit tracking leaves this out, and then this device keeps its own.
    if (shell.lastVisitedAt !== undefined) return shell;
    const lastVisitedAt = visits[scopedThreadKey(scopeThreadRef(environmentId, shell.id))];
    return lastVisitedAt === undefined ? shell : { ...shell, lastVisitedAt };
  });
  const [motion, setMotion] = useLocalStorage("t3code:studio-motion:v1", true, Schema.Boolean);
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [choice, choose] = useState<{ readonly id: string | null; readonly restored?: true }>({
    id: restoreDesk ?? null,
    restored: true,
  });
  const [prefill, fill] = useState<Prefill>();
  const [failure, setFailure] = useState<string | null>(null);
  const request = useRef(false);
  const [compact, setCompact] = useLocalStorage(COMPACT_STORAGE_KEY, false, Schema.Boolean);
  const [expanded, expand] = useState(false);
  // Null for the moment before the pane is measured, when no desks show yet.
  const [fit, setFit] = useState<StudioFit | null>(null);
  const keyboardOpen = useSoftwareKeyboardOpen();
  const touch = useHasSoftwareKeyboard();
  const wide = fit === null || fit === "wide";
  const phone = touch && !wide;
  const root = useRef<HTMLDivElement>(null);
  const opened = useRef<{ readonly id: string; readonly from: HTMLElement | null } | null>(null);
  // Back from a chat, a desk shows its card again. A sheet would cover what the person came back to.
  const selection = phone && choice.restored ? null : choice.id;
  function select(id: string | null) {
    if (id !== null) {
      const from = document.activeElement?.closest<HTMLElement>("[data-studio-thread] button");
      opened.current = { id, from: from ?? null };
    }
    choose({ id });
  }
  const editor = useRoleEditor({
    environmentId,
    projectId,
    roles,
    onCreated: (role) => select(role.id),
  });
  const send = useAtomCommand(roleEnvironment.studioSend, { reportFailure: false });
  const canSend = useAtomValue(roleEnvironment.studioSend.permissionAtom(environmentId));
  const query = useEnvironmentQuery(
    roles.team ? roleEnvironment.studio({ environmentId, input: { projectId } }) : null,
  );
  const ready = query.isSuccess && query.data?.projectId === projectId;
  const posts = ready ? query.data.posts : none;
  const latest = deskPosts(posts, shells);
  const collaborates = useStudioCollaboration(environmentId);
  const desks = studioDesks({
    team: roles.team,
    roles: active,
    shells,
    posts,
    collaborates,
    canInterruptTurn,
  }).map((desk) => ({ ...desk, badge: deskBadge(desk, latest.get(desk.role.id)) }));
  const running = new Map(
    desks.flatMap(({ role, runningThread, privateChat, delegated }) =>
      runningThread
        ? [
            [
              role.id,
              {
                threadId: runningThread,
                privateChat,
                delegated,
                canSteer:
                  roles.team?.studioTarget === true &&
                  posts.some(
                    ({ threadId, status }) => threadId === runningThread && status === "working",
                  ),
              },
            ] as const,
          ]
        : [],
    ),
  );
  const selected = desks.find((d) => d.role.id === selection);
  const prop = isProp(selection) ? selection : null;
  const peek = !!(prop || selected);
  const data = useStudioProps({ environmentId, projectId, roles: active, posts });
  const requests = useStudioRequests({ environmentId, team: roles.team, shells });
  const asking = requests.asks.length + requests.waits.length > 0;
  const last = posts.at(-1);
  const disabled = !canSend || !roles.canOperate || !ready;
  const files = useStudioFiles({
    environmentId,
    projectId,
    supported: roles.team?.studioAttachments === true,
    disabled,
    onError: setFailure,
  });
  const pullRequests = ready ? studioPullRequests(shells, posts[0]?.createdAt) : [];
  const talking = posts.length > 0 || asking || pullRequests.length > 0;
  const { items: browseItems, current, pane } = useStudioWork();
  const { beside, open: openPane, close: closePane } = pane;
  const layout = studioLayout({
    fit: fit ?? "wide",
    keyboardOpen,
    compact,
    expanded,
    beside: beside !== null,
  });
  // A short screen keeps its height for the chat. The composer's + still has Room and Send to.
  const tucked = phone && !layout.canToggle;
  const restorable =
    ready &&
    fit !== null &&
    restoreDesk !== undefined &&
    (isProp(restoreDesk) || active.some(({ id }) => id === restoreDesk));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves keyboard focus back to the desk the person left, once its role has loaded
  useEffect(() => {
    if (!restorable || !root.current) return;
    const focused = root.current.ownerDocument.activeElement;
    if (focused?.matches("input, textarea, [contenteditable]")) return;
    deskButton(root.current, restoreDesk)?.focus({ preventScroll: true });
  }, [restorable, restoreDesk]);
  /** What opened the sheet: a name in a message, or else the desk. A short screen has no desks. */
  function sheetOpener() {
    const room = root.current;
    if (!room || !opened.current) return null;
    const { id, from } = opened.current;
    return (
      (from?.isConnected ? from : deskButton(room, id)) ??
      room.querySelector<HTMLElement>("[data-studio-composer] [aria-haspopup=dialog]")
    );
  }
  /** Closes a phone's sheet and then acts, so what opens next takes focus and can give it back. */
  function leaveDetails(act: () => void) {
    if (phone) {
      flushSync(() => select(null));
      sheetOpener()?.focus({ preventScroll: true });
    }
    act();
  }
  function openBeside(threadId: ThreadId, surface: BrowseKind, from?: HTMLElement | null) {
    const ref = scopeThreadRef(environmentId, threadId);
    const panels = useRightPanelStore.getState();
    const open = selectActiveRightPanelSurface(panels.byThreadKey, ref)?.kind;
    if (surface === "design") panels.open(ref, "design");
    // A saved version chosen just before this is a tab of its own.
    if (surface === "preview" && open !== "preview" && open !== "snapshot")
      panels.open(ref, "preview");
    if (surface === "pull-request" && open !== "pull-request") {
      const link = resolveThreadCurrentPullRequestLink(
        shells.find((shell) => shell.id === threadId)?.pullRequests ?? [],
      );
      if (!link) return void roles.jump(threadId);
      panels.openPullRequest(ref, { ...link, projectId });
    }
    openPane(threadId, from);
  }
  function browseTo(kind: BrowseKind, item: BrowseItem, button: HTMLElement | null) {
    item.select();
    openBeside(item.threadId, kind, button);
  }
  /** From the composer's options, which name a kind of work and not one of its items. */
  function browseNewest(surface: StudioBrowseSurface) {
    const kind = surface === "pr" ? "pull-request" : surface;
    const newest = browseItems[kind][0];
    if (newest) return browseTo(kind, newest, null);
    const nothing = {
      design: gt`No saved designs yet`,
      preview: gt`No saved pages yet`,
      "pull-request": gt`No pull requests yet`,
    };
    toastManager.add({ type: "info", title: nothing[kind] });
  }
  function prefillComposer(value: Omit<Prefill, "key">) {
    fill((prev) => ({ ...value, key: (prev?.key ?? 0) + 1 }));
  }
  const compose: StudioCompose = (message) => {
    // The composer is under the panel, where it cannot take focus.
    if (layout.covers) closePane(() => prefillComposer(message));
    else prefillComposer(message);
  };
  const openThread: OpenStudioThread = (threadId, surface) => {
    if (surface === "design" || surface === "preview" || surface === "pull-request") {
      openBeside(threadId, surface);
      return;
    }
    if (surface)
      useRightPanelStore
        .getState()
        .open(scopeThreadRef(environmentId, threadId), surface === "swarm" ? "tickets" : surface);
    void roles.jump(threadId);
  };
  const openFromDetails: OpenStudioThread = (threadId, surface) =>
    leaveDetails(() => openThread(threadId, surface));
  function open(id: string) {
    const role = active.find((r) => r.id === id);
    if (role) onFocusRole(role);
    else if (id === ":swarm" && data.swarm.threadRef)
      openThread(data.swarm.threadRef.threadId, "swarm");
    else if (id === ":knowledge" && data.knowledge.threadId)
      openThread(data.knowledge.threadId, "knowledge");
    else select(id);
  }
  function closePeek() {
    const room = root.current;
    // What hangs on the wall has no place in the strip, so a desk takes the focus from its card.
    const button =
      room && (deskButton(room, selection) ?? room.querySelector<HTMLElement>("[data-studio-id]"));
    button?.focus({ preventScroll: true });
    select(null);
  }
  async function submit(input: StudioSendInput) {
    if (request.current || disabled || !roles.team || input.projectId !== projectId) return false;
    const post = studioPostFor(roles.team, input);
    if (!post) {
      setFailure(gt`No active teammate can take this. Type @ to choose one.`);
      return false;
    }
    request.current = true;
    setFailure(null);
    const result = await send({ environmentId, input: post }).catch(() => null);
    request.current = false;
    if (!result) setFailure(gt`Couldn’t send to the team. Check your connection and retry.`);
    else if (result._tag === "Failure") setFailure(atomCommandFailureMessage(result, messages));
    return result?._tag === "Success";
  }
  const error = roles.error ?? query.error ?? failure;
  const browse = <StudioBrowse items={browseItems} current={current} onOpen={browseTo} />;
  const strip = layout.strip && (
    <StudioDeskStrip
      desks={desks}
      touch={phone}
      selected={selection}
      onSelect={select}
      onOpen={open}
    />
  );
  const stopTeam = (
    <StudioStopTeam
      environmentId={environmentId}
      projectId={projectId}
      size={phone ? "sm-touch" : "xs"}
      turns={studioTeamTurns(posts, shells, canInterruptTurn)}
    />
  );
  const motionLabel = motion ? gt`Pause motion` : gt`Resume motion`;
  const motionButton = layout.picture && !reducedMotion && (
    <Button
      variant="ghost-muted"
      size="icon-sm"
      aria-label={motionLabel}
      title={motionLabel}
      onClick={() => setMotion(!motion)}
    >
      {motion ? <PauseIcon aria-hidden /> : <PlayIcon aria-hidden />}
    </Button>
  );
  const roomControls = phone && (
    <>
      <Button
        size="sm-touch"
        variant="outline"
        aria-expanded={expanded}
        onClick={() => expand(!expanded)}
      >
        {gt`Room`}
        {expanded ? <ChevronUpIcon aria-hidden /> : <ChevronDownIcon aria-hidden />}
      </Button>
      {layout.picture && !reducedMotion && (
        <Button size="sm-touch" variant="outline" onClick={() => setMotion(!motion)}>
          {motion ? <PauseIcon aria-hidden /> : <PlayIcon aria-hidden />}
          {motionLabel}
        </Button>
      )}
      {stopTeam}
    </>
  );
  const details = selected ? (
    <DeskPeek
      key={selected.role.primaryThreadId}
      environmentId={environmentId}
      desk={selected}
      shells={shells}
      roles={active}
      opening={roles.busy}
      posts={posts}
      post={latest.get(selected.role.id)}
      disabled={disabled}
      touch={phone}
      openThread={openFromDetails}
      onFocus={() => leaveDetails(() => onFocusRole(selected.role))}
      message={() => leaveDetails(() => prefillComposer({ role: selected.role }))}
    />
  ) : (
    prop && (
      <StudioPropPeek
        data={data}
        selected={prop}
        onOpenThread={openFromDetails}
        onAttach={(note) => leaveDetails(() => prefillComposer({ note }))}
      />
    )
  );
  const stage = fit !== null && !tucked && (
    <div
      data-studio-stage-row=""
      data-desks={layout.picture ? "picture" : "strip"}
      data-peeking={(peek && !phone) || undefined}
      data-touch={phone || undefined}
      onKeyDown={(e) => {
        if (
          peek &&
          e.key === "Escape" &&
          !e.defaultPrevented &&
          e.target instanceof Element &&
          !e.target.closest("input, textarea, [contenteditable=true], [role=dialog], [role=menu]")
        ) {
          e.stopPropagation();
          closePeek();
        }
      }}
    >
      {wide ? (
        strip
      ) : (
        <div data-studio-strip-row={phone ? "touch" : ""}>
          {strip}
          {!phone && (
            <>
              <div data-studio-collaboration="">{stopTeam}</div>
              {motionButton}
              {layout.canToggle && (
                <Button
                  size="compact"
                  variant="ghost-muted"
                  aria-expanded={layout.picture}
                  onClick={() => expand(!layout.picture)}
                >
                  {gt`Room`}
                  {layout.picture ? <ChevronUpIcon aria-hidden /> : <ChevronDownIcon aria-hidden />}
                </Button>
              )}
            </>
          )}
        </div>
      )}
      {layout.picture && (
        <StudioScene
          key={ready ? "ready" : "loading"}
          roles={desks}
          selected={selection}
          onSelect={select}
          onOpen={open}
          motion={motion}
          delivery={
            last
              ? {
                  key: last.id,
                  to: last.roleId,
                  ...(last.sourceRoleId && { from: last.sourceRoleId }),
                }
              : undefined
          }
          boardLabel={data.boardLabel}
          knowledgeLabel={data.knowledgeLabel}
          headroomLabel={data.headroomLabel}
        />
      )}
      {peek && !phone && (
        <aside data-studio-peek="" key={selection} aria-label={gt`Room details`}>
          <div data-studio-peek-close="">
            <Button
              size="icon-sm"
              variant="ghost-muted"
              aria-label={gt`Close details`}
              onClick={closePeek}
            >
              <XIcon aria-hidden />
            </Button>
          </div>
          {details}
        </aside>
      )}
    </div>
  );
  return (
    <div
      data-studio-room=""
      ref={(node) => {
        root.current = node;
        const box = node?.closest<HTMLElement>("[data-studio-pane]") ?? node;
        const stop = box && observeResize(box, () => setFit(measureFit(box)));
        return () => {
          root.current = null;
          stop?.();
        };
      }}
      data-motion={motion ? "on" : "off"}
      data-beside={beside ? (layout.covers ? "covers" : "split") : undefined}
      data-history={talking || undefined}
    >
      <div data-studio-layout="" inert={layout.covers}>
        <h1 className="sr-only">{gt`Studio Room`}</h1>
        {wide && stage}
        <section
          data-studio-talk=""
          aria-label={gt`Team chat`}
          onFocus={(event) => {
            if (phone && peek && event.target.matches("[data-studio-composer] textarea")) {
              select(null);
            }
          }}
          {...files.drop}
        >
          {!wide && stage}
          {fit === "wide" && (
            <div data-studio-bar="">
              <div data-studio-collaboration="">
                {active.length > 0 && (
                  <StudioHandoffMode environmentId={environmentId} projectId={projectId} />
                )}
                {stopTeam}
              </div>
              <div data-studio-room-actions="">
                {motionButton}
                <Button
                  size="compact"
                  variant="ghost-muted"
                  onClick={() => {
                    // A panel beside the chat takes the picture's place.
                    if (beside) closePane();
                    setCompact(layout.picture);
                  }}
                >
                  {layout.picture ? gt`Compact room` : gt`Show room`}
                </Button>
              </div>
            </div>
          )}
          {talking && (
            <div data-studio-thread="">
              <StudioTimeline
                environmentId={environmentId}
                projectId={projectId}
                roles={roles.team?.roles ?? active}
                posts={posts}
                pullRequests={pullRequests}
                onCompose={compose}
                onSelect={select}
                onOpenThread={openThread}
                disabled={disabled}
                requests={
                  asking && (
                    <StudioRequests
                      environmentId={environmentId}
                      requests={requests}
                      onOpenThread={openThread}
                    />
                  )
                }
              />
            </div>
          )}
          {ready && query.data.pendingHandoffs?.length ? (
            <StudioPending
              environmentId={environmentId}
              projectId={projectId}
              roles={roles.team?.roles ?? active}
              pending={query.data.pendingHandoffs}
              disabled={disabled}
              onOpenThread={openThread}
            />
          ) : null}
          {error && (
            <p role="alert" className="text-sm text-destructive-foreground wrap-anywhere">
              {error}
            </p>
          )}
          {!roles.team && !error && <p role="status">{gt`Loading team…`}</p>}
          {roles.team && active.length === 0 ? (
            <div data-studio-setup="">
              <h2>{gt`Make this studio yours`}</h2>
              <p>{gt`Add a role to give your team its first desk.`}</p>
              {roles.canManage && (
                <Button size="sm" onClick={() => editor.edit(null)}>
                  <PlusIcon aria-hidden />
                  {gt`Add role`}
                </Button>
              )}
            </div>
          ) : (
            roles.team && (
              <StudioComposer
                environmentId={environmentId}
                projectId={projectId}
                roles={roles.team.roles}
                projectTitle={projectTitle}
                host={host}
                branch={branch}
                disabled={disabled}
                files={files}
                running={running}
                prefill={prefill}
                compact={!wide}
                onBrowse={wide ? undefined : browseNewest}
                compactRoomControls={roomControls}
                onSend={submit}
              />
            )
          )}
        </section>
      </div>
      {beside && (
        <StudioPanel
          {...beside}
          projectId={projectId}
          role={active.find((role) =>
            roles.team?.bindings.some(
              (binding) =>
                binding.roleId === role.id && binding.threadId === beside.threadRef.threadId,
            ),
          )}
          covers={layout.covers}
          browse={browse}
          compose={compose}
          onOpenThread={openThread}
          onClose={() => closePane()}
        />
      )}
      {phone && (
        <StudioRoomSheet open={peek} onClose={() => select(null)} opener={sheetOpener}>
          {details}
        </StudioRoomSheet>
      )}
      {editor.dialog}
    </div>
  );
}

/** The strip comes first, so a phone that shows both goes back to the one that is always there. */
function deskButton(room: HTMLElement, id: string | null | undefined) {
  return Array.from(room.querySelectorAll<HTMLElement>("[data-studio-id]")).find(
    (button) => button.dataset.studioId === id,
  );
}

/** Exactly what a desk that needs the person waits for, and the button that leads there. */
function useDeskReason(
  { attention }: StudioRoleDesk,
  shells: ReturnType<typeof useProjectShells>,
  roles: readonly ProjectRole[],
  { handoffs, unread }: Pick<ReturnType<typeof useDeskReview>, "handoffs" | "unread">,
  count: number,
): { readonly text: string; readonly action?: string } | null {
  const gt = useGT();
  if (!attention) return null;
  const { reason, threadId } = attention;
  const shell = shells.find(({ id }) => id === threadId);
  const request = shell?.source.pendingRuntimeRequest;
  const nameOf = (id: string | undefined) => roles.find((role) => role.id === id)?.name;
  switch (reason) {
    case "approval": {
      const action = gt`Review approval`;
      if (!shell?.hasPendingApprovals) {
        return { text: gt`A subagent is waiting for your approval`, action };
      }
      switch (request?.kind) {
        case "command":
          return { text: gt`Waiting for you to approve a command`, action };
        case "file-change":
          return { text: gt`Waiting for you to approve a file change`, action };
        case "file-read":
          return { text: gt`Waiting for you to approve reading a file`, action };
        case "mcp-elicitation":
        case "dynamic_tool_call":
          return { text: gt`Waiting for you to approve a tool request`, action };
        default:
          return { text: gt`Waiting for your approval`, action };
      }
    }
    case "input":
      return !shell?.hasPendingUserInput
        ? { text: gt`A subagent has a question for you`, action: gt`Answer question` }
        : request?.userOnly
          ? { text: gt`Waiting for something only you can provide`, action: gt`Provide it` }
          : { text: gt`Waiting for your answer to a question`, action: gt`Answer question` };
    case "action":
      return {
        text: gt`Waiting for you to finish a step, such as signing in`,
        action: gt`See the step`,
      };
    case "request":
      return {
        text: gt`A guest's message is waiting for you to send or dismiss it`,
        action: gt`Review message`,
      };
    case "handoff": {
      const pending = handoffs.filter((h) => h.threadId === threadId && h.status === "pending");
      const target = pending.length === 1 ? nameOf(pending[0]?.targetRoleId) : undefined;
      return {
        text: target
          ? gt`A handoff to @${{ role: target }} is waiting for your approval`
          : gt`A handoff is waiting for your approval`,
        action: gt`Review handoff`,
      };
    }
    case "unread": {
      const sender = count === 1 ? nameOf(unread[0]?.sourceRoleId) : undefined;
      return {
        text: sender
          ? gt`Unread handoff from @${{ role: sender }}`
          : gt`${plural(
              { count },
              {
                one: part`${{ count }} unread handoff from a teammate`,
                other: part`${{ count }} unread handoffs from teammates`,
              },
            )}`,
      };
    }
  }
}

const statusVariant = {
  "needs-you": "you",
  working: "run",
  failed: "bad",
  done: "ok",
  idle: "chip",
} as const;

function DeskPeek({
  environmentId,
  desk,
  shells,
  roles,
  opening,
  posts,
  post,
  disabled,
  touch,
  openThread,
  onFocus,
  message,
}: {
  environmentId: EnvironmentId;
  desk: StudioRoleDesk;
  shells: ReturnType<typeof useProjectShells>;
  roles: readonly ProjectRole[];
  opening: boolean;
  posts: readonly StudioPost[];
  post: StudioPost | undefined;
  disabled: boolean;
  /** In a phone's sheet, where a thumb presses the buttons. */
  touch: boolean;
  openThread: OpenStudioThread;
  onFocus: () => void;
  message: () => void;
}) {
  const gt = useGT();
  const { role, status, attention } = desk;
  const size = touch ? "sm-touch" : "sm";
  const review = useDeskReview(environmentId, role, desk);
  const reason = useDeskReason(desk, shells, roles, review, role.unread);
  const { plain } = useStudioText(role.memoryPath);
  const { entry, name, effort, ready } = useRoleModel(
    environmentId,
    role.projectId,
    role.modelSelection,
  );
  const model = [entry?.displayName, name, effort, !ready && gt`Model unavailable`]
    .filter(Boolean)
    .join(" · ");
  const activity = {
    "needs-you": gt`Needs you`,
    working: gt`Working`,
    failed: gt`Failed`,
    done: gt`Done`,
    idle: gt({ context: "status of an agent role" })`Idle`,
  };
  const mode =
    role.permissionMode === "read-only"
      ? gt`Read only`
      : role.workspaceMode === "design"
        ? gt`Design`
        : role.workspaceMode === "swarm"
          ? gt`Swarm`
          : gt`Code`;
  return (
    <div data-studio-desk="">
      <div data-studio-desk-title="">
        <RoleAvatar role={role} size="lg" />
        <div>
          <h3 dir="auto">{role.name}</h3>
          <p>
            {mode} · {model}
          </p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Badge variant={statusVariant[status]}>{activity[status]}</Badge>
        {desk.runningThread && (
          <StudioStop
            environmentId={environmentId}
            threadId={desk.runningThread}
            name={role.name}
            privateChat={desk.privateChat}
            size={touch ? "sm" : "xs"}
          />
        )}
      </div>
      {reason && <p data-studio-desk-reason="">{reason.text}</p>}
      {review.failed && (
        <p role="alert" className="text-xs text-destructive-foreground">
          {gt`Couldn't mark handoffs as read. Try again.`}
        </p>
      )}
      {post && !reason && (
        <div data-studio-desk-snippet="">
          <p dir="auto">
            {markdownPlainText(
              plain(post.reply || post.error || studioPostLine(post), postDesigns(posts)).slice(
                0,
                1200,
              ),
            )}
          </p>
          <div data-studio-desk-links="">
            {post.designs?.slice(-2).map((d) => (
              <Button
                key={d.id}
                size="compact"
                variant="outline"
                onClick={() => {
                  openDesignVersion(scopeThreadRef(environmentId, post.threadId), d.id);
                  openThread(post.threadId, "design");
                }}
              >{gt`Design D${{ number: d.number }}`}</Button>
            ))}
            {post.specVersion && (
              <Button
                size="compact"
                variant="outline"
                onClick={() => openThread(post.threadId, "swarm")}
              >{gt`Spec v${{ number: post.specVersion }}`}</Button>
            )}
            <Button size="compact" variant="ghost-muted" onClick={() => openThread(post.threadId)}>
              {gt`View turn`}
            </Button>
          </div>
        </div>
      )}
      <div data-studio-desk-links="">
        {attention && reason?.action && (
          <Button size={size} onClick={() => openThread(attention.threadId)}>
            {reason.action}
            <ArrowRightIcon aria-hidden />
          </Button>
        )}
        {!(reason?.action && attention?.threadId === role.primaryThreadId) && (
          <Button
            size={size}
            variant={reason?.action ? "outline" : "default"}
            disabled={opening}
            aria-busy={opening}
            onClick={onFocus}
          >
            {gt`Open chat`}
            <ArrowRightIcon aria-hidden />
          </Button>
        )}
        {review.canReview && (
          <Button
            ref={passFocusOnRemoval}
            size={size}
            variant="outline"
            aria-busy={review.reviewing}
            onClick={() => void review.review()}
          >
            {gt`Mark reviewed`}
          </Button>
        )}
        <Button
          size={size}
          variant="outline"
          onClick={message}
          disabled={disabled}
        >{gt`Message`}</Button>
      </div>
    </div>
  );
}
