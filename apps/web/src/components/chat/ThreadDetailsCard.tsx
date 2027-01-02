import { useGT } from "gt-react";
import { BotIcon, GripVerticalIcon, PinIcon, SlidersHorizontalIcon, XIcon } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import {
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type MouseEventHandler,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useSidebarProjectGroups } from "../../hooks/useSidebarProjectGroups";
import { useProject, useQuietThreadShell } from "../../state/entities";
import { projectKeyToPath } from "../../sidebarProjectGrouping";
import { projectToolTarget } from "../project/ProjectOverviewPage.logic";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useMobileSidebarSheetMounted } from "../ui/sidebar";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useNativeTitlebarHeight } from "../../lib/windowControlsOverlay";
import { usePortalContainer } from "../ui/portal-container";
import { cn } from "../../lib/utils";
import { Popover, PopoverPopup, PopoverCreateHandle } from "../ui/popover";
import { selectThreadPanelOpen, useRightPanelStore } from "../../rightPanelStore";
import { useChatCanvas } from "./ChatCanvasContext";
import { ThreadDetailsItemsMenuItems } from "./ThreadDetailsItemsMenu";
import { THREAD_DETAILS_CARD_GAP } from "./threadDetailsCardLayout";
import { createThreadDetailsCardDock, createThreadDetailsCardDrag } from "./threadDetailsCardDrag";
import {
  CARD_EDGES,
  useThreadDetailsCardPosition,
  type CardEdge,
} from "./threadDetailsCardPosition";
import { observeResize } from "../../lib/observeResize";
import {
  requestWorkspaceContentFocus,
  requestWorkspaceFocus,
  workspaceAreaProps,
} from "../../lib/workspaceFocus";
import { isElementOfAnyWindow, useOwnerWindow } from "../../lib/ownerWindow";
import "./ThreadDetailsCard.css";

const DETAILS_AREA_SELECTOR = '[data-workspace-area="details"]';
const DOCKED_ESCAPE_SELECTOR = `${DETAILS_AREA_SELECTOR}, [data-thread-panel-toggle]`;
/** The popover takes its width from its anchor, up to the details' own 22rem and its padding. */
const DOCKED_ANCHOR_WIDTH = 384;

const KEY_STEPS: Partial<Record<string, { x: number; y: number }>> = {
  ArrowLeft: { x: -16, y: 0 },
  ArrowRight: { x: 16, y: 0 },
  ArrowUp: { x: 0, y: -16 },
  ArrowDown: { x: 0, y: 16 },
};

/** Whether the element is in a part of the page that is out of use, such as under Settings. */
function useInert(element: Element | null) {
  return useSyncExternalStore(
    (onChange) => {
      if (!element) return () => {};
      const observer = new MutationObserver(onChange);
      observer.observe(element.ownerDocument.body, {
        subtree: true,
        attributes: true,
        attributeFilter: ["inert"],
      });
      return () => observer.disconnect();
    },
    () => element !== null && element.closest("[inert]") !== null,
  );
}

function AgentSetupButton({ threadRef }: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const navigate = useNavigate();
  const thread = useQuietThreadShell(threadRef);
  const project = useProject(thread && scopeProjectRef(thread.environmentId, thread.projectId));
  const groups = useSidebarProjectGroups();
  const target = project && projectToolTarget(groups, project);
  if (!target) return null;
  const open = () =>
    void navigate({
      to: "/projects/$projectKey",
      params: { projectKey: projectKeyToPath(target.projectKey) },
      hash: "agent-setup",
      state: { projectOverview: target },
    });
  return (
    <SharedTooltipTrigger
      label={gt`Agent Setup`}
      render={<Button variant="ghost-muted" size="xs" onClick={open} />}
    >
      <BotIcon aria-hidden />
      <span className="td-setup-label">{gt`Agent Setup`}</span>
    </SharedTooltipTrigger>
  );
}

export function ThreadDetailsCard({
  threadRef,
  anchor,
  handle,
  onContextMenu,
  covered = false,
  docked = false,
  children,
}: {
  threadRef: ScopedThreadRef;
  anchor: RefObject<Element | null>;
  handle: ReturnType<typeof PopoverCreateHandle>;
  onContextMenu?: MouseEventHandler<HTMLDivElement>;
  /** The right panel covers the window, so the floating card waits underneath. */
  covered?: boolean | undefined;
  /**
   * Keeps the details to one place: a column beside the chat, or a popover under the header's
   * toggle where that has no room. Nothing floats, so there is no card to move or resize.
   */
  docked?: boolean | undefined;
  children: ReactNode;
}) {
  const gt = useGT();
  const ownerWindow = useOwnerWindow();
  const ownerDocument = ownerWindow.document;
  const detailsArea = workspaceAreaProps("details", 3, gt`Thread details`);
  const phone = useMediaQuery("max-sm");
  const sidebarSheet = useMobileSidebarSheetMounted();
  const underSheet = covered || sidebarSheet;
  const canvas = useChatCanvas();
  const preferredPlacement = canvas?.preferredDetailsCard ?? null;
  const placement = canvas?.detailsCardPlacement ?? null;
  const mode = placement ? "inline" : "popover";
  const topInset = canvas?.detailsCardTopInset ?? 0;
  const inlineOpen = useRightPanelStore((state) =>
    selectThreadPanelOpen(state, threadRef, "inline"),
  );
  const popoverOpen = useRightPanelStore((state) =>
    selectThreadPanelOpen(state, threadRef, "popover"),
  );
  const measureDetailsCard = canvas?.measureDetailsCard;
  // A phone has the card across the screen, so there it always sits in its normal place.
  const movable = !phone && !docked;
  const [position, setPosition] = useThreadDetailsCardPosition(ownerWindow);
  const [lifted, setLifted] = useState(false);
  const moved = movable && (lifted || position !== null);
  const cardWidth = moved ? undefined : preferredPlacement?.width;
  const [contentElement, setContentElement] = useState<HTMLDivElement | null>(null);
  const { environmentId, threadId } = threadRef;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the card's DOM height via ResizeObserver and reports it to the canvas
  useLayoutEffect(() => {
    const element = contentElement;
    if (!element || cardWidth === undefined) return;
    const list = element.querySelector(".td-columns");
    const measure = () => {
      const frame = element.closest<HTMLElement>("[data-thread-details-card]");
      const header = frame?.querySelector<HTMLElement>("[data-thread-details-header]");
      measureDetailsCard?.({
        threadRef: { environmentId, threadId },
        width: cardWidth,
        fullContentHeight:
          element.offsetHeight +
          (header?.offsetHeight ?? 0) +
          (frame ? frame.offsetHeight - frame.clientHeight : 0),
        oneColumn: list?.hasAttribute("data-single-section") ?? false,
      });
    };
    measure();
    // A short section can disappear without changing the tallest column.
    const observer = new MutationObserver(measure);
    if (list) observer.observe(list, { attributeFilter: ["data-single-section"] });
    const stop = observeResize(element, measure);
    return () => {
      observer.disconnect();
      stop();
    };
  }, [contentElement, cardWidth, measureDetailsCard, environmentId, threadId]);
  const [drag] = useState(createThreadDetailsCardDrag);
  const { card: cardRef } = drag;
  const [held, setHeld] = useState(false);
  const [{ node: cardNode, slot: cardSlot }] = useState(() =>
    createThreadDetailsCardDock(ownerDocument, setHeld),
  );
  const [announcement, setAnnouncement] = useState("");
  const titlebarHeight = useNativeTitlebarHeight();
  const portalContainer = usePortalContainer();
  // Stays where the card was taken from, inside the conversation.
  const [home, setHome] = useState<HTMLDivElement | null>(null);
  const space = () => ({
    top: titlebarHeight,
    inset: topInset,
    workspace: home?.closest("[data-chat-canvas]") ?? null,
  });
  const begin = (event: PointerEvent<HTMLElement>, edge?: CardEdge) => {
    if (edge && event.button === 0) event.preventDefault();
    drag.begin(event, {
      ...space(),
      edge,
      position,
      onLift: () => setLifted(true),
      onDrop: (next) => {
        setPosition(next);
        setLifted(false);
      },
      onCancel: () => setLifted(false),
    });
  };
  const movedOpen = moved && (placement ? inlineOpen : popoverOpen);
  // A moved card is outside the conversation, so it has to hide along with it itself.
  const unavailable = useInert(moved ? home : null) || underSheet;
  const resized = position?.width !== undefined || position?.height !== undefined;
  const fit = () => {
    if (!position) return;
    const { side, x, y } = position;
    setPosition({ side, x, y });
    setAnnouncement(gt`Thread details size reset`);
  };
  const reset = () => {
    if (resized) {
      setPosition(null);
      setAnnouncement(gt`Thread details back in place`);
      return;
    }
    const pinned = placement ? home?.getBoundingClientRect() : null;
    // The floating card hangs from the header's end; its popover pads it by 8px.
    const floating = placement ? null : anchor.current?.getBoundingClientRect();
    drag.glide(
      pinned
        ? () => pinned
        : floating
          ? (width) => ({
              left: floating.right - THREAD_DETAILS_CARD_GAP - width,
              top: floating.bottom + topInset + 8,
            })
          : null,
      () => {
        setPosition(null);
        setAnnouncement(gt`Thread details back in place`);
      },
    );
  };
  const onHandleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const step = KEY_STEPS[event.key];
    if (event.key === "Home") {
      event.preventDefault();
      if (position === null) return;
      reset();
    } else if (step) {
      event.preventDefault();
      const card = event.currentTarget.closest<HTMLElement>("[data-thread-details-card]");
      if (!card) return;
      if (event.shiftKey) {
        const size = drag.resizeBy(card, position, step, space());
        setPosition(size.position);
        setAnnouncement(
          step.x ? gt`Width ${{ width: size.width }} px` : gt`Height ${{ height: size.height }} px`,
        );
        return;
      }
      const next = drag.nudge(card, position, step, space());
      const room = next?.room ?? 0;
      // The distance changes with each step, so a screen reader reads every one.
      setAnnouncement(
        step.x < 0
          ? room
            ? gt`${{ room }} px from the left edge`
            : gt`At the left edge`
          : step.x > 0
            ? room
              ? gt`${{ room }} px from the right edge`
              : gt`At the right edge`
            : step.y < 0
              ? room
                ? gt`${{ room }} px from the top`
                : gt`At the top`
              : room
                ? gt`${{ room }} px from the bottom`
                : gt`At the bottom`,
      );
      if (next) setPosition(next.position);
    }
  };
  const onHeaderDoubleClick = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target as Element;
    if (position === null || !event.currentTarget.contains(target)) return;
    if (target.closest("button") && !target.closest("[data-thread-details-move]")) return;
    reset();
  };
  // The card hangs from the header's lower edge. Its far side meets the toggle that opens it, or
  // the header's end where the header is too narrow to hold it.
  const underToggle = () => {
    const header = anchor.current;
    if (!header) return null;
    return {
      contextElement: header,
      getBoundingClientRect: () => {
        const bar = header.getBoundingClientRect();
        const toggle = header.querySelector("[data-thread-panel-toggle]")?.getBoundingClientRect();
        const end =
          toggle && toggle.right - bar.left >= DOCKED_ANCHOR_WIDTH
            ? toggle.right
            : bar.right - THREAD_DETAILS_CARD_GAP;
        return new DOMRect(bar.left, bar.top, end - bar.left, bar.height);
      },
    };
  };
  const close = () => {
    useRightPanelStore.getState().setThreadPanelOpen(threadRef, false);
    if (mode === "inline" || moved) requestWorkspaceContentFocus(ownerDocument);
  };
  const card = (
    <div
      ref={cardRef}
      className={cn(
        "mh-details-card relative isolate contain-paint grid max-h-full grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] overflow-hidden rounded-2xl",
        mode === "popover" &&
          "max-h-[min(calc(100dvh-6.5rem),calc(var(--available-height,100dvh)-1rem))]",
      )}
      style={
        moved
          ? { maxHeight: "min(var(--td-height), var(--td-max-height))" }
          : placement && !docked
            ? { maxHeight: placement.height }
            : undefined
      }
      onContextMenu={onContextMenu}
      data-thread-details-card
    >
      <div
        className="td-header group/details-header"
        data-thread-details-header
        data-movable={movable || undefined}
        onPointerDown={movable ? begin : undefined}
        onDoubleClick={movable ? onHeaderDoubleClick : undefined}
      >
        <div className="td-header-row">
          {movable ? (
            <button
              type="button"
              className="absolute -start-3.5 flex h-6 w-3 cursor-grab items-center justify-center rounded-sm text-muted-foreground/70 opacity-0 outline-none hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset group-hover/details-header:opacity-100"
              aria-label={gt`Move thread details. Arrow keys move it, Shift and arrow keys resize it, Home resets it.`}
              onKeyDown={onHandleKeyDown}
              data-thread-details-move
            >
              <GripVerticalIcon className="size-3" aria-hidden />
            </button>
          ) : null}
          <h2 className="td-title">{gt`Thread details`}</h2>
          {mode === "inline" && !docked ? (
            <span className="td-pinned">
              <PinIcon aria-hidden />
              <span>{gt`Pinned`}</span>
            </span>
          ) : null}
          <div className="ms-auto flex shrink-0 items-center gap-1.5">
            <AgentSetupButton threadRef={threadRef} />
            <Menu>
              <MenuTrigger render={<Button variant="ghost-muted" size="xs" />}>
                <SlidersHorizontalIcon aria-hidden />
                <span className="td-customize-label">{gt`Customize`}</span>
              </MenuTrigger>
              <MenuPopup align="end">
                <ThreadDetailsItemsMenuItems environmentId={threadRef.environmentId} />
                {movable && position !== null ? (
                  <>
                    <MenuSeparator />
                    {resized ? <MenuItem onClick={fit}>{gt`Reset card size`}</MenuItem> : null}
                    <MenuItem onClick={reset}>
                      {resized ? gt`Reset size and position` : gt`Reset card position`}
                    </MenuItem>
                  </>
                ) : null}
              </MenuPopup>
            </Menu>
            <span aria-hidden className="td-divider" />
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={gt`Close thread details`}
              onClick={close}
            >
              <XIcon aria-hidden />
            </Button>
          </div>
        </div>
      </div>
      <ScrollArea scrollFade observeContent className="min-h-0">
        <div ref={setContentElement} className="td-body">
          {children}
        </div>
      </ScrollArea>
      {movable
        ? CARD_EDGES.map((edge) => (
            <div
              key={edge}
              data-thread-details-resize={edge}
              className="td-resize"
              style={{ cursor: `${edge}-resize` }}
              onPointerDown={(event) => begin(event, edge)}
              onDoubleClick={fit}
            />
          ))
        : null}
    </div>
  );
  return (
    <Popover
      handle={handle}
      open={mode === "popover" && popoverOpen && !underSheet}
      onOpenChange={(open, details) => {
        const target = isElementOfAnyWindow(details.event.target) ? details.event.target : null;
        // Escape during a block drag cancels the drag, which listens on the document.
        // Otherwise it closes the card only from inside it, after any popover the card opened.
        if (
          !open &&
          details.reason === "escape-key" &&
          (target?.closest("[aria-roledescription='sortable'][aria-pressed='true']") ||
            !target?.closest(docked ? DOCKED_ESCAPE_SELECTOR : DETAILS_AREA_SELECTOR) ||
            ownerDocument.querySelector(
              '[data-slot="popover-popup"][data-open]:not([data-persistent])',
            ))
        ) {
          details.cancel();
          details.allowPropagation();
          return;
        }
        // The floating card stays until it is closed. Under its toggle, and on a phone, where it
        // covers the conversation, a press outside puts it away and leaves the pinned card open.
        if (!open && (details.reason === "focus-out" || details.reason === "outside-press")) {
          if (
            details.reason === "outside-press" &&
            (phone || docked) &&
            !target?.closest("[data-thread-find-bar]")
          )
            useRightPanelStore.getState().hideFloatingThreadPanel(threadRef);
          else details.cancel();
          return;
        }
        if (open) requestWorkspaceFocus({ area: "details" }, ownerDocument);
        useRightPanelStore.getState().showThreadPanel(threadRef, open);
      }}
    >
      {placement && inlineOpen && !moved ? (
        <aside
          {...detailsArea}
          data-workspace-focus-key={`details:${threadRef.environmentId}:${threadRef.threadId}`}
          // Skip the return transition to avoid overlapping the rising preview.
          className={cn(
            "absolute z-20",
            topInset > 0 &&
              !docked &&
              "transition-[top] duration-(--motion-quick) ease-out motion-reduce:transition-none",
          )}
          style={
            docked
              ? {
                  right: 0,
                  top: 0,
                  width: placement.width + placement.right,
                  // Short of the canvas only where a preview player sits below the details.
                  height: placement.y + placement.height + THREAD_DETAILS_CARD_GAP,
                  // The find bar lies over the top of the column.
                  paddingTop: topInset,
                }
              : {
                  right: placement.right,
                  top: placement.y,
                  width: placement.width,
                  maxHeight: placement.height,
                }
          }
          data-thread-details-panel="inline"
          data-thread-details-docked={docked || undefined}
          ref={cardSlot}
        />
      ) : null}
      {/* A pinned card's normal place, which it glides back to. */}
      {movable ? (
        <div
          ref={setHome}
          aria-hidden
          className="pointer-events-none invisible absolute h-0"
          style={
            placement
              ? { right: placement.right, top: placement.y, width: placement.width }
              : undefined
          }
        />
      ) : null}
      {movedOpen
        ? createPortal(
            // In a portal so moving the card does not reserve space in the chat lane.
            <div
              {...detailsArea}
              ref={(element) => drag.attach(element, position, space())}
              role={placement ? "complementary" : "dialog"}
              aria-label={gt`Thread details`}
              data-workspace-focus-key={`details:${threadRef.environmentId}:${threadRef.threadId}`}
              className={cn(
                "fixed top-0 left-0 z-50 transition-transform duration-(--motion-quick) ease-out [-webkit-app-region:no-drag] data-dragging:transition-none motion-reduce:transition-none",
                unavailable && "invisible",
              )}
              style={
                {
                  "--td-default-width": placement
                    ? `${placement.width}px`
                    : "var(--thread-details-panel-width)",
                } as CSSProperties
              }
              data-thread-details-panel={mode}
              data-thread-details-moved
            >
              <div ref={cardSlot} className="contents" />
            </div>,
            portalContainer ?? ownerDocument.body,
          )
        : null}
      {movable ? (
        <span aria-live="polite" className="sr-only">
          {announcement}
        </span>
      ) : null}
      {/* Rendered in both modes: base-ui keeps a popup that unmounts mid-open
          mounted, because its exit animation never finishes. Staying in the tree
          lets it close cleanly when the card switches inline. */}
      <PopoverPopup
        {...(mode === "popover" && !moved ? detailsArea : {})}
        role="dialog"
        // A moved card shows in its own layer; the popover stays open so its trigger still toggles.
        className={moved ? "hidden" : undefined}
        data-workspace-focus-key={
          moved ? undefined : `details:${threadRef.environmentId}:${threadRef.threadId}`
        }
        // Focus moves where the card is opened, not when a thread switch shows it again.
        initialFocus={false}
        // Hiding under a sheet must not pull focus back to the header.
        finalFocus={!underSheet}
        persistent
        anchor={docked && !phone ? underToggle : anchor}
        align="end"
        // Account for the find panel's 8px card padding.
        alignOffset={docked && !phone ? -8 : THREAD_DETAILS_CARD_GAP - 8}
        collisionAvoidance={{ side: "shift", align: "shift", fallbackAxisSide: "none" }}
        side="bottom"
        sideOffset={topInset}
        variant="panel"
        padding="none"
      >
        {mode === "popover" && !moved ? (
          <div data-thread-details-panel="popover" ref={cardSlot} />
        ) : null}
      </PopoverPopup>
      {held ? createPortal(card, cardNode) : null}
    </Popover>
  );
}
