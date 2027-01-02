import { roleChatMenu } from "@t3tools/client-runtime/state/chat-header";
import type { ContextMenuItem, ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  ArchiveIcon,
  ClockIcon,
  CodeXml,
  Columns2Icon,
  EllipsisIcon,
  EllipsisVerticalIcon,
  FilesIcon,
  FolderIcon,
  HistoryIcon,
  InboxIcon,
  LayersIcon,
  LinkIcon,
  MonitorSmartphone,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  SearchIcon,
  SquareArrowDownLeftIcon,
  SquarePenIcon,
  TextSearchIcon,
  type LucideIcon,
} from "lucide-react";
import { Fragment, use, useState, type MouseEvent, type RefObject } from "react";

import type { useThreadActionMenu } from "~/hooks/useThreadActionMenu";
import { readThreadShell } from "../../state/entities";
import { PreviewVersionsContext } from "../preview/PreviewVersions";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { inbox, openConversationNavigator } from "../sidebar/conversationNavigatorState";
import { useWorkspaceNavigation } from "../sidebar/useWorkspaceNavigation";
import { openWorkspaceExplorer } from "../sidebar/WorkspaceExplorer";
import { THREAD_ACTION_SHORTCUTS, type ThreadActionMenuId } from "../threadActionMenu.logic";
import { Button } from "../ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuSeparator,
  MenuShortcut,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export interface WorkspaceMenuActions {
  readonly onAgents?: (() => void) | undefined;
  readonly onFiles?: (() => void) | undefined;
  readonly onChanges?: (() => void) | undefined;
  readonly onCompare?: (() => void) | undefined;
}

/** Everything the open chat's menu reaches in its workspace. An action left out is unavailable. */
export function WorkspaceMenuItems({
  threadRef,
  showVersions,
  triggerRef,
  onAgents,
  onFiles,
  onChanges,
  onCompare,
}: WorkspaceMenuActions & {
  readonly threadRef: ScopedThreadRef;
  /** False where the header has its own Versions button. */
  readonly showVersions: boolean;
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
}) {
  const gt = useGT();
  const go = useWorkspaceNavigation();
  const navigate = useNavigate();
  const versions = use(PreviewVersionsContext);
  const current = versions?.selected ?? versions?.byId.values().next().value;
  const openMachine = () => {
    const thread = readThreadShell(threadRef);
    void navigate({
      to: "/machines",
      search: thread
        ? {
            machine: threadRef.environmentId,
            view: "harbor",
            project: thread.projectId,
            thread: thread.id,
            tool: "files",
          }
        : { machine: threadRef.environmentId },
    });
  };
  return (
    <>
      {onAgents && <MenuItem onClick={onAgents}>{gt`Agents and past results`}</MenuItem>}
      {showVersions && versions && current && (
        <MenuItem
          onClick={() => {
            // History restores the active element on close. The menu item will have unmounted.
            triggerRef.current?.focus({ preventScroll: true });
            versions.showHistory(current);
          }}
        >
          <HistoryIcon aria-hidden />
          {gt`Versions (${{ count: versions.sites.get(current.siteKey)?.length ?? 0 }})`}
        </MenuItem>
      )}
      {onFiles && (
        <MenuItem onClick={onFiles}>
          <FilesIcon aria-hidden />
          {gt`Files`}
        </MenuItem>
      )}
      {onChanges && (
        <MenuItem onClick={onChanges}>
          <CodeXml aria-hidden />
          {gt`Changes`}
        </MenuItem>
      )}
      {onCompare && (
        <MenuItem onClick={onCompare}>
          <Columns2Icon aria-hidden />
          {gt`Compare models`}
        </MenuItem>
      )}
      <MenuItem onClick={openWorkspaceExplorer}>
        <SearchIcon aria-hidden />
        {gt`Explore workspace`}
      </MenuItem>
      <MenuItem onClick={openMachine}>
        <MonitorSmartphone aria-hidden />
        {gt`Machine workspace`}
      </MenuItem>
      <MenuItem onClick={() => go("pull", threadRef)}>
        <PullRequestGlyph.pullRequest aria-hidden />
        {gt`Pull requests`}
      </MenuItem>
    </>
  );
}

const ICONS: Partial<Record<ThreadActionMenuId, LucideIcon>> = {
  popout: SquareArrowDownLeftIcon,
  find: TextSearchIcon,
  pin: PinIcon,
  unpin: PinOffIcon,
  rename: PencilIcon,
  snooze: ClockIcon,
  unsnooze: ClockIcon,
  "copy-thread": LinkIcon,
  archive: ArchiveIcon,
};

type ThreadMenu = NonNullable<ReturnType<ReturnType<typeof useThreadActionMenu>["readMenu"]>>;

function ThreadMenuEntries({
  items,
  icons = false,
  run,
}: {
  readonly items: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>>;
  readonly icons?: boolean;
  readonly run: ThreadMenu["run"];
}) {
  return items.map((item) => {
    const Icon = icons ? ICONS[item.id] : undefined;
    const content = (
      <>
        {Icon && <Icon aria-hidden />}
        <span className="min-w-0 truncate" dir="auto">
          {item.label}
        </span>
      </>
    );
    const choose = () => void run(item.id);
    return (
      <Fragment key={item.id}>
        {item.separatorBefore && <MenuSeparator />}
        {item.children ? (
          <MenuSub>
            <MenuSubTrigger disabled={item.disabled || item.children.length === 0}>
              {content}
            </MenuSubTrigger>
            <MenuSubPopup>
              <ThreadMenuEntries items={item.children} run={run} />
            </MenuSubPopup>
          </MenuSub>
        ) : item.checked === undefined ? (
          <MenuItem
            disabled={item.disabled}
            variant={item.destructive ? "destructive" : "default"}
            onClick={choose}
          >
            {content}
            {item.detail &&
              (THREAD_ACTION_SHORTCUTS[item.id] ? (
                <MenuShortcut>{item.detail}</MenuShortcut>
              ) : (
                <MenuItemDetail>{item.detail}</MenuItemDetail>
              ))}
          </MenuItem>
        ) : (
          <MenuCheckboxItem
            checked={item.checked}
            closeOnClick
            disabled={item.disabled}
            onCheckedChange={choose}
          >
            {item.label}
          </MenuCheckboxItem>
        )}
      </Fragment>
    );
  });
}

interface RoleChatMenuProps extends WorkspaceMenuActions {
  readonly threadRef: ScopedThreadRef;
  readonly readMenu: () => ThreadMenu | null;
  /** Omitted in a pop-out, which starts no threads. */
  readonly onNewThread?: (() => void) | undefined;
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
}

// Mounted only while the menu is open, so it reads the thread's actions as of then.
function RoleChatMenuItems({ readMenu, onNewThread, ...workspace }: RoleChatMenuProps) {
  const gt = useGT();
  const [menu] = useState(readMenu);
  const thread = menu && roleChatMenu(menu.items);
  return (
    <>
      {thread && (
        <>
          <ThreadMenuEntries icons items={thread.everyday} run={menu.run} />
          <MenuSeparator />
        </>
      )}
      <MenuSub>
        <MenuSubTrigger>
          <FolderIcon aria-hidden />
          {gt`Workspace`}
        </MenuSubTrigger>
        <MenuSubPopup>
          <WorkspaceMenuItems {...workspace} showVersions />
          <MenuSeparator />
          <MenuItem onClick={openConversationNavigator}>
            <LayersIcon aria-hidden />
            {gt`Conversations`}
          </MenuItem>
          <MenuItem onClick={() => inbox.open(null)}>
            <InboxIcon aria-hidden />
            {gt`Inbox`}
          </MenuItem>
          {onNewThread && (
            <MenuItem onClick={onNewThread}>
              <SquarePenIcon aria-hidden />
              {gt`New thread`}
            </MenuItem>
          )}
        </MenuSubPopup>
      </MenuSub>
      {thread && thread.more.length > 0 && (
        <MenuSub>
          <MenuSubTrigger>
            <EllipsisIcon aria-hidden />
            {gt({ context: "submenu of less common thread actions" })`More`}
          </MenuSubTrigger>
          <MenuSubPopup>
            <ThreadMenuEntries items={thread.more} run={menu.run} />
          </MenuSubPopup>
        </MenuSub>
      )}
    </>
  );
}

interface MenuState {
  readonly open: boolean;
  /** Where a right click opened it; null under its button. Kept while the menu fades out. */
  readonly at: { readonly x: number; readonly y: number } | null;
}

/** One menu with two ways in: its button, and a right click on the chat's name. */
export function useRoleChatMenu() {
  const [state, setState] = useState<MenuState>({ open: false, at: null });
  return {
    state,
    onOpenChange: (open: boolean) =>
      setState((current) => (open ? { open, at: null } : { ...current, open })),
    openAt: (event: MouseEvent) => {
      event.preventDefault();
      setState({ open: true, at: { x: event.clientX, y: event.clientY } });
    },
  };
}

export function RoleChatMenuButton({
  menu,
  ...items
}: RoleChatMenuProps & { readonly menu: ReturnType<typeof useRoleChatMenu> }) {
  const gt = useGT();
  const label = gt`More actions`;
  const { open, at } = menu.state;
  return (
    <Menu open={open} onOpenChange={(next) => menu.onOpenChange(next)}>
      <SharedTooltipTrigger
        render={
          <MenuTrigger
            render={<Button ref={items.triggerRef} size="icon-sm" variant="ghost" />}
            aria-label={label}
          />
        }
        label={label}
      >
        <EllipsisVerticalIcon aria-hidden />
      </SharedTooltipTrigger>
      <MenuPopup
        align={at ? "start" : "end"}
        anchor={at ? { getBoundingClientRect: () => new DOMRect(at.x, at.y, 0, 0) } : undefined}
      >
        <RoleChatMenuItems {...items} />
      </MenuPopup>
    </Menu>
  );
}
