import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { KeybindingCommand, ProjectRole, ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { CornerLeftUpIcon } from "lucide-react";
import { useRef, useState, type ComponentProps, type MouseEvent } from "react";

import { useThreadActionMenu } from "~/hooks/useThreadActionMenu";
import { shortcutLabelForCommand } from "~/keybindings";
import { observeResize } from "~/lib/observeResize";
import { useFeatures } from "~/state/features";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { textDirection } from "~/textDirection";
import { ConversationProject, ThreadWorkContext, useProjectName } from "../chat/ChatHeader";
import {
  RoleChatMenuButton,
  useRoleChatMenu,
  type WorkspaceMenuActions,
} from "../chat/ChatHeaderMenu";
import { ChatHeaderPanes, type ChatHeaderPanesProps } from "../chat/ChatHeaderPanes";
import { ThreadTitleInput, ThreadTitleState, useThreadRename } from "../chat/ChatHeaderTitle";
import { GuestShareIndicator } from "../chat/GuestShareControls";
import { canShareWithGuestAtom } from "../chat/guestShareAvailability";
import { runtimeModeConfig } from "../chat/runtimeModeConfig";
import { WorkspaceIssueLinks } from "../issue/WorkspaceIssueLinks";
import { WorkspaceDrawerTrigger } from "../sidebar/WorkspaceDrawerTrigger";
import { StudioHome } from "../studio/StudioFocus";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { openRole } from "./openRole";
import { RoleAvatar } from "./RoleIdentity";
import { RoleMessageButton } from "./RoleMessageDialog";
import { useRoles } from "./useRoles";
import "./RoleHeader.css";

/** Narrower than this, the panes move behind one button. Their popover is outside the CSS container. */
const COMPACT_WIDTH_PX = 660;

function RoleName({
  threadRef,
  role,
  details,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly role: ProjectRole;
  readonly details: string;
}) {
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      label={
        <>
          <bdi>{role.name}</bdi> · {details}
        </>
      }
      render={
        <Button
          size="compact"
          variant="ghost"
          className="min-w-0 shrink"
          // Its name changes with the role, so the panel sheet finds it by id to return focus.
          id={`role-badge-${scopedThreadKey(threadRef)}`}
          aria-label={gt`Role: ${{ role: role.name }}. ${{ details }}. Open role card`}
          onClick={({ currentTarget }) => {
            // Safari leaves a clicked button unfocused.
            currentTarget.focus({ preventScroll: true });
            openRole(threadRef);
          }}
        />
      }
    >
      <RoleAvatar role={role} current />
      <span dir="auto" className="min-w-0 truncate text-sm font-semibold">
        @{role.name}
      </span>
    </SharedTooltipTrigger>
  );
}

/** Hands work to a teammate. The host takes handoffs from open chats only. */
function RoleHandOff({
  threadRef,
  role,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly role: ProjectRole;
}) {
  const { chatArchived } = useRoles({ ...threadRef, projectId: role.projectId });
  return chatArchived || role.archived ? null : (
    <RoleMessageButton threadRef={threadRef} projectId={role.projectId} inHeader />
  );
}

interface RoleChatHeaderProps extends WorkspaceMenuActions {
  readonly threadRef: ScopedThreadRef;
  /** Null while the chat's team loads. */
  readonly role: ProjectRole | null;
  readonly project: EnvironmentProject | null;
  readonly title: string;
  /** The chat still has the name it started with. */
  readonly provisionalTitle: boolean;
  readonly linkOrigin: string | null;
  /** The thread this one came from, and how. */
  readonly origin: { readonly description: string } | null;
  readonly onOpenOrigin: () => void;
  readonly work: ComponentProps<typeof ThreadWorkContext>;
  readonly panes: ChatHeaderPanesProps;
  /** Omitted in a pop-out, which holds one chat: it starts no others and has no Team chat to show. */
  readonly onNewThread?: (() => void) | undefined;
  readonly onFind?: ((threadRef: ScopedThreadRef) => void) | undefined;
}

/** The one line above a role's chat: the way back, who it is, where it works, and its panes. */
export function RoleChatHeader({
  threadRef,
  role,
  project,
  title,
  provisionalTitle,
  linkOrigin,
  origin,
  onOpenOrigin,
  work,
  panes,
  onNewThread,
  onFind,
  ...workspace
}: RoleChatHeaderProps) {
  const gt = useGT();
  const m = useMessages();
  const { studioRoom } = useFeatures(threadRef.environmentId);
  const projectName = useProjectName(project);
  const [compact, setCompact] = useState(true);
  const measure = (bar: HTMLDivElement | null) => {
    if (!bar) return;
    return observeResize(bar, ([entry]) => {
      if (entry) setCompact(entry.contentRect.width < COMPACT_WIDTH_PX);
    });
  };
  const moreRef = useRef<HTMLButtonElement>(null);
  const rename = useThreadRename({
    threadRef,
    enabled: true,
    title,
    returnFocusRef: moreRef,
  });
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const canShareWithGuest = useAtomValue(canShareWithGuestAtom(threadRef.environmentId));
  const { readMenu } = useThreadActionMenu({
    threadRef,
    projectCwd: project?.workspaceRoot ?? null,
    onStartRename: rename.start,
    onFind,
    canShareWithGuest,
  });
  const menu = useRoleChatMenu();
  const openMenuAtPointer = (event: MouseEvent<HTMLElement>) => {
    const { target, currentTarget } = event;
    // Popups opened from here bubble through React, and a link keeps its own menu.
    if (!(target instanceof Element) || !currentTarget.contains(target) || target.closest("a"))
      return;
    menu.openAt(event);
  };

  const permission = !role
    ? null
    : role.permissionMode === "read-only"
      ? gt({ context: "permission mode, agent cannot change files" })`Read-only`
      : m(runtimeModeConfig[role.permissionMode].label);
  const facts = [role?.archived ? gt`Archived` : null, permission].filter((fact) => fact !== null);
  const details = facts.join(" · ");
  const ownTitle = !role
    ? title
    : provisionalTitle
      ? gt`New chat`
      : title === role.name
        ? null
        : title;
  const teamChat = role && studioRoom && project && onNewThread;
  const branch = work.checkout?.branch ?? null;
  return (
    <div data-role-bar="" className="drag-region" ref={measure}>
      <WorkspaceDrawerTrigger />
      {teamChat ? (
        <StudioHome project={project} role={role} />
      ) : (
        role &&
        project && (
          <ConversationProject
            project={project}
            branch={branch}
            pullRequest={work.pullRequest}
            onNewThread={onNewThread}
          />
        )
      )}
      {rename.editing !== null ? (
        <div data-role-bar-identity="">
          <ThreadTitleInput initialTitle={rename.editing} rename={rename} />
        </div>
      ) : (
        <div data-role-bar-identity="" onContextMenu={openMenuAtPointer}>
          <div data-role-bar-name="">
            {origin && (
              <SharedTooltipTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={origin.description}
                    onClick={onOpenOrigin}
                  />
                }
                label={origin.description}
              >
                <CornerLeftUpIcon aria-hidden />
              </SharedTooltipTrigger>
            )}
            {role && <RoleName threadRef={threadRef} role={role} details={details} />}
            <h2
              className={ownTitle === null ? "sr-only" : "min-w-0 truncate text-sm font-medium"}
              dir={textDirection(ownTitle ?? title)}
            >
              {ownTitle ?? title}
            </h2>
            <ThreadTitleState threadRef={threadRef} linkOrigin={linkOrigin} />
          </div>
          <div data-role-bar-meta="">
            {teamChat && projectName && (
              <span data-role-bar-project="" className="truncate" dir="auto">
                {projectName}
              </span>
            )}
            <ThreadWorkContext {...work} />
            {/* The role button's name already says this. */}
            {facts.map((fact) => (
              <span key={fact} aria-hidden>
                {fact}
              </span>
            ))}
            <WorkspaceIssueLinks threadRef={threadRef} />
          </div>
        </div>
      )}
      <div data-role-bar-tools="">
        <GuestShareIndicator threadRef={threadRef} />
        {role && <RoleHandOff threadRef={threadRef} role={role} />}
        <ChatHeaderPanes {...panes} compact={compact} />
        <RoleChatMenuButton
          {...workspace}
          threadRef={threadRef}
          menu={menu}
          readMenu={() =>
            readMenu((command: KeybindingCommand) => shortcutLabelForCommand(keybindings, command))
          }
          onNewThread={onNewThread}
          triggerRef={moreRef}
        />
      </div>
    </div>
  );
}
