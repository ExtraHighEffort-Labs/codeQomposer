import {
  type EarlierRoleChat,
  earlierRoleChats,
  needsAttention,
} from "@t3tools/client-runtime/state/role-cards";
import type { ProjectRole, ScopedThreadRef } from "@t3tools/contracts";
import { part, plural, useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useId } from "react";

import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { RelativeTime } from "../RelativeTime";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import type { RolesControl } from "./RoleEditor";
import { useProjectShells, type useRoleChats } from "./useRoleChats";

export function EarlierChatMark({ chat }: { readonly chat: EarlierRoleChat }) {
  const gt = useGT();
  return (
    <>
      {chat.pendingHandoffs > 0 && (
        <Badge variant="you" size="sm">
          {gt`${plural(
            { count: chat.pendingHandoffs },
            {
              one: part`${{ count: chat.pendingHandoffs }} handoff to approve`,
              other: part`${{ count: chat.pendingHandoffs }} handoffs to approve`,
            },
          )}`}
        </Badge>
      )}
      {chat.status === "needs-you" && (
        <Badge variant="you" size="sm">
          {gt({ context: "an agent waits for the user" })`Needs you`}
        </Badge>
      )}
      {chat.status === "working" && (
        <Badge variant="run" size="sm">
          {gt({ context: "an agent is running" })`Working`}
        </Badge>
      )}
      {chat.unread > 0 && (
        <Badge size="sm">
          {gt`${plural(
            { count: chat.unread },
            {
              one: part`${{ count: chat.unread }} unread handoff`,
              other: part`${{ count: chat.unread }} unread handoffs`,
            },
          )}`}
        </Badge>
      )}
    </>
  );
}

export function RoleEarlierChats({
  role,
  roles,
  threadRef,
  onUse,
}: {
  readonly role: ProjectRole;
  readonly roles: RolesControl;
  readonly threadRef: ScopedThreadRef;
  readonly onUse: ReturnType<typeof useRoleChats>["restore"];
}) {
  const gt = useGT();
  const id = useId();
  const shells = useProjectShells(threadRef.environmentId, role.projectId);
  const chats = earlierRoleChats(role, roles.team?.bindings ?? [], shells, threadRef.threadId);
  if (chats.length === 0) return null;
  const waiting = chats.filter(needsAttention).length;
  // A 0.1.1 host can't change which chat is the role's own.
  const canUse = roles.canOperate && !role.archived && role.memoryPath !== undefined;
  return (
    <div className="min-w-0 rounded-lg border bg-card">
      <Collapsible>
        <CollapsibleTrigger className="group flex min-h-10 w-full min-w-0 items-center gap-2 rounded-lg px-3 py-2 text-start focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring pointer-coarse:min-h-11">
          <ChevronRightIcon
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground motion-chevron group-data-panel-open:rotate-90 rtl:-scale-x-100 rtl:group-data-panel-open:-rotate-90"
          />
          <span className="min-w-0 flex-1 font-medium">
            {gt`Earlier chats (${{ count: chats.length }})`}
          </span>
          {waiting > 0 && (
            <Badge variant="you" size="sm">
              {gt({
                context: "how many earlier chats need a look",
              })`${{ count: waiting }} to check`}
            </Badge>
          )}
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <ul role="list" className="grid max-h-80 grid-cols-1 overflow-y-auto border-t p-1.5">
            {chats.map((chat) => {
              const open = chat.threadId === threadRef.threadId;
              const titleId = `${id}-${chat.threadId}`;
              const title = (
                <span
                  id={titleId}
                  dir={textDirection(chat.title)}
                  className="block text-sm font-medium wrap-anywhere"
                >
                  {chat.title || gt`Untitled chat`}
                </span>
              );
              return (
                <li
                  key={chat.threadId}
                  className={cn("grid min-w-0 grid-cols-1 rounded-md p-1.5", open && "bg-accent")}
                >
                  {chat.archived ? (
                    title
                  ) : (
                    <button
                      type="button"
                      aria-current={open ? "true" : undefined}
                      className="min-w-0 cursor-pointer rounded-sm text-start hover:underline focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-11"
                      onClick={() => void roles.jump(chat.threadId)}
                    >
                      {title}
                    </button>
                  )}
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                    {chat.updatedAt && (
                      <span>
                        <RelativeTime timestamp={chat.updatedAt} />
                      </span>
                    )}
                    {chat.archived && (
                      <Badge variant="chip" size="sm">
                        {gt`Archived`}
                      </Badge>
                    )}
                    <EarlierChatMark chat={chat} />
                    {canUse && (
                      // The button's touch area is 44px tall and must not reach the title above it.
                      <div className="ms-auto flex items-center pointer-coarse:min-h-11">
                        <Button
                          size="compact"
                          variant="ghost-muted"
                          aria-describedby={titleId}
                          disabled={roles.busy}
                          onClick={() => void onUse(role, chat.threadId, role.primaryThreadId)}
                        >
                          {gt`Use as this role's chat`}
                        </Button>
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </CollapsiblePanel>
      </Collapsible>
    </div>
  );
}
