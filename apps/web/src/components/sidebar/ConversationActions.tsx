import { Dialog } from "@base-ui/react/dialog";
import type { ContextMenuItem } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowLeftIcon,
  ArrowUpIcon,
  ArrowDownIcon,
  ArrowDownUpIcon,
  AtSignIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  Clock3Icon,
  CopyIcon,
  FolderIcon,
  FolderPlusIcon,
  GaugeIcon,
  GitBranchIcon,
  HashIcon,
  LayoutDashboardIcon,
  ListFilterIcon,
  ListTreeIcon,
  MailOpenIcon,
  MessageCircleIcon,
  MessageSquareIcon,
  MonitorUpIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  RefreshCwIcon,
  SettingsIcon,
  SlidersHorizontalIcon,
  SquareArrowOutUpRightIcon,
  SquareMenuIcon,
  SquarePenIcon,
  TextSearchIcon,
  Trash2Icon,
  UngroupIcon,
  UserPlusIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useNativeTitlebarHeight } from "../../lib/windowControlsOverlay";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";

type Position = { x: number; y: number };
type Details = {
  title: string;
  subtitle?: string | undefined;
  icon?: ReactNode;
  kind: "thread" | "project" | "bulk" | "draft";
};

const icons: Record<string, LucideIcon> = {
  "project-overview": LayoutDashboardIcon,
  "project-settings": SettingsIcon,
  "workflow-settings": SlidersHorizontalIcon,
  workflow: SlidersHorizontalIcon,
  "new-thread": SquarePenIcon,
  "filter-by-project": ListFilterIcon,
  "new-thread-on-branch": GitBranchIcon,
  "turn-into-project": FolderPlusIcon,
  "regenerate-title": RefreshCwIcon,
  "mark-unread": MessageCircleIcon,
  "mark-read": MailOpenIcon,
  "share-guest": UserPlusIcon,
  "copy-path": FolderIcon,
  "copy-thread": MessageSquareIcon,
  "copy-branch": GitBranchIcon,
  "copy-thread-id": HashIcon,
  "thread-details": SquareMenuIcon,
  details: SquareMenuIcon,
  find: TextSearchIcon,
  pin: PinIcon,
  unpin: PinOffIcon,
  snooze: Clock3Icon,
  unsnooze: Clock3Icon,
  settle: CircleCheckIcon,
  unsettle: CircleCheckIcon,
  rename: PencilIcon,
  usage: GaugeIcon,
  copy: CopyIcon,
  mention: AtSignIcon,
  organize: ListTreeIcon,
  group: ListTreeIcon,
  groups: ListTreeIcon,
  ungroup: UngroupIcon,
  "hand-off": MonitorUpIcon,
  "continue-elsewhere": MonitorUpIcon,
  "move-workspace": FolderIcon,
  popout: SquareArrowOutUpRightIcon,
  order: ArrowDownUpIcon,
  "move-up": ArrowUpIcon,
  "move-down": ArrowDownIcon,
  archive: ArchiveIcon,
  restore: ArchiveRestoreIcon,
  delete: Trash2Icon,
  discard: Trash2Icon,
};

export function useConversationActions() {
  const [actionsDialog, setActionsDialog] = useState<ReactNode>(null);
  const cancel = useRef<(() => void) | null>(null);
  const serial = useRef(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pending menu requests must also settle when the sidebar unmounts
  useLayoutEffect(
    () => () => {
      cancel.current?.();
      cancel.current = null;
    },
    [],
  );

  function showActions<T extends string>(
    items: readonly ContextMenuItem<T>[],
    position: Position,
    details: Details,
  ): Promise<T | null> {
    cancel.current?.();
    if (items.length === 0) {
      cancel.current = null;
      setActionsDialog(null);
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      const dismiss = () => resolve(null);
      cancel.current = dismiss;
      const finish = (id: T | null) => {
        if (cancel.current !== dismiss) return;
        cancel.current = null;
        setActionsDialog(null);
        resolve(id);
      };
      setActionsDialog(
        <ActionPicker
          key={++serial.current}
          items={items}
          position={position}
          details={details}
          finish={finish}
        />,
      );
    });
  }
  return { showActions, actionsDialog };
}

function focusAction(popup: HTMLElement | null, id?: string) {
  const actions = popup?.querySelectorAll<HTMLElement>(
    "[data-cq-action]:not(:disabled,[data-disabled],[data-destructive],[aria-disabled=true])",
  );
  return (
    (id && actions ? [...actions].find((node) => node.dataset.cqAction === id) : null) ??
    actions?.[0] ??
    popup?.querySelector<HTMLElement>("button:not(:disabled)")
  );
}

function ActionPicker<T extends string>({
  items,
  position,
  details,
  finish,
}: {
  items: readonly ContextMenuItem<T>[];
  position: Position;
  details: Details;
  finish: (id: T | null) => void;
}) {
  const gt = useGT();
  const titlebar = useNativeTitlebarHeight();
  const popup = useRef<HTMLDivElement>(null);
  const [path, setPath] = useState<readonly ContextMenuItem<T>[]>([]);
  const parent = path.at(-1);
  const entries = parent?.children ?? items;
  const shortcuts = new Map([
    ["pin", gt`Pin`],
    ["unpin", gt`Unpin`],
    ["snooze", gt`Snooze`],
    ["unsnooze", gt`Wake`],
    ["settle", gt`Settle`],
    ["unsettle", gt`Unsettle`],
    ["mark-unread", gt`Unread`],
  ]);
  const quick =
    !parent && (details.kind === "thread" || details.kind === "bulk")
      ? [...shortcuts.keys()].flatMap((id) =>
          entries.filter((item) => item.id === id && !item.header),
        )
      : [];
  const options = entries.filter((item) => !quick.includes(item));
  const restore = useRef<string | null>(null);
  const back = () => {
    if (!parent) return;
    restore.current = parent.id;
    setPath(path.slice(0, -1));
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- return keyboard focus to the row that opened a subpage
  useLayoutEffect(() => {
    if (restore.current === null && !path.length) return;
    focusAction(popup.current, restore.current ?? undefined)?.focus();
    restore.current = null;
  }, [path]);

  const navigate = (event: KeyboardEvent<HTMLDivElement>) => {
    if (
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey
    )
      return;
    if (event.key === "ArrowLeft" && parent) {
      event.preventDefault();
      back();
    } else if (
      event.key === "ArrowRight" &&
      event.target instanceof HTMLElement &&
      event.target.hasAttribute("data-submenu")
    ) {
      event.preventDefault();
      event.target.click();
    } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const controls = [
        ...event.currentTarget.querySelectorAll<HTMLElement>(
          ":is(button,[role=switch]):not(:disabled,[data-disabled],[aria-disabled=true])",
        ),
      ];
      const at = controls.findIndex((node) => node === event.target);
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? controls.length - 1
            : (at + controls.length + (event.key === "ArrowDown" ? 1 : -1)) % controls.length;
      controls[next]?.focus();
    }
  };
  const renderItem = (item: ContextMenuItem<T>, compact: boolean) => {
    if (item.header)
      return (
        <h2 key={item.id} className="px-3 py-1.5 text-xs text-muted-foreground">
          {item.label}
        </h2>
      );
    const enabled = item.children?.find((child) => child.id === "auto-settle:enabled");
    const disabled = item.children?.find((child) => child.id === "auto-settle:disabled");
    if (item.id === "auto-settle" && enabled && disabled) {
      const target = enabled.checked ? disabled : enabled;
      return (
        <label className="cq-action-row" key={item.id}>
          <span className="flex-1">{gt`Allow auto-settle`}</span>
          <Switch
            data-cq-action={item.id}
            aria-label={gt`Allow auto-settle`}
            checked={!!enabled.checked}
            disabled={!!item.disabled || !!target.disabled}
            onCheckedChange={() => finish(target.id)}
          />
        </label>
      );
    }
    const Icon =
      item.id === "copy-path" && details.kind === "project"
        ? CopyIcon
        : item.id.startsWith("snooze:")
          ? Clock3Icon
          : (icons[item.id] ?? icons[item.icon ?? ""] ?? SquareMenuIcon);
    const sub = Boolean(item.children?.length);
    return (
      <button
        key={item.id}
        type="button"
        className={compact ? "cq-action-quick" : "cq-action-row"}
        data-cq-action={item.id}
        data-submenu={sub ? "" : undefined}
        data-destructive={item.destructive ? "" : undefined}
        aria-pressed={item.checked}
        aria-label={compact ? item.label : undefined}
        disabled={item.disabled || (item.children !== undefined && !sub)}
        onClick={() => (sub ? setPath([...path, item]) : finish(item.id))}
      >
        <Icon aria-hidden size={compact ? 17 : 16} strokeWidth={1.65} />
        {compact ? (
          shortcuts.get(item.id)
        ) : (
          <span className="grid min-w-0 flex-1 gap-0.5 wrap-anywhere">
            <span>{item.label}</span>
            {item.detail && (
              <small className="text-xs leading-snug font-normal text-muted-foreground">
                {item.detail}
              </small>
            )}
          </span>
        )}
        {!compact && sub && <ChevronRightIcon aria-hidden size={14} />}
        {item.checked && <CheckIcon size={16} aria-hidden />}
      </button>
    );
  };
  const subtitle = parent ? details.title : details.subtitle;
  return (
    <Dialog.Root
      open
      onOpenChange={(open, event) => {
        if (open) return;
        if (event.reason === "escape-key" && parent) {
          event.cancel();
          back();
        } else finish(null);
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="cq-action-backdrop" />
        <Dialog.Viewport
          className="cq-action-viewport"
          data-thread-selection-safe=""
          style={
            {
              "--action-left": `${position.x}px`,
              "--action-top": `${position.y}px`,
              "--action-titlebar": `${titlebar}px`,
            } as CSSProperties
          }
        >
          <Dialog.Popup
            ref={popup}
            data-slot="dialog-popup"
            data-kind={details.kind}
            className="cq-actions"
            initialFocus={() => focusAction(popup.current) ?? true}
            onKeyDown={navigate}
          >
            <header className="flex min-w-0 items-center gap-2.5 pt-2 pr-1.5 pb-3 pl-3">
              {parent ? (
                <Button size="icon-sm" variant="ghost-muted" aria-label={gt`Back`} onClick={back}>
                  <ArrowLeftIcon aria-hidden />
                </Button>
              ) : (
                details.icon
              )}
              <div className="grid min-w-0 flex-1 gap-0.5">
                <Dialog.Title className="cq-action-title">
                  {parent?.label ?? details.title}
                </Dialog.Title>
                {subtitle && (
                  <Dialog.Description className="truncate text-xs text-muted-foreground">
                    {subtitle}
                  </Dialog.Description>
                )}
              </div>
              <Dialog.Close
                aria-label={gt`Close`}
                render={<Button size="icon-sm" variant="ghost-muted" />}
              >
                <XIcon aria-hidden />
              </Dialog.Close>
            </header>
            <div className="cq-action-page" key={path.length}>
              {quick.length > 0 && (
                <div className="cq-action-strip">{quick.map((item) => renderItem(item, true))}</div>
              )}
              {options.map((item, index) => (
                <div key={item.id}>
                  {index > 0 && item.separatorBefore && (
                    <hr className="mx-1.5 my-1.5 border-border" />
                  )}
                  {renderItem(item, false)}
                </div>
              ))}
            </div>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
