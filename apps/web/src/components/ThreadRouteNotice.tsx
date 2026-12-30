import { currentRoleChat } from "@t3tools/client-runtime/state/role-cards";
import type { ProjectId, ScopedThreadRef } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  ArchiveIcon,
  CircleAlertIcon,
  CloudOffIcon,
  LinkIcon,
  MessageSquareIcon,
  MessageSquareOffIcon,
  RotateCcwIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { useProjectShells } from "./roles/useRoleChats";
import { useRoles } from "./roles/useRoles";
import { Button } from "./ui/button";

export type ThreadRouteNoticeKind =
  /** The link names a server this app has never connected to. */
  | { readonly kind: "unknown-server" }
  /** The server is known but not connected, and nothing of this conversation is saved here. */
  | { readonly kind: "offline"; readonly server: string }
  /** The server answered: the conversation was deleted or never existed. */
  | { readonly kind: "missing"; readonly server: string }
  | {
      readonly kind: "archived";
      readonly server: string;
      readonly threadRef: ScopedThreadRef;
      readonly projectId: ProjectId;
    }
  /** The server is connected but reading the conversation failed. */
  | {
      readonly kind: "failed";
      readonly server: string;
      readonly reason: string | null;
      readonly retry: () => void;
    };

/**
 * What a conversation link leads to when it cannot open, and where to go from there. It replaces an
 * empty pane, so every case names the cause and offers a way on.
 */
export function ThreadRouteNotice(props: { notice: ThreadRouteNoticeKind }) {
  const gt = useGT();
  const { notice } = props;
  let icon: ReactNode;
  let title: string;
  let body: string;
  let reason: string | null = null;
  let action: ReactNode = null;
  switch (notice.kind) {
    case "unknown-server":
      icon = <LinkIcon />;
      title = gt`This link is for a server you have not added`;
      body = gt`The conversation lives on another server. Add that server in Connections, then open the link again.`;
      action = (
        <Button size="sm" variant="outline" render={<Link to="/settings/connections" />}>
          {gt`Open Connections`}
        </Button>
      );
      break;
    case "offline":
      icon = <CloudOffIcon />;
      title = gt`${{ server: notice.server }} is not connected`;
      body = gt`This conversation opens as soon as the server connects. Nothing from it is saved on this device yet.`;
      action = (
        <Button size="sm" variant="outline" render={<Link to="/settings/connections" />}>
          {gt`Check the connection`}
        </Button>
      );
      break;
    case "archived":
      return <ArchivedNotice threadRef={notice.threadRef} projectId={notice.projectId} />;
    case "failed":
      icon = <CircleAlertIcon />;
      title = gt`This conversation could not be loaded`;
      body = gt`${{ server: notice.server }} is connected but did not return this conversation. Try again; the app also keeps retrying on its own.`;
      reason = notice.reason;
      action = (
        <Button size="sm" variant="outline" onClick={notice.retry}>
          <RotateCcwIcon aria-hidden />
          {gt`Try again`}
        </Button>
      );
      break;
    case "missing":
      icon = <MessageSquareOffIcon />;
      title = gt`This conversation is no longer available`;
      body = gt`${{ server: notice.server }} has no conversation at this link. It may have been deleted.`;
      break;
  }
  return <NoticeLayout icon={icon} title={title} body={body} reason={reason} action={action} />;
}

/** An archived chat of a role also leads to the chat the role uses now, which Back can't reach. */
function ArchivedNotice({
  threadRef,
  projectId,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
}) {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  const roles = useRoles({ environmentId, projectId, threadId });
  const shells = useProjectShells(environmentId, projectId);
  const { role, team } = roles;
  const current = role && team && currentRoleChat(team, role.id, shells);
  return (
    <NoticeLayout
      icon={<ArchiveIcon />}
      title={gt`This conversation is archived`}
      body={
        role
          ? gt`It belongs to ${{ role: role.name }}. Restore it from Archived conversations to open it here again.`
          : gt`Restore it from Archived conversations to open it here again.`
      }
      action={
        <>
          {role && current && current !== threadId && (
            <Button size="sm" onClick={() => void roles.visit(role.id, current)}>
              <MessageSquareIcon aria-hidden />
              {gt`Go to the role's chat`}
            </Button>
          )}
          <Button size="sm" variant="outline" render={<Link to="/settings/archived" />}>
            {gt`Open archived conversations`}
          </Button>
        </>
      }
    />
  );
}

function NoticeLayout({
  icon,
  title,
  body,
  reason,
  action,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly body: string;
  readonly reason?: string | null;
  readonly action: ReactNode;
}) {
  const gt = useGT();
  return (
    <section className="mh-route-notice" role="status" aria-live="polite">
      <span className="mh-route-notice-mark" aria-hidden>
        {icon}
      </span>
      <h1>{title}</h1>
      <p className="wrap-anywhere">{body}</p>
      {reason ? <p>{reason}</p> : null}
      <div className="mh-route-notice-actions">
        {action}
        <Button size="sm" variant={action ? "ghost" : "outline"} render={<Link to="/" />}>
          {gt`Go to conversations`}
        </Button>
      </div>
    </section>
  );
}
