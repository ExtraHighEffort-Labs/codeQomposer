import { useGT, useMessages } from "gt-react";
import {
  AlarmClockPlus,
  ArrowDownWideNarrow,
  Check,
  Clock3,
  Ellipsis,
  History,
  Inbox,
  Keyboard,
  Maximize,
  Minimize,
  Moon,
  PanelLeft,
  Search,
  Settings2,
  SquarePen,
  Sun,
  X,
  type LucideIcon,
} from "lucide-react";
import { useState, useSyncExternalStore, type ComponentProps } from "react";
import { openCommandPalette } from "../../commandPaletteBus";
import { useClientSettings } from "../../hooks/useSettings";
import { useTheme } from "../../hooks/useTheme";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { notifyThemeSaveFailure } from "../CommandPaletteThemeItems";
import { HarnessMark } from "../HarnessMark";
import { Dialog, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";
import { useSidebar } from "../ui/sidebar";
import { inbox } from "./conversationNavigatorState";
import { reminderTime, type ReminderTime } from "./InboxReminders.logic";
import type { InboxView } from "./InboxReturn";
import { useSidebarDestinations } from "./useSidebarDestinations";

export function InboxButton({
  icon: Icon,
  label,
  size = 17,
  children,
  ...props
}: ComponentProps<"button"> & { icon: LucideIcon; label: string; size?: number }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={<button type="button" aria-label={label} className="ib-ic" {...props} />}
      >
        <Icon size={size} aria-hidden />
        {children}
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

export function useInboxControls() {
  const gt = useGT();
  const m = useMessages();
  const { setOpen, setOpenMobile, isMobile } = useSidebar();
  const { openSettings } = useSidebarDestinations();
  const { resolvedTheme, setAppearanceMode } = useTheme();
  const [help, setHelp] = useState(false);
  const dark = resolvedTheme === "dark";
  return {
    help,
    setHelp,
    themeLabel: dark ? gt`Light mode` : gt`Dark mode`,
    themeIcon: dark ? Sun : Moon,
    toggleTheme() {
      if (!setAppearanceMode(dark ? "light" : "dark")) notifyThemeSaveFailure(m);
    },
    conversations() {
      inbox.close();
      if (isMobile) setOpenMobile(true);
      else setOpen(true);
    },
    compose() {
      inbox.close();
      setOpenMobile(false);
      openCommandPalette({ open: "new-thread-in" });
    },
    settings() {
      inbox.close();
      openSettings();
    },
  };
}

type Actions = ReturnType<typeof useInboxControls>;
type Views = {
  view: InboxView;
  counts: Record<InboxView, number>;
  change: (view: InboxView) => void;
};
const folders = [
  ["inbox", Inbox],
  ["snoozed", Clock3],
  ["history", History],
] as const;

export function useInboxTitles() {
  const gt = useGT();
  return { inbox: gt`Inbox`, snoozed: gt`Snoozed`, history: gt`History` };
}

export function InboxRail({
  actions,
  view,
  change,
  counts,
  search,
}: { actions: Actions; search: () => void } & Views) {
  const gt = useGT();
  const titles = useInboxTitles();
  return (
    <nav className="ib-rail" aria-label={gt`Workspace`}>
      <button
        type="button"
        aria-label={gt`Close inbox`}
        onClick={() => inbox.close()}
        className="ib-logo"
      >
        <HarnessMark className="size-10" />
      </button>
      <InboxButton
        label={gt`Conversations`}
        icon={PanelLeft}
        size={20}
        onClick={actions.conversations}
      />
      <InboxButton
        label={gt`New conversation`}
        icon={SquarePen}
        size={19}
        onClick={actions.compose}
      />
      <InboxButton label={gt`Search inbox`} icon={Search} size={20} onClick={search} />
      {folders.map(([key, icon]) => (
        <InboxButton
          key={key}
          label={titles[key]}
          icon={icon}
          size={key === "snoozed" ? 19 : 20}
          aria-pressed={view === key}
          onClick={() => change(key)}
        >
          {key === "inbox" && counts.inbox > 0 && <span className="ib-badge">{counts.inbox}</span>}
        </InboxButton>
      ))}
      <div className="ib-spacer" />
      <InboxButton
        icon={Keyboard}
        label={gt`Keyboard shortcuts`}
        onClick={() => actions.setHelp(true)}
      />
      <InboxButton
        icon={actions.themeIcon}
        label={actions.themeLabel}
        size={19}
        onClick={actions.toggleTheme}
      />
      <InboxButton icon={Settings2} label={gt`Settings`} size={19} onClick={actions.settings} />
    </nav>
  );
}

function subscribeFullscreen(update: () => void) {
  document.addEventListener("fullscreenchange", update);
  return () => document.removeEventListener("fullscreenchange", update);
}

function FullscreenButton() {
  const gt = useGT();
  const full = useSyncExternalStore(
    subscribeFullscreen,
    () => !!document.fullscreenElement,
    () => false,
  );
  const [failed, setFailed] = useState(false);
  if (!document.fullscreenEnabled) return null;
  return (
    <>
      <InboxButton
        icon={full ? Minimize : Maximize}
        label={full ? gt`Exit full screen` : gt`Full screen`}
        onClick={() => {
          setFailed(false);
          void (
            full ? document.exitFullscreen() : document.documentElement.requestFullscreen()
          ).catch(() => setFailed(true));
        }}
      />
      {failed && (
        <span className="ib-full-error" role="alert">
          {gt`Full screen is unavailable.`}
        </span>
      )}
    </>
  );
}

export function InboxMenu({
  view,
  change,
  counts,
  actions,
  oldest,
  sort,
}: Views & { actions: Actions; oldest: boolean; sort: () => void }) {
  const gt = useGT();
  const titles = useInboxTitles();
  return (
    <div className="ib-switches">
      <InboxButton
        className="ib-ic ib-small-only"
        icon={actions.themeIcon}
        label={actions.themeLabel}
        onClick={actions.toggleTheme}
      />
      <FullscreenButton />
      <Menu>
        <MenuTrigger
          render={<button className="ib-ic" aria-label={gt`Inbox menu`} type="button" />}
        >
          <Ellipsis size={19} aria-hidden />
        </MenuTrigger>
        <MenuPopup align="end" width="content">
          <MenuItem onClick={actions.conversations}>
            <PanelLeft />
            {gt`Conversations`}
          </MenuItem>
          <MenuItem onClick={actions.compose}>
            <SquarePen />
            {gt`New conversation`}
          </MenuItem>
          <MenuSeparator />
          {folders.map(([key, Icon]) => (
            <MenuItem key={key} onClick={() => change(key)}>
              <Icon />
              {titles[key]} · {counts[key]}
              {key === view && <Check className="ml-auto" />}
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuItem onClick={sort}>
            <ArrowDownWideNarrow />
            {oldest ? gt`Newest first` : gt`Oldest first`}
          </MenuItem>
          <MenuItem onClick={() => actions.setHelp(true)}>
            <Keyboard />
            {gt`Keyboard shortcuts`}
          </MenuItem>
          <MenuItem onClick={actions.settings}>
            <Settings2 />
            {gt`Settings`}
          </MenuItem>
          <MenuItem onClick={() => inbox.close()}>
            <X />
            {gt`Close inbox`}
          </MenuItem>
        </MenuPopup>
      </Menu>
    </div>
  );
}

export function InboxShortcuts({ actions }: { actions: Actions }) {
  const gt = useGT();
  const keys = [
    [gt`Move between requests`, "← →"],
    [gt`Snooze request`, "S"],
    [gt`Filter`, "F"],
    [gt`Open selected request`, "Enter"],
    [gt`Open chat for an approval or stopped run`, "C"],
    [gt`Retry setup or reconnect`, "R"],
    [gt`Search inbox`, "/"],
    [gt`Send a drafted answer`, "Ctrl / ⌘ + Enter"],
    [gt`Go back or clear search`, "Esc"],
    [gt`Keyboard shortcuts`, "?"],
  ];
  return (
    <Dialog open={actions.help} onOpenChange={actions.setHelp}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{gt`Keyboard shortcuts`}</DialogTitle>
        </DialogHeader>
        <dl className="ib-keys">
          {keys.map(([label, key]) => (
            <div key={key}>
              <dt>{label}</dt>
              <dd>
                <kbd>{key}</kbd>
              </dd>
            </div>
          ))}
        </dl>
      </DialogPopup>
    </Dialog>
  );
}

export function InboxSnooze({
  snooze,
  showLabel,
}: {
  snooze: (until: string) => void;
  showLabel?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const format = useClientSettings((s) => s.timestampFormat);
  const [now, setNow] = useState<Date | null>(null);
  const choices: [ReminderTime, string][] = [
    ["quarter", gt`In 15 minutes`],
    ["hour", gt`In an hour`],
    ["morning", gt`Tomorrow at 9 AM`],
  ];
  return (
    <Menu
      onOpenChange={(open) => {
        if (open) setNow(new Date());
      }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <button
                  type="button"
                  aria-label={gt`Snooze request`}
                  data-inbox-snooze=""
                  className="ib-ic"
                />
              }
            />
          }
        >
          <AlarmClockPlus size={17} aria-hidden />
          {showLabel && <span>{gt`Snooze`}</span>}
        </TooltipTrigger>
        <TooltipPopup>{gt`Snooze request`}</TooltipPopup>
      </Tooltip>
      <MenuPopup width="content" align="end">
        <div className="px-2 py-1 text-xs font-semibold text-muted-foreground">
          {gt`Remind me on this device`}
        </div>
        {choices.map(([when, label]) => (
          <MenuItem key={when} onClick={() => snooze(reminderTime(when, new Date()))}>
            {label}
            {now && (
              <span className="ml-auto ps-4 text-xs text-muted-foreground">
                {formatUpcomingTimestamp(
                  reminderTime(when, now),
                  format,
                  now.getTime(),
                  undefined,
                  m,
                )}
              </span>
            )}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}
