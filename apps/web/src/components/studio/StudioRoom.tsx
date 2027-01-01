import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { deskPosts, splitRoles } from "@t3tools/client-runtime/state/role-cards";
import { atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import {
  studioDesks,
  type StudioRoleDesk,
  studioTeamTurns,
} from "@t3tools/client-runtime/state/studio-desks";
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
  MessageSquareIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { lazyPanel } from "~/lib/lazyPanel";
import { observeResize } from "~/lib/observeResize";
import {
  type RightPanelSurface,
  selectActiveRightPanelSurface,
  useRightPanelStore,
} from "~/rightPanelStore";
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
import { StudioPending } from "./StudioActions";
import { StudioBrowse } from "./StudioBrowse";
import { StudioComposer } from "./StudioComposer";
import { StudioHandoffMode } from "./StudioHandoffMode";
import { StudioPropPeek, useStudioProps } from "./StudioProps";
import { StudioRequests, useStudioRequests } from "./StudioRequests";
import { StudioScene } from "./StudioScene";
import { passFocusOnRemoval, StudioStop, StudioStopTeam } from "./StudioStop";
import { StudioTimeline } from "./StudioTimeline";
import { isBeside } from "./studioCards.logic";
import { useStudioText } from "./studioLinks";
import type { BesideSurface } from "./StudioPanel";
import type { OpenStudioThread, StudioCompose } from "./StudioReferences";
import { type BrowseItem, type BrowseKind, useStudioBrowse } from "./useStudioBrowse";
import { useDeskReview } from "./useDeskReview";
import { canInterruptTurn, useStudioCollaboration } from "./useStudioCollaboration";
import "./StudioPanel.css";
import "./StudioRoom.css";

const StudioPanel = lazyPanel(async () => ({
  default: (await import("./StudioPanel")).StudioPanel,
}));

/** The columns of `[data-beside="split"]` in StudioPanel.css, both at their narrowest. */
const BESIDE_MIN_REM = 22 + 24;
const fitsBeside = (room: HTMLElement) =>
  room.clientWidth >=
  BESIDE_MIN_REM * Number.parseFloat(getComputedStyle(room.ownerDocument.documentElement).fontSize);

const isBesideSurface = (surface: RightPanelSurface): surface is BesideSurface =>
  isBeside(surface.kind);

interface RoomProps {
  readonly roles: RolesControl;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly projectTitle: string;
  readonly host?: string | undefined;
  readonly branch?: string | undefined;
  readonly restoreDesk?: string | undefined;
  readonly onNewChat?: (() => void) | undefined;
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
  onNewChat,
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
  const [selection, select] = useState<string | null>(restoreDesk ?? null);
  const [prefill, fill] = useState<Prefill>();
  const [failure, setFailure] = useState<string | null>(null);
  const request = useRef(false);
  const [expanded, expand] = useState(false);
  const root = useRef<HTMLDivElement>(null);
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
  const pullRequests = ready ? studioPullRequests(shells, posts[0]?.createdAt) : [];
  const talking = posts.length > 0 || asking || pullRequests.length > 0;
  const [covers, setCovers] = useState(false);
  const [besideId, setBeside] = useState<ThreadId | null>(null);
  const opener = useRef<Element | null>(null);
  const besideRef = besideId === null ? null : scopeThreadRef(environmentId, besideId);
  const besideTab = useRightPanelStore((state) =>
    selectActiveRightPanelSurface(state.byThreadKey, besideRef),
  );
  // Closing the tab, or opening one that needs the chat, leaves nothing to show here.
  const beside =
    besideRef && besideTab && isBesideSurface(besideTab)
      ? { threadRef: besideRef, surface: besideTab }
      : null;
  const chatOnly = expanded || beside !== null;
  const browseItems = useStudioBrowse({
    environmentId,
    projectId,
    shells,
    team: roles.team,
    posts,
  });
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
    if (!beside) opener.current = from ?? root.current?.ownerDocument.activeElement ?? null;
    setBeside(threadId);
  }
  function browseTo(kind: BrowseKind, item: BrowseItem, button: HTMLElement | null) {
    item.select();
    openBeside(item.threadId, kind, button);
  }
  function closeBeside() {
    // The button may be under the panel, where it cannot take focus until this has rendered.
    flushSync(() => setBeside(null));
    if (opener.current instanceof HTMLElement) opener.current.focus({ preventScroll: true });
  }
  function prefillComposer(value: Omit<Prefill, "key">) {
    fill((prev) => ({ ...value, key: (prev?.key ?? 0) + 1 }));
  }
  const compose: StudioCompose = (message) => {
    if (covers) setBeside(null);
    prefillComposer(message);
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
  function choose(id: string) {
    select(id);
    expand(false);
  }
  function open(id: string) {
    const role = active.find((r) => r.id === id);
    if (role) onFocusRole(role);
    else if (id === ":swarm" && data.swarm.threadRef)
      openThread(data.swarm.threadRef.threadId, "swarm");
    else if (id === ":knowledge" && data.knowledge.threadId)
      openThread(data.knowledge.threadId, "knowledge");
    else choose(id);
  }
  function closePeek() {
    const buttons = root.current?.querySelectorAll<HTMLElement>("[data-studio-id]");
    Array.from(buttons ?? [])
      .find((b) => b.dataset.studioId === selection)
      ?.focus({ preventScroll: true });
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
  const besideKind = beside?.surface.kind ?? null;
  const browse = (
    <StudioBrowse
      items={browseItems}
      current={besideKind === "snapshot" ? "preview" : besideKind}
      onOpen={browseTo}
    />
  );
  return (
    <div
      data-studio-room=""
      ref={(node) => {
        root.current = node;
        // By its own width, since a wide sidebar can leave little room in a wide window.
        const stop = node && observeResize(node, () => setCovers(!fitsBeside(node)));
        return () => {
          root.current = null;
          stop?.();
        };
      }}
      data-motion={motion ? "on" : "off"}
      data-chat-expanded={chatOnly || undefined}
      data-beside={beside ? (covers ? "covers" : "split") : undefined}
      data-history={talking || undefined}
    >
      <div data-studio-layout="" inert={beside !== null && covers}>
        <h1 className="sr-only">{gt`Studio Room`}</h1>
        {!chatOnly && (
          <div
            data-studio-stage-row=""
            data-peeking={peek || undefined}
            onKeyDown={(e) => {
              if (
                peek &&
                e.key === "Escape" &&
                !e.defaultPrevented &&
                e.target instanceof Element &&
                !e.target.closest(
                  "input, textarea, [contenteditable=true], [role=dialog], [role=menu]",
                )
              ) {
                e.stopPropagation();
                closePeek();
              }
            }}
          >
            <StudioScene
              key={ready ? "ready" : "loading"}
              roles={desks}
              selected={selection}
              onSelect={choose}
              onOpen={open}
              motion={motion}
              restoreDesk={restoreDesk}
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
            {peek && (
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
                {selected ? (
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
                    openThread={openThread}
                    onFocus={() => onFocusRole(selected.role)}
                    message={() => prefillComposer({ role: selected.role })}
                  />
                ) : (
                  prop && (
                    <StudioPropPeek
                      data={data}
                      selected={prop}
                      onOpenThread={openThread}
                      onAttach={(note) => prefillComposer({ note })}
                    />
                  )
                )}
              </aside>
            )}
          </div>
        )}
        <section data-studio-talk="" aria-label={gt`Team chat`}>
          <div data-studio-talk-title="">
            {talking && <h2>{gt`Team chat`}</h2>}
            {browse}
            <div data-studio-collaboration="">
              {active.length > 0 && (
                <StudioHandoffMode environmentId={environmentId} projectId={projectId} />
              )}
              <StudioStopTeam
                environmentId={environmentId}
                projectId={projectId}
                turns={studioTeamTurns(posts, shells, canInterruptTurn)}
              />
            </div>
            <div data-studio-room-actions="">
              {onNewChat && (
                <Button size="sm" variant="ghost-muted" onClick={onNewChat}>
                  <MessageSquareIcon aria-hidden />
                  <span>{gt`New chat`}</span>
                </Button>
              )}
              {roles.canManage && active.length > 0 && (
                <Button size="sm" variant="ghost-muted" onClick={() => editor.edit(null)}>
                  <PlusIcon aria-hidden />
                  <span>{gt`New role`}</span>
                </Button>
              )}
              {!reducedMotion && (
                <Button
                  variant="ghost-muted"
                  size="icon-sm"
                  aria-label={motion ? gt`Pause motion` : gt`Resume motion`}
                  title={motion ? gt`Pause motion` : gt`Resume motion`}
                  onClick={() => setMotion(!motion)}
                >
                  {motion ? <PauseIcon aria-hidden /> : <PlayIcon aria-hidden />}
                </Button>
              )}
            </div>
            {talking && (
              <Button
                size="compact"
                variant="ghost-muted"
                onClick={() => {
                  if (beside) closeBeside();
                  expand(!chatOnly);
                }}
              >
                {chatOnly ? gt`Show room` : gt`Expand chat`}
              </Button>
            )}
          </div>
          {talking && (
            <div data-studio-thread="">
              <StudioTimeline
                environmentId={environmentId}
                projectId={projectId}
                roles={roles.team?.roles ?? active}
                posts={posts}
                pullRequests={pullRequests}
                onCompose={compose}
                onSelect={choose}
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
                running={running}
                prefill={prefill}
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
          covers={covers}
          browse={browse}
          compose={compose}
          onOpenThread={openThread}
          onClose={closeBeside}
        />
      )}
      {editor.dialog}
    </div>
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
  openThread: OpenStudioThread;
  onFocus: () => void;
  message: () => void;
}) {
  const gt = useGT();
  const { role, status, attention } = desk;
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
              plain(post.reply || post.error || post.text, postDesigns(posts)).slice(0, 1200),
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
          <Button size="sm" onClick={() => openThread(attention.threadId)}>
            {reason.action}
            <ArrowRightIcon aria-hidden />
          </Button>
        )}
        {!(reason?.action && attention?.threadId === role.primaryThreadId) && (
          <Button
            size="sm"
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
            size="sm"
            variant="outline"
            aria-busy={review.reviewing}
            onClick={() => void review.review()}
          >
            {gt`Mark reviewed`}
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          onClick={message}
          disabled={disabled}
        >{gt`Message`}</Button>
      </div>
    </div>
  );
}
