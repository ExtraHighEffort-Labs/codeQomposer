import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ArrowUpRight, ChevronRight, Inbox, PanelRightClose, X } from "lucide-react";
import { useRef, useState } from "react";
import { useClientSettings } from "../../hooks/useSettings";
import { useQuietThreadProjection, useQuietThreadShells } from "../../state/entities";
import { useEnvironmentIdentities } from "../../state/environments";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import { formatShortTimestamp } from "../../timestampFormat";
import { openWorkTarget } from "../project/openWorkTarget";
import { inbox } from "../sidebar/conversationNavigatorState";
import { useInboxReminders } from "../sidebar/InboxReminders";
import { Dialog } from "../ui/dialog";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { RequestGlyph } from "./RequestFrame";
import {
  privateRequestKind,
  requestSelection,
  requestTrayRows,
  type HandledRequest,
  type RequestRow,
} from "./RequestTray.logic";

export type { HandledRequest } from "./RequestTray.logic";

type Progress = { current: number; total: number; reviewing: boolean; async: boolean };
interface TrayOptions {
  threadRef: ScopedThreadRef | null;
  enabled: boolean;
  inline: boolean;
  activeRun?: boolean;
  handled?: readonly HandledRequest[] | undefined;
  progress?: Progress | undefined;
}

function revealCurrentRow(node: HTMLButtonElement | null) {
  node?.scrollIntoView({ block: "nearest" });
}

function RequestList({
  rows,
  current,
  progress,
  reminders,
  choose,
  openInbox,
}: {
  rows: ReturnType<typeof requestTrayRows>;
  current: RequestRow | undefined;
  progress: Progress | undefined;
  reminders: ReturnType<typeof useInboxReminders>;
  choose: (row: RequestRow) => void;
  openInbox: (source: HTMLButtonElement) => void;
}) {
  const gt = useGT();
  const hosts = new Map(useEnvironmentIdentities().map((env) => [env.environmentId, env.label]));
  const format = useClientSettings((settings) => settings.timestampFormat);
  const labels = {
    approval: gt`Approval`,
    question: gt`Question`,
    async: gt`Async question`,
    child: gt`Child approval`,
    secret: gt`Private value`,
    link: gt`Machine link`,
    private: gt`Private request`,
  };

  function group(list: RequestRow[], heading: string) {
    if (!list.length) return null;
    return (
      <section>
        <h3>
          {heading}
          <span>{list.length}</span>
        </h3>
        {list.map((row) => {
          const { thread, handledAt } = row;
          const active = row.key === current?.key;
          const kind = active
            ? current.kind === "question" && progress?.async
              ? "async"
              : current.kind
            : row.kind;
          const host = hosts.size > 1 && hosts.get(thread.environmentId);
          const status = reminders.until(row.key)
            ? gt`Snoozed`
            : row.childQuestion
              ? gt`Child question`
              : active && !handledAt && kind === "question" && progress?.reviewing
                ? gt`Review answers`
                : active && !handledAt && kind === "question" && progress && progress.total > 1
                  ? gt`Question ${{ current: progress.current }} of ${{ total: progress.total }}`
                  : labels[kind];
          return (
            <button
              className="rq-item"
              type="button"
              key={row.key}
              ref={active ? revealCurrentRow : undefined}
              aria-current={active || undefined}
              onClick={() => choose(row)}
            >
              <RequestGlyph kind={kind} done={!!handledAt} />
              <span className="rq-item-text">
                <strong dir="auto">{thread.title}</strong>
                <small>
                  {status}
                  {handledAt && (
                    <>
                      {" "}
                      · <time dateTime={handledAt}>{formatShortTimestamp(handledAt, format)}</time>
                    </>
                  )}
                  {host && (
                    <>
                      {" "}
                      · <bdi>{host}</bdi>
                    </>
                  )}
                </small>
              </span>
              {active ? (
                <span className="rq-here" />
              ) : (
                <ChevronRight className="rq-row-go" size={15} aria-hidden />
              )}
            </button>
          );
        })}
      </section>
    );
  }

  return (
    <>
      <div className="rq-items">
        {group(rows.waiting, gt`Waiting`)}
        {group(rows.done, gt`Handled`)}
      </div>
      <div className="rq-tray-bottom">
        <button type="button" onClick={(event) => openInbox(event.currentTarget)}>
          <Inbox size={16} aria-hidden />
          {gt`Open Inbox`}
          <ArrowUpRight size={14} aria-hidden />
        </button>
      </div>
    </>
  );
}

const noHistory: readonly HandledRequest[] = [];

export function useRequestTray({
  threadRef,
  inline,
  enabled,
  activeRun = false,
  handled = noHistory,
  progress,
}: TrayOptions) {
  const gt = useGT();
  const navigate = useNavigate();
  const threads = useQuietThreadShells();
  const reminders = useInboxReminders();
  const rows = enabled ? requestTrayRows(threads, handled) : { waiting: [], done: [] };
  const { current: selected, next } = requestSelection(rows, threadRef);
  const detail = useQuietThreadProjection(selected?.kind === "private" ? threadRef : null);
  const current: RequestRow | undefined =
    selected?.kind === "private"
      ? {
          ...selected,
          kind: privateRequestKind(
            selected.thread.source.pendingRuntimeRequest?.id,
            detail?.projection.turnItems,
          ),
        }
      : selected;
  const count = rows.waiting.length;
  const available = count > 0 || rows.done.length > 0;
  const opener = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const [modal, setModal] = useState(false);
  const showCurrent = !!current && !(activeRun && current.handledAt);
  const visible = available && (inline ? (expanded ?? showCurrent) : modal);
  if (modal && (inline || !available)) setModal(false);

  function toggle() {
    if (inline) {
      setExpanded(!visible);
      requestAnimationFrame(() => (visible ? opener : panel).current?.focus());
    } else setModal(!visible);
  }
  function choose(row: RequestRow) {
    setModal(false);
    if (reminders.until(row.key)) reminders.set(row.key, null);
    void openWorkTarget(row.thread, (ref) => {
      useThreadSelectionStore.getState().clearSelection();
      return navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
    });
  }
  function openNext() {
    if (next) choose(next);
    else if (!visible) toggle();
    else panel.current?.focus();
  }
  function openInbox(source: HTMLButtonElement) {
    setModal(false);
    inbox.openWithPayload(opener.current ?? source);
  }
  const label = gt`Requests in chat`;
  const waiting = count > 0 ? gt`${{ count }} waiting` : gt`Handled`;
  const trigger = available ? (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            ref={opener}
            className="rq-toggle"
            aria-label={label}
            aria-description={waiting}
            aria-expanded={visible}
            aria-haspopup={inline ? undefined : "dialog"}
            onClick={toggle}
          />
        }
      >
        <Inbox size={16} aria-hidden />
        {count > 0 && <b>{count}</b>}
      </TooltipTrigger>
      <TooltipPopup side="bottom">
        {label} · {waiting}
      </TooltipPopup>
    </Tooltip>
  ) : null;
  const list = (
    <RequestList
      rows={rows}
      current={current}
      progress={progress}
      reminders={reminders}
      choose={choose}
      openInbox={openInbox}
    />
  );
  const tray = !available ? null : inline ? (
    visible ? (
      <aside ref={panel} tabIndex={-1} className="rq-tray" aria-label={label}>
        <div className="rq-tray-top">
          <h2>{gt`Requests`}</h2>
          <button type="button" aria-label={gt`Hide requests`} onClick={toggle}>
            <PanelRightClose size={16} aria-hidden />
          </button>
        </div>
        {list}
      </aside>
    ) : null
  ) : (
    <Dialog open={visible} onOpenChange={setModal}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop className="ib-modal-backdrop" />
        <DialogPrimitive.Viewport className="ib-modal-viewport">
          <DialogPrimitive.Popup
            data-slot="dialog-popup"
            className="cq-mail ib-modal rq-queue"
            finalFocus={() => (inbox.isOpen ? false : opener.current)}
          >
            <div className="rq-tray-top">
              <div>
                <DialogPrimitive.Description render={<small />}>
                  {gt`Choose a conversation`}
                </DialogPrimitive.Description>
                <DialogPrimitive.Title>{gt`Requests`}</DialogPrimitive.Title>
              </div>
              <DialogPrimitive.Close aria-label={gt`Close`}>
                <X size={18} aria-hidden />
              </DialogPrimitive.Close>
            </div>
            {list}
          </DialogPrimitive.Popup>
        </DialogPrimitive.Viewport>
      </DialogPrimitive.Portal>
    </Dialog>
  );
  return { current, count, visible, trigger, tray, openNext, toggle };
}
