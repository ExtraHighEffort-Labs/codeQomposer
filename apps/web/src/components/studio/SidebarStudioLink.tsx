import { useAtomValue } from "@effect/atom-react";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { isPickableProjectMember } from "@t3tools/client-runtime/state/project-grouping";
import {
  isCheckoutOf,
  studioRoomStatus,
  studioRoomToOpen,
} from "@t3tools/client-runtime/state/studio-link";
import { useLocation, useNavigate, useParams } from "@tanstack/react-router";
import { part, plural, useGT } from "gt-react";
import { MessagesSquareIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { projectKeyToPath, type SidebarProjectSnapshot } from "~/sidebarProjectGrouping";
import { useQuietThreadShells } from "~/state/entities";
import { studioTeamsAtom } from "~/state/studioRooms";
import { projectCheckoutKey } from "../project/ProjectOverviewPage.logic";
import { Badge } from "../ui/badge";
import { useSidebar } from "../ui/sidebar";
import { useStudioView } from "./studioView";

/** A project's way into its team chat: one row, however many checkouts the project groups. */
export function SidebarStudioLink({
  group,
  rowId,
}: {
  readonly group: SidebarProjectSnapshot;
  /** The project's own row, which this one belongs to for arrow keys. */
  readonly rowId: string;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const { projectKey } = group;
  const path = projectKeyToPath(projectKey);
  const [view, setView] = useStudioView(projectKey);
  const members = group.memberProjects.filter(isPickableProjectMember);
  const keyOf = (member: (typeof members)[number]) =>
    scopedProjectKey(scopeProjectRef(member.environmentId, member.id));
  const teams = useAtomValue(studioTeamsAtom(members.map(keyOf).join("\n")));
  const shells = useQuietThreadShells();
  const onProjectPage = useParams({
    strict: false,
    select: (params) => params.projectKey === path,
  });
  // A hash opens one of the page's sections in place of the Room.
  const inSection = useLocation({ select: (location) => location.hash !== "" });
  const checkout = useLocation({
    select: ({ state: { projectOverview } }) =>
      projectOverview?.projectKey === projectKey ? projectOverview.checkout : undefined,
  });

  const rooms = members.flatMap((member) => {
    const team = teams.get(keyOf(member));
    if (team === undefined) return [];
    const own = shells.filter(
      (shell) => shell.environmentId === member.environmentId && shell.projectId === member.id,
    );
    return [{ member, ...studioRoomStatus(team, own) }];
  });
  if (rooms.length === 0) return null;

  // With several checkouts and none chosen, the project's page shows no Room.
  const current =
    onProjectPage && view === "room" && !inSection
      ? checkout !== undefined
        ? rooms.find(({ member }) => isCheckoutOf(checkout, member.physicalProjectKey))
        : members.length === 1
          ? rooms[0]
          : undefined
      : undefined;
  const waiting = rooms.some((room) => room.waiting > 0);
  const unread = rooms.reduce((count, room) => count + room.unread, 0);
  const unreadLabel = gt`${plural(
    { count: unread },
    {
      one: part`${{ count: unread }} unread handoff`,
      other: part`${{ count: unread }} unread handoffs`,
    },
  )}`;

  function openRoom() {
    const room = studioRoomToOpen(rooms, current);
    if (!room) return;
    if (isMobile) setOpenMobile(false);
    setView("room");
    void navigate({
      to: "/projects/$projectKey",
      params: { projectKey: path },
      state: { projectOverview: { projectKey, checkout: projectCheckoutKey(room.member) } },
    });
  }

  return (
    <li className="min-w-0 px-1.5 pt-1" data-thread-selection-safe="">
      <button
        type="button"
        data-sidebar-action-for={rowId}
        aria-current={current ? "page" : undefined}
        aria-description={group.displayName}
        className={cn(
          "relative flex min-h-7 w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg px-2 text-start text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring pointer-coarse:min-h-10",
          current && "bg-accent font-semibold text-foreground",
        )}
        onClick={openRoom}
      >
        {current && (
          <span
            aria-hidden
            className="absolute inset-y-1.5 start-0 w-0.5 rounded-full bg-primary"
          />
        )}
        <MessagesSquareIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{gt`Studio · Team chat`}</span>
        {waiting && (
          <Badge size="sm" variant="you">
            {gt({ context: "an agent waits for the user" })`Needs you`}
          </Badge>
        )}
        {unread > 0 && (
          <Badge size="sm">
            <span aria-hidden className="tabular-nums">
              {unread}
            </span>
            <span className="sr-only">{unreadLabel}</span>
          </Badge>
        )}
      </button>
    </li>
  );
}
