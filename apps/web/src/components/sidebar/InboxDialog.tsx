import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  ArrowLeft,
  ArrowRight,
  CheckCheck,
  CircleCheck,
  Clock3,
  History,
  Inbox,
  Keyboard,
  MailOpen,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useNativeTitlebarHeight } from "../../lib/windowControlsOverlay";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import { buildThreadRouteParams } from "../../threadRoutes";
import { openWorkTarget } from "../project/openWorkTarget";
import { Dialog, DialogPortal, DialogTitle } from "../ui/dialog";
import { useSidebar } from "../ui/sidebar";
import { inbox } from "./conversationNavigatorState";
import { InboxHarbor } from "./InboxArt";
import {
  InboxButton,
  InboxMenu,
  InboxRail,
  InboxShortcuts,
  InboxSnooze,
  useInboxControls,
  useInboxTitles,
} from "./InboxControls";
import { InboxConversation } from "./InboxConversation";
import { InboxDecisions, InboxSentContext } from "./InboxDecisions";
import { InboxDetail } from "./InboxDetail";
import { InboxFilters } from "./InboxFilters";
import { InboxHistoryDetail } from "./InboxHistory";
import { useInboxList } from "./InboxList";
import { InboxQueue } from "./InboxQueue";
import { InboxReceipt, useDepartedRequest } from "./InboxReceipt";
import { InboxReel } from "./InboxReel";
import { useInboxHandoff, type InboxView, type InboxPosition } from "./InboxReturn";
import { InboxSpotlight } from "./InboxSpotlight";
import { ListProblems } from "./SidebarAttentionBlock";

export function InboxDialog({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
  const surface = useRef<HTMLDivElement>(null);
  const handoff = useInboxHandoff();
  return (
    <InboxDecisions>
      <Dialog
        handle={inbox}
        onOpenChange={(open) => {
          if (!open) {
            handoff?.save(null);
          }
          onOpenChange(open);
        }}
      >
        {({ payload }) => (
          <DialogPortal>
            <DialogPrimitive.Viewport className="ib-viewport">
              <DialogPrimitive.Popup
                data-inbox=""
                data-slot="dialog-popup"
                className="cq-mail"
                ref={surface}
                initialFocus={() =>
                  surface.current?.querySelector<HTMLElement>(".ib-shell") ?? true
                }
                finalFocus={() =>
                  payload?.isConnected && !payload.closest("[inert]") ? payload : true
                }
              >
                <InboxContent
                  surface={surface}
                  restored={
                    payload?.hasAttribute("data-inbox-return")
                      ? handoff?.saved?.position
                      : undefined
                  }
                />
              </DialogPrimitive.Popup>
            </DialogPrimitive.Viewport>
          </DialogPortal>
        )}
      </Dialog>
    </InboxDecisions>
  );
}

export function NeedsYouPane({ onClose }: { onClose: () => void }) {
  const gt = useGT();
  const surface = useRef<HTMLDivElement>(null);
  return (
    <div
      role="region"
      aria-label={gt`Needs you`}
      className="cq-mail"
      data-ib-needs=""
      ref={surface}
    >
      <InboxContent surface={surface} onClose={onClose} />
    </div>
  );
}

const initial: InboxPosition = {
  view: "inbox",
  filter: "all",
  scope: "",
  machine: "",
  conversation: "",
  query: "",
  selected: null,
  index: 0,
  oldest: false,
  focus: false,
};

function focusContext(element: HTMLDivElement | null) {
  if (element)
    (element.querySelector<HTMLElement>("[data-inbox-context-focus]") ?? element).focus({
      preventScroll: true,
    });
}

function focusPane(element: HTMLDivElement | null) {
  element?.focus({ preventScroll: true });
}

function InboxContent({
  surface,
  restored,
  onClose,
}: {
  surface: RefObject<HTMLDivElement | null>;
  restored?: InboxPosition | undefined;
  onClose?: () => void;
}) {
  const pane = !!onClose;
  const [receipt, setReceipt] = useState<string | null>(null);
  const dismissReceipt = () => setReceipt(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel the timer when another decision arrives or the surface closes.
  useEffect(() => {
    if (!receipt) return;
    const timer = setTimeout(() => setReceipt(null), 5500);
    return () => clearTimeout(timer);
  }, [receipt]);
  const gt = useGT();
  const navigate = useNavigate();
  const { setOpenMobile } = useSidebar();

  const top = useNativeTitlebarHeight();
  const actions = useInboxControls();
  const handoff = useInboxHandoff();
  const titles = useInboxTitles();
  const [state, setState] = useState(restored ?? initial);
  const { view, query, selected } = state;
  const [searchOpen, setSearchOpen] = useState(!!query);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [contextKey, setContextKey] = useState<string | null>(null);
  const lastControl = useRef<HTMLElement | null>(null);
  const focusRow = useRef(false);
  const focusDetail = useRef(false);
  const search = useRef<HTMLInputElement>(null);
  const wantSearch = useRef(false);
  const list = useInboxList(state);
  const { rows, active, position, counts, reminders, problems, checking, history } = list;
  const confirmation = receipt ? history.find((row) => row.item.key === receipt) : null;
  const { closed, dismiss } = useDepartedRequest(list);
  const detail =
    !!active && (pane ? state.focus && active.key === selected : state.focus || view !== "inbox");
  const context = !!active && contextKey === active.key;
  const filtering = !!(
    state.scope ||
    state.machine ||
    state.conversation ||
    state.filter !== "all"
  );
  const title = titles[view];
  const canSnooze =
    !!active && view === "inbox" && active.decision !== "sent" && active.decision !== "sending";
  if (contextKey && !context) setContextKey(null);
  if ((active?.key ?? null) !== selected || position !== state.index) {
    setState({ ...state, selected: active?.key ?? null, index: position, focus: detail });
  }

  function reset(next: Partial<InboxPosition>) {
    setState({ ...state, selected: null, index: 0, focus: false, ...next });
  }
  function change(next: InboxView, key?: string) {
    if (pane && key) focusDetail.current = true;
    dismissReceipt();
    dismiss();
    setFiltersOpen(false);
    setSearchOpen(false);
    setContextKey(null);
    setState({
      ...initial,
      view: next,
      oldest: state.oldest,
      selected: key ?? null,
      focus: (!pane && next !== "inbox") || !!key,
    });
  }
  const views = { view, counts, change };
  function focusSearch() {
    if (search.current) search.current.focus();
    else {
      wantSearch.current = true;
      setSearchOpen(true);
    }
  }
  function select(index: number, read = detail) {
    const row = rows[index];
    if (!row) return;
    if (read && (pane || !detail || document.activeElement?.closest(".fi-stage"))) {
      focusDetail.current = true;
    }
    if (pane && !read) focusRow.current = true;
    setState({ ...state, index, selected: row.key, focus: read });
  }
  function backToList() {
    focusRow.current = true;
    setState({ ...state, focus: false });
  }
  function backToRequest() {
    setContextKey(null);
  }
  function showContext() {
    lastControl.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setContextKey(active?.key ?? null);
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restore focus only after the corresponding controls have been unhidden or remounted.
  useLayoutEffect(() => {
    if (context) return;
    const root = surface.current;
    if (focusDetail.current && detail) {
      focusDetail.current = false;
      const stage = root?.querySelector<HTMLElement>(".fi-stage");
      stage?.focus({ preventScroll: true });
      if (pane) stage?.scrollIntoView({ block: "start" });
    } else if (focusRow.current && selected) {
      focusRow.current = false;
      root
        ?.querySelector<HTMLElement>(`[data-inbox-row="${CSS.escape(selected)}"]`)
        ?.focus({ preventScroll: !pane });
    } else if (lastControl.current) {
      const trigger = lastControl.current;
      lastControl.current = null;
      (trigger.isConnected ? trigger : root?.querySelector<HTMLElement>(".ib-shell"))?.focus({
        preventScroll: true,
      });
    } else if (
      root?.isConnected &&
      (document.activeElement === document.body ||
        document.activeElement === root ||
        (active?.decision &&
          root.contains(document.activeElement) &&
          document.activeElement?.matches(":disabled")))
    ) {
      root.querySelector<HTMLElement>(detail ? ".fi-stage" : ".ib-shell")?.focus({
        preventScroll: true,
      });
    }
  }, [context, detail, selected, active?.decision, surface, pane]);

  function navigateThread(ref: ScopedThreadRef) {
    handoff?.save({ thread: ref, position: state });
    setOpenMobile(false);
    useThreadSelectionStore.getState().clearSelection();
    return navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
  }
  function open(keepPanel = false) {
    if (!active) return;
    const thread = active.item.conversation ?? active.item.thread;
    if (!pane) inbox.close();
    if (keepPanel) void navigateThread(scopeThreadRef(thread.environmentId, thread.id));
    else void openWorkTarget(thread, navigateThread);
  }

  const closedNotice =
    closed && view === "inbox" ? (
      <InboxReceipt
        request={closed}
        key={closed.key}
        dismiss={dismiss}
        openChat={() => {
          if (!pane) inbox.close();
          void openWorkTarget(
            { environmentId: closed.thread.environmentId, id: closed.thread.threadId },
            navigateThread,
          );
        }}
      />
    ) : null;
  const showEmptyFilter = filtering || !!query;
  const emptyTitle = showEmptyFilter
    ? gt`No matching work`
    : checking
      ? gt`Connecting…`
      : problems.length
        ? gt`No results found.`
        : view === "inbox"
          ? gt`You’re all caught up`
          : view === "history"
            ? gt`No decisions yet`
            : gt`Nothing snoozed`;
  const emptyInfo = showEmptyFilter
    ? gt`Try a different search or clear your filters.`
    : checking || problems.length
      ? null
      : view === "inbox"
        ? gt`There are no outstanding requests or stopped runs.`
        : view === "history"
          ? gt`Answers and approvals will appear here.`
          : gt`Requests you set aside will appear here.`;
  const EmptyIcon = showEmptyFilter ? Search : view === "inbox" ? CheckCheck : MailOpen;
  const sort = () => setState({ ...state, oldest: !state.oldest });
  const clear = () => reset({ scope: "", machine: "", conversation: "", filter: "all", query: "" });
  const searchField = (
    <div className="fi-search">
      <Search size={17} aria-hidden />
      <input
        aria-label={gt`Search inbox`}
        placeholder={gt`Search inbox…`}
        ref={(node) => {
          search.current = node;
          if (node && wantSearch.current) {
            wantSearch.current = false;
            node.focus();
          }
        }}
        value={query}
        onChange={(event) => reset({ query: event.currentTarget.value })}
      />
      {(!pane || query) && (
        <InboxButton
          icon={X}
          label={gt`Clear search`}
          onClick={() => {
            setSearchOpen(false);
            setState({ ...state, query: "" });
            if (pane) search.current?.focus();
          }}
        />
      )}
    </div>
  );
  const filters = (
    <InboxFilters
      state={state}
      count={rows.length}
      projects={list.projects}
      machines={list.machines}
      conversations={list.conversations}
      reset={reset}
      sort={sort}
      clear={clear}
      search={pane && searchField}
      folders={
        pane && (
          <>
            {(["inbox", "snoozed", "history"] as const).map((key) => (
              <button
                key={key}
                type="button"
                data-ib-folder=""
                aria-pressed={view === key}
                onClick={() => change(key)}
              >
                {key === "inbox"
                  ? gt`Pending`
                  : key === "history"
                    ? gt`Past decisions`
                    : titles.snoozed}{" "}
                {!!counts[key] && <small>{counts[key]}</small>}
              </button>
            ))}
            <div className="ib-spacer" />
            <InboxButton
              icon={Keyboard}
              label={gt`Keyboard shortcuts`}
              onClick={() => actions.setHelp(true)}
            />
            <InboxButton icon={X} label={gt`Close`} onClick={onClose} />
          </>
        )
      }
    />
  );
  const stage = detail && (
    <article
      key={active.key}
      className="fi-stage"
      aria-label={active.item.thread.title}
      tabIndex={-1}
    >
      {pane && (
        <div data-ib-review-bar="">
          <button
            type="button"
            className="fi-choice"
            onClick={backToList}
            aria-label={gt`Back to inbox`}
          >
            <ArrowLeft size={15} aria-hidden />
            <span dir="auto">{active.item.thread.title}</span>
          </button>
          <div className="ib-spacer" />
          {canSnooze && (
            <InboxSnooze
              showLabel
              key={active.key}
              snooze={(until) => reminders.set(active.key, until)}
            />
          )}
          {rows.length > 1 && (
            <>
              <InboxButton
                icon={ArrowLeft}
                label={gt`Previous item`}
                disabled={position === 0}
                onClick={() => select(position - 1, true)}
              />
              <InboxButton
                icon={ArrowRight}
                label={gt`Next item`}
                disabled={position === rows.length - 1}
                onClick={() => select(position + 1, true)}
              />
            </>
          )}
        </div>
      )}
      {active.until && (
        <div className="fi-reminder">
          <span>
            <Clock3 size={16} aria-hidden />
            {gt`Snoozed until ${{ time: active.summary }}`}
          </span>
          <button
            type="button"
            className="fi-secondary"
            onClick={() => {
              reminders.set(active.key, null);
              change("inbox", active.key);
            }}
          >
            {gt`Return to Inbox`}
            <Inbox size={16} aria-hidden />
          </button>
        </div>
      )}
      {active.history ? (
        <InboxHistoryDetail row={active.history} open={open} />
      ) : (
        <InboxDetail
          item={active.item}
          snoozed={!!active.until}
          reason={active.reason}
          openChat={() => open()}
          project={active.project}
          projectKey={active.projectKey}
          machine={active.machine}
          onContext={showContext}
          receipt={closedNotice}
        />
      )}
    </article>
  );
  const content = (
    <div
      className="ib-shell"
      ref={pane ? focusPane : undefined}
      data-focus-inbox=""
      tabIndex={-1}
      style={{ paddingTop: pane ? undefined : top || undefined }}
      onKeyDown={(event) => {
        if (
          event.nativeEvent.isComposing ||
          event.nativeEvent.keyCode === 229 ||
          event.defaultPrevented ||
          actions.help ||
          !(event.target instanceof HTMLElement) ||
          !event.currentTarget.contains(event.target)
        )
          return;
        const { target, key } = event;
        const handled = () => {
          event.preventDefault();
          event.stopPropagation();
        };
        if (context) {
          if (key === "Escape") {
            handled();
            backToRequest();
          }
          return;
        }
        if (key === "Escape") {
          if (target.matches("textarea,[contenteditable=true]"))
            event.currentTarget.focus({ preventScroll: true });
          else if (query || searchOpen) {
            setState({ ...state, query: "" });
            setSearchOpen(false);
            event.currentTarget.focus({ preventScroll: true });
          } else if (filtersOpen) setFiltersOpen(false);
          else if (detail && (pane || view === "inbox")) backToList();
          else if (filtering || view !== "inbox") change("inbox");
          else if (onClose) onClose();
          else return;
          handled();
          return;
        }
        if ((event.ctrlKey || event.metaKey) && key.toLowerCase() === "k") {
          handled();
          focusSearch();
          return;
        }
        if (
          (event.ctrlKey || event.metaKey) &&
          !event.shiftKey &&
          !event.altKey &&
          key === "Enter" &&
          active?.item.kind === "question" &&
          detail &&
          (!pane || target.closest(".fi-stage")) &&
          target !== search.current &&
          !event.repeat
        ) {
          const send = event.currentTarget.querySelector<HTMLButtonElement>(
            'button[aria-keyshortcuts*="Enter"]',
          );
          if (send) {
            handled();
            send.click();
          }
          return;
        }
        if (event.ctrlKey || event.altKey || event.metaKey) return;
        if ((target === search.current || target === event.currentTarget) && key === "Enter") {
          handled();
          select(position, true);
          return;
        }
        if (target.matches("input,textarea,select,[contenteditable=true]")) return;
        if (key === "/") {
          handled();
          focusSearch();
          return;
        }
        if (key === "?") {
          handled();
          actions.setHelp(true);
          return;
        }
        const row = pane ? target.closest<HTMLElement>("[data-inbox-row]") : null;
        if (
          key.toLowerCase() === "s" &&
          canSnooze &&
          !event.repeat &&
          (!pane || target.closest(".fi-stage"))
        ) {
          handled();
          event.currentTarget.querySelector<HTMLButtonElement>("[data-inbox-snooze]")?.click();
          return;
        }
        if (key.toLowerCase() === "f" && !event.repeat) {
          handled();
          if (!pane && detail && !filtersOpen) setFiltersOpen(true);
          else
            event.currentTarget
              .querySelector<HTMLButtonElement>(".fi-picks .fi-choice[aria-haspopup]")
              ?.click();
          return;
        }
        if (
          target.closest(
            "[aria-haspopup],[role=radiogroup],[role=tablist],[role=radio],[role=slider]",
          )
        )
          return;
        if (["ArrowLeft", "ArrowRight", "ArrowDown", "ArrowUp"].includes(key)) {
          handled();
          const from = row ? Number(row.dataset.index) : position;
          select(from + (key === "ArrowDown" || key === "ArrowRight" ? 1 : -1), !row && detail);
        }
      }}
    >
      {!pane && (
        <>
          <DialogTitle className="sr-only">{title}</DialogTitle>
          <InboxRail
            {...views}
            actions={actions}
            search={() => {
              setContextKey(null);
              focusSearch();
            }}
          />
        </>
      )}
      <div className="fi-page" data-detail={detail} hidden={context}>
        {!pane && (
          <header className="fi-bar">
            <span className="fi-brand" aria-hidden>
              codeQomposer
            </span>
            {detail || view !== "inbox" ? (
              <button
                type="button"
                className="fi-back"
                aria-label={gt`Back to inbox`}
                onClick={() => (view !== "inbox" ? change("inbox") : backToList())}
              >
                <ArrowLeft size={16} aria-hidden />
                <span>{title}</span>
              </button>
            ) : (
              <span className="fi-name">
                <Inbox size={16} aria-hidden />
                {title}
              </span>
            )}
            {detail && (
              <span className="fi-position" aria-live="polite">
                {gt`${{ position: position + 1 }} of ${{ count: rows.length }}`}
              </span>
            )}
            <div className="ib-spacer" />
            {canSnooze && (
              <InboxSnooze key={active.key} snooze={(until) => reminders.set(active.key, until)} />
            )}
            {detail && (
              <button
                type="button"
                className="fi-folder"
                aria-label={gt`Filter`}
                aria-expanded={filtersOpen}
                data-filtering={filtering}
                onClick={() => setFiltersOpen(!filtersOpen)}
              >
                <SlidersHorizontal size={15} aria-hidden />
                <span>{gt`Filter`}</span>
              </button>
            )}
            {(["snoozed", "history"] as const).map((key) => {
              const Icon = key === "snoozed" ? Clock3 : History;
              return (
                <button
                  key={key}
                  type="button"
                  className="fi-folder"
                  aria-label={titles[key] + " " + counts[key]}
                  aria-pressed={view === key}
                  onClick={() => change(view === key ? "inbox" : key)}
                >
                  <Icon size={15} aria-hidden />
                  <span>{titles[key]}</span>
                  {!!counts[key] && <small>{counts[key]}</small>}
                </button>
              );
            })}
            <button
              type="button"
              className="fi-search-button"
              aria-label={gt`Search inbox`}
              aria-expanded={searchOpen}
              onClick={() => {
                if (searchOpen) {
                  setSearchOpen(false);
                  setState({ ...state, query: "" });
                } else focusSearch();
              }}
            >
              <Search size={16} aria-hidden />
              <kbd aria-hidden>Ctrl K</kbd>
            </button>
            <InboxMenu {...views} actions={actions} oldest={state.oldest} sort={sort} />
            <InboxButton icon={X} label={gt`Close`} onClick={() => inbox.close()} />
          </header>
        )}
        {pane ? filters : (searchOpen || query) && searchField}
        {problems.length > 0 && (
          <div className="fi-problems" role="status">
            <ListProblems problems={problems} />
          </div>
        )}
        {closedNotice && !(detail && active.stopped) && (
          <div className="fi-notice">{closedNotice}</div>
        )}
        {pane && active ? (
          <InboxQueue
            rows={rows}
            position={position}
            stage={stage}
            select={(i) => select(i, true)}
          />
        ) : !detail ? (
          <section className="fi-harbor" aria-label={pane ? undefined : gt`Needs you`}>
            <InboxHarbor count={rows.length} />
            {active ? (
              <InboxSpotlight
                key={active.key}
                timestamp={active.timestamp}
                item={active.item}
                reason={active.reason}
                machine={active.machine}
                project={active.project}
                onOpen={() => select(position, true)}
                onChat={() => open()}
              />
            ) : (
              <div className="fi-intro" role="status">
                <EmptyIcon size={27} aria-hidden />
                <h2>{emptyTitle}</h2>
                {emptyInfo && <p>{emptyInfo}</p>}
                {(!pane || showEmptyFilter || view !== "inbox" || !!counts.snoozed) && (
                  <div className="fi-buttons">
                    <button
                      type="button"
                      className="fi-primary"
                      onClick={() =>
                        showEmptyFilter
                          ? clear()
                          : view !== "inbox"
                            ? change("inbox")
                            : counts.snoozed
                              ? change("snoozed")
                              : actions.conversations()
                      }
                    >
                      {showEmptyFilter
                        ? gt`Clear filters`
                        : view !== "inbox"
                          ? gt`Back to inbox`
                          : counts.snoozed
                            ? titles.snoozed
                            : gt`Conversations`}
                      <ArrowRight size={15} aria-hidden />
                    </button>
                  </div>
                )}
              </div>
            )}
          </section>
        ) : (
          stage
        )}
        {!pane && (
          <div className="fi-bottom">
            {(!detail || filtersOpen) && filters}
            {active && (
              <InboxReel
                rows={rows.map((r) => r.reel)}
                position={position}
                compact={detail}
                onSelect={(i) => select(i)}
                onOpen={(i) => select(i, true)}
              />
            )}
            <footer className="fi-hints">
              {active && (
                <>
                  <span>
                    <kbd>←</kbd>
                    <kbd>→</kbd> {gt`Previous and next`}
                  </span>
                  {!detail && (
                    <span>
                      <kbd>Enter</kbd> {gt`Open`}
                    </span>
                  )}
                  {canSnooze && (
                    <span>
                      <kbd>S</kbd> {gt`Snooze`}
                    </span>
                  )}
                </>
              )}
              <span>
                <kbd>F</kbd> {gt`Filter`}
              </span>
              <button type="button" onClick={() => actions.setHelp(true)}>
                <kbd>?</kbd> {gt`Shortcuts`}
              </button>
            </footer>
          </div>
        )}
        {confirmation && view !== "history" && (
          <div role="status" className="ib-toast" key={receipt}>
            <CircleCheck size={16} aria-hidden />
            <span>
              {confirmation.item.thread.title} · {confirmation.reason}
            </span>
            <button type="button" onClick={() => change("history", confirmation.item.key)}>
              {titles.history}
            </button>
            <InboxButton
              icon={X}
              label={gt`Dismiss notification`}
              size={14}
              onClick={dismissReceipt}
            />
          </div>
        )}
      </div>
      {context && (
        <div className="fi-conversation" tabIndex={-1} ref={focusContext}>
          <InboxConversation
            key={active.key}
            item={active.item}
            reason={active.reason}
            project={active.project}
            projectKey={active.projectKey}
            machine={active.machine}
            count={rows.length}
            position={position}
            onBack={backToRequest}
            onOpenChat={() => open()}
            onOpenLink={() => open(true)}
          />
        </div>
      )}
      <InboxShortcuts actions={actions} />
    </div>
  );
  return <InboxSentContext value={setReceipt}>{content}</InboxSentContext>;
}
