import { useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { sidebarFolderRowId } from "./SidebarProjectFolderHeader";

interface ProjectNewChatProps {
  readonly group: SidebarProjectSnapshot;
  /** Has one identity for as long as the sidebar is mounted. */
  readonly onNewChat: (group: SidebarProjectSnapshot) => void;
}

function ProjectNewChat({ group, onNewChat }: ProjectNewChatProps) {
  const gt = useGT();
  return (
    <li data-thread-selection-safe="">
      <button
        type="button"
        data-sidebar-row={`new:${group.projectKey}`}
        data-sidebar-parent={sidebarFolderRowId(group.projectKey)}
        aria-description={group.displayName}
        className="flex min-h-7 w-full cursor-pointer items-center gap-2 rounded-lg px-2 text-start text-xs font-semibold text-(--cq-green) hover:bg-sidebar-row-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring pointer-coarse:min-h-11"
        onClick={() => onNewChat(group)}
      >
        <PlusIcon aria-hidden className="size-3.5 shrink-0" />
        {gt`New chat`}
      </button>
    </li>
  );
}

/**
 * Gives each project snapshot one element, so a render of the sidebar that leaves a project alone
 * also leaves its memoized card alone.
 */
export function useProjectNewChat(onNewChat: ProjectNewChatProps["onNewChat"]) {
  const [elementFor] = useState(() => {
    const elements = new WeakMap<SidebarProjectSnapshot, ReactNode>();
    return (group: SidebarProjectSnapshot) => {
      let element = elements.get(group);
      if (element === undefined) {
        element = <ProjectNewChat key="new-chat" group={group} onNewChat={onNewChat} />;
        elements.set(group, element);
      }
      return element;
    };
  });
  return elementFor;
}
