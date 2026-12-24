import { useGT } from "gt-react";
import { Ellipsis } from "lucide-react";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import type { AlmanacProps, AlmanacTask } from "./AlmanacTypes";

export function AutomationMenu({
  row,
  page,
  remove,
  list = false,
}: {
  row: AlmanacTask;
  page: Pick<AlmanacProps, "open" | "busy" | "refresh" | "onAdvanced" | "onRun" | "onToggle">;
  remove: () => void;
  list?: boolean;
}) {
  const gt = useGT();
  const { open, busy, refresh, onAdvanced, onRun, onToggle } = page;
  return (
    <Menu>
      <MenuTrigger
        data-alm-more=""
        aria-label={list ? gt`Actions for ${{ title: row.task.title }}` : gt`Automation actions`}
      >
        <Ellipsis size={16} />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem onClick={() => open(row, "overview")}>{gt`Overview`}</MenuItem>
        {row.task.schedule.type === "webhook" && (
          <MenuItem disabled={!row.canEdit} onClick={() => open(row, "webhook")}>
            {gt`Recent requests`}
          </MenuItem>
        )}
        <MenuItem onClick={() => open(row, "runs")}>{gt`Run history`}</MenuItem>
        <MenuItem onClick={() => open(row, "inbox")}>{gt`Inbox`}</MenuItem>
        <MenuItem onClick={refresh}>{gt`Refresh`}</MenuItem>
        <MenuSeparator />
        {row.task.schedule.type === "fixed_time" && (
          <MenuItem disabled={busy || !row.canEdit} onClick={() => open(row, "schedule")}>
            {gt`Edit schedule`}
          </MenuItem>
        )}
        <MenuItem disabled={busy || !row.canEdit} onClick={() => onAdvanced(row)}>
          {gt`Edit automation`}
        </MenuItem>
        {row.task.schedule.type !== "webhook" && (
          <MenuItem disabled={busy || !row.canRun} onClick={() => onRun(row)}>
            {gt`Run now`}
          </MenuItem>
        )}
        <MenuItem
          disabled={
            busy || !row.canEdit || (!row.task.enabled && Boolean(row.task.blockedByPolicy))
          }
          onClick={() => onToggle(row)}
        >
          {row.task.enabled ? gt`Pause automation` : gt`Resume automation`}
        </MenuItem>
        <MenuItem disabled={busy || !row.canEdit} onClick={remove}>
          {gt`Delete automation`}
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

export type AutomationControls = Pick<
  AlmanacProps,
  "onNew" | "onAdvanced" | "onRun" | "onToggle" | "open" | "onThread" | "busy" | "refresh"
> & {
  back: () => void;
  remove: (row: AlmanacTask) => void;
};
