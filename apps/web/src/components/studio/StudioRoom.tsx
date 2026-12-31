import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  roleActivity,
  splitRoles,
  studioRoleActivity,
} from "@t3tools/client-runtime/state/role-cards";
import { atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  KnowledgeNote,
  ProjectId,
  ProjectRole,
  RoleTeam,
  StudioPost,
  StudioSendInput,
  ThreadId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import {
  ArrowRightIcon,
  MessageSquareIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useRightPanelStore } from "~/rightPanelStore";
import { useEnvironmentQuery } from "~/state/query";
import { roleEnvironment } from "~/state/roles";
import { useAtomCommand } from "~/state/use-atom-command";
import { markdownPlainText } from "../chat/timelineMinimapItems";
import { openDesignVersion } from "../preview/openDesign";
import { type RolesControl, useRoleEditor } from "../roles/RoleEditor";
import { RoleAvatar } from "../roles/RoleIdentity";
import { useRoleModel } from "../roles/useRoleModel";
import { useProjectShells } from "../roles/useRoleChats";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { StudioPending } from "./StudioActions";
import { StudioComposer } from "./StudioComposer";
import { StudioPropPeek, useStudioProps } from "./StudioProps";
import { StudioScene, type StudioDesk } from "./StudioScene";
import { StudioTimeline } from "./StudioTimeline";
import { postDesigns, useStudioText } from "./studioLinks";
import "./StudioRoom.css";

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
type Surface = "swarm" | "design" | "knowledge" | "diff";
type OpenThread = (threadId: ThreadId, surface?: Surface) => void;
type Prefill = { key: number; role?: ProjectRole; note?: KnowledgeNote };
const none: readonly StudioPost[] = [];
const isProp = (id: string | null) => id === ":swarm" || id === ":knowledge" || id === ":cat";

type RoomDesk = StudioDesk & { reviewThread: ThreadId | undefined };

function desksOf(
  team: RoleTeam | null,
  roles: readonly ProjectRole[],
  shells: ReturnType<typeof useProjectShells>,
  latest: Map<string, StudioPost>,
): RoomDesk[] {
  const bindings = team?.bindings ?? [];
  return roles.map((role) => {
    const post = latest.get(role.id);
    const personal = roleActivity(role, bindings, shells);
    const room = studioRoleActivity(role, bindings, shells);
    const reviewThread =
      room && (room.status === "needs-you" || room.pendingHandoffs > 0)
        ? room.threadId
        : post?.suggestions?.some((s) => s.status === "pending")
          ? post.threadId
          : undefined;
    const active = [personal.status, room?.status];
    const shell = shells.find((s) => s.id === role.primaryThreadId);
    const needs = role.unread > 0 || reviewThread !== undefined || personal.status === "needs-you";
    const working =
      active.includes("working") || post?.status === "pending" || post?.status === "working";
    const status = needs
      ? "needs-you"
      : working
        ? "working"
        : post?.status === "failed" || shell?.latestRun?.status === "failed"
          ? "failed"
          : post?.status === "completed" || shell?.latestRun?.status === "completed"
            ? "done"
            : "idle";
    const design = post?.designs?.at(-1);
    const badge =
      status === "needs-you" || status === "failed"
        ? undefined
        : design
          ? "D" + design.number
          : post?.specVersion
            ? "v" + post.specVersion
            : undefined;
    return { role, status, badge, reviewThread };
  });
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
  const shells = useProjectShells(environmentId, projectId);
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
  const latest = new Map(posts.map((p) => [p.roleId, p]));
  const desks = desksOf(roles.team, active, shells, latest);
  const selected = desks.find((d) => d.role.id === selection);
  const prop = isProp(selection) ? selection : null;
  const peek = !!(prop || selected);
  const data = useStudioProps({ environmentId, projectId, roles: active, posts });
  const last = posts.at(-1);
  const disabled = !canSend || !roles.canOperate || !ready;
  function openThread(threadId: ThreadId, surface?: Surface) {
    if (surface)
      useRightPanelStore
        .getState()
        .open(scopeThreadRef(environmentId, threadId), surface === "swarm" ? "tickets" : surface);
    void roles.jump(threadId);
  }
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
  function prefillComposer(value: Omit<Prefill, "key">) {
    fill((prev) => ({ ...value, key: (prev?.key ?? 0) + 1 }));
  }
  async function submit(input: StudioSendInput) {
    if (request.current || disabled || input.projectId !== projectId) return false;
    request.current = true;
    setFailure(null);
    const result = await send({ environmentId, input }).catch(() => null);
    request.current = false;
    if (!result) setFailure(gt`Couldn’t send to the team. Check your connection and retry.`);
    else if (result._tag === "Failure") setFailure(atomCommandFailureMessage(result, messages));
    return result?._tag === "Success";
  }
  const error = roles.error ?? query.error ?? failure;
  return (
    <div
      data-studio-room=""
      ref={root}
      data-motion={motion ? "on" : "off"}
      data-chat-expanded={expanded || undefined}
      data-history={posts.length > 0 || undefined}
    >
      <div data-studio-layout="">
        <div data-studio-room-actions="">
          <h1 className="sr-only">{gt`Studio Room`}</h1>
          {onNewChat && (
            <Button size="sm" variant="ghost-muted" onClick={onNewChat}>
              <MessageSquareIcon aria-hidden />
              {gt`New chat`}
            </Button>
          )}
          {roles.canManage && active.length > 0 && (
            <Button size="sm" variant="ghost-muted" onClick={() => editor.edit(null)}>
              <PlusIcon aria-hidden />
              {gt`New role`}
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
        {!expanded && (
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
                    environmentId={environmentId}
                    desk={selected}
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
          {posts.length > 0 && (
            <div data-studio-talk-title="">
              <h2>{gt`Team chat`}</h2>
              <Button size="compact" variant="ghost-muted" onClick={() => expand(!expanded)}>
                {expanded ? gt`Show room` : gt`Expand chat`}
              </Button>
            </div>
          )}
          {posts.length > 0 && (
            <div data-studio-thread="">
              <StudioTimeline
                environmentId={environmentId}
                projectId={projectId}
                roles={roles.team?.roles ?? active}
                posts={posts}
                onSelect={choose}
                onOpenThread={openThread}
                disabled={disabled}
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
                prefill={prefill}
                onSend={submit}
              />
            )
          )}
        </section>
      </div>
      {editor.dialog}
    </div>
  );
}

function DeskPeek({
  environmentId,
  desk,
  opening,
  posts,
  post,
  disabled,
  openThread,
  onFocus,
  message,
}: {
  environmentId: EnvironmentId;
  desk: RoomDesk;
  opening: boolean;
  posts: readonly StudioPost[];
  post: StudioPost | undefined;
  disabled: boolean;
  openThread: OpenThread;
  onFocus: () => void;
  message: () => void;
}) {
  const gt = useGT();
  const { role, status, reviewThread } = desk;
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
    idle: gt`Ready`,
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
      <div>
        <Badge>{activity[status]}</Badge>
      </div>
      {post && (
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
                  openThread(post.threadId);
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
            {reviewThread !== post.threadId && (
              <Button
                size="compact"
                variant="ghost-muted"
                onClick={() => openThread(post.threadId)}
              >
                {gt`View turn`}
              </Button>
            )}
          </div>
        </div>
      )}
      <div data-studio-desk-links="">
        {reviewThread && (
          <Button size="sm" onClick={() => openThread(reviewThread)}>
            {gt`Review in chat`}
          </Button>
        )}
        <Button
          size="sm"
          variant={reviewThread ? "outline" : "default"}
          disabled={opening}
          aria-busy={opening}
          onClick={onFocus}
        >
          {gt`Open chat`}
          <ArrowRightIcon aria-hidden />
        </Button>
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
