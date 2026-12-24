import { useGT } from "gt-react";
import { GripVerticalIcon, PinIcon, SlidersHorizontalIcon, XIcon } from "lucide-react";
import {
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type MouseEvent,
  type MouseEventHandler,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { ScrollArea } from "../ui/scroll-area";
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
import { useThreadDetailsCardPosition } from "./threadDetailsCardPosition";
import { observeResize } from "../../lib/observeResize";
import {
  requestWorkspaceContentFocus,
  requestWorkspaceFocus,
  workspaceAreaProps,
} from "../../lib/workspaceFocus";
import { isElementOfAnyWindow, useOwnerWindow } from "../../lib/ownerWindow";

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

export function ThreadDetailsCard({
  threadRef,
  anchor,
  handle,
  onContextMenu,
  covered = false,
  children,
}: {
  threadRef: ScopedThreadRef;
  anchor: RefObject<Element | null>;
  handle: ReturnType<typeof PopoverCreateHandle>;
  onContextMenu?: MouseEventHandler<HTMLDivElement>;
  /** The right panel covers the window, so the floating card waits underneath. */
  covered?: boolean | undefined;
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
    selectThreadPanelOpen(state.threadPanelVisibilityByThreadKey, threadRef, "inline"),
  );
  const popoverOpen = useRightPanelStore((state) =>
    selectThreadPanelOpen(state.threadPanelVisibilityByThreadKey, threadRef, "popover"),
  );
  const measureDetailsCard = canvas?.measureDetailsCard;
  const cardWidth = preferredPlacement?.width;
  const [contentElement, setContentElement] = useState<HTMLDivElement | null>(null);
  const { environmentId, threadId } = threadRef;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the card's DOM height via ResizeObserver and reports it to the canvas
  useLayoutEffect(() => {
    const element = contentElement;
    if (!element || cardWidth === undefined) return;
    const column = (name: string) =>
      element.querySelector(`[data-thread-details-column="${name}"] > div`);
    const startColumn = column("start");
    const endColumn = column("end");
    // By the block's own column: in one column every block sits in the start column.
    const hasContent = (name: string) =>
      element.querySelector(
        `[data-thread-details-block-column="${name}"] > [data-thread-details-block] > *`,
      ) !== null;
    // Only the laid-out DOM knows the full card height and which columns have content. The canvas
    // keeps preview frames clear of the card and widens it only for two columns.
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
        oneColumn: endColumn !== null && !(hasContent("start") && hasContent("end")),
      });
    };
    measure();
    // A column can fill or empty without changing the card's height.
    return observeResize(
      [element, startColumn, endColumn].filter((target) => target !== null),
      measure,
    );
  }, [contentElement, cardWidth, measureDetailsCard, environmentId, threadId]);
  // A phone has the card across the screen, so there it always sits in its normal place.
  const movable = !phone;
  const [position, setPosition] = useThreadDetailsCardPosition(ownerWindow);
  const [drag] = useState(createThreadDetailsCardDrag);
  const { card: cardRef } = drag;
  const [held, setHeld] = useState(false);
  const [{ node: cardNode, slot: cardSlot }] = useState(() =>
    createThreadDetailsCardDock(ownerDocument, setHeld),
  );
  const [lifted, setLifted] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const titlebarHeight = useNativeTitlebarHeight();
  const portalContainer = usePortalContainer();
  // Stays where the card was taken from, inside the conversation.
  const [home, setHome] = useState<HTMLDivElement | null>(null);
  const moved = movable && (lifted || position !== null);
  const movedOpen = moved && (placement ? inlineOpen : popoverOpen);
  // A moved card is outside the conversation, so it has to hide along with it itself.
  const unavailable = useInert(home) || underSheet;
  const reset = () => {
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
      const next = drag.nudge(card, position, step, titlebarHeight);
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
  const close = () => {
    useRightPanelStore.getState().setThreadPanelOpen(threadRef, false);
    if (mode === "inline" || moved) requestWorkspaceContentFocus(ownerDocument);
  };
  const card = (
    <div
      ref={cardRef}
      className={cn(
        "mh-details-card isolate contain-paint grid max-h-full grid-rows-[auto_minmax(0,1fr)] overflow-hidden rounded-2xl",
        mode === "popover" &&
          "max-h-[min(calc(100dvh-6.5rem),calc(var(--available-height,100dvh)-1rem))]",
      )}
      style={
        moved
          ? { maxHeight: `calc(100dvh - ${titlebarHeight + 2 * THREAD_DETAILS_CARD_GAP}px)` }
          : placement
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
        onPointerDown={
          movable
            ? (event) =>
                drag.begin(event, {
                  top: titlebarHeight,
                  onLift: () => setLifted(true),
                  onDrop: (next) => {
                    setPosition(next);
                    setLifted(false);
                  },
                  onCancel: () => setLifted(false),
                })
            : undefined
        }
        onDoubleClick={movable ? onHeaderDoubleClick : undefined}
      >
        <div className="td-header-row">
          {movable ? (
            <button
              type="button"
              className="absolute -start-3.5 flex h-6 w-3 cursor-grab items-center justify-center rounded-sm text-muted-foreground/70 opacity-0 outline-none hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset group-hover/details-header:opacity-100"
              aria-label={gt`Move thread details. Arrow keys move it, Home puts it back.`}
              onKeyDown={onHandleKeyDown}
              data-thread-details-move
            >
              <GripVerticalIcon className="size-3" aria-hidden />
            </button>
          ) : null}
          <h2 className="td-title">{gt`Thread details`}</h2>
          {mode === "inline" ? (
            <span className="td-pinned">
              <PinIcon aria-hidden />
              {gt`Pinned`}
            </span>
          ) : null}
          <div className="ms-auto flex shrink-0 items-center gap-1.5">
            <Menu>
              <MenuTrigger render={<Button variant="ghost-muted" size="xs" />}>
                <SlidersHorizontalIcon aria-hidden />
                <span className="td-customize-label">{gt`Customize`}</span>
              </MenuTrigger>
              <MenuPopup align="end">
                <ThreadDetailsItemsMenuItems />
                {movable && position !== null ? (
                  <>
                    <MenuSeparator />
                    <MenuItem onClick={reset}>{gt`Reset card position`}</MenuItem>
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
      <ScrollArea scrollFade className="min-h-0">
        <div ref={setContentElement} className="td-body">
          {children}
        </div>
      </ScrollArea>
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
            !target?.closest('[data-workspace-area="details"]') ||
            ownerDocument.querySelector(
              '[data-slot="popover-popup"][data-open]:not([data-persistent])',
            ))
        ) {
          details.cancel();
          details.allowPropagation();
          return;
        }
        // The floating card stays until it is closed. On a phone, where it covers the
        // conversation, a tap outside puts it away and leaves the pinned card open.
        if (!open && (details.reason === "focus-out" || details.reason === "outside-press")) {
          if (
            details.reason === "outside-press" &&
            phone &&
            !target?.closest("[data-thread-find-bar]")
          )
            useRightPanelStore.getState().hideFloatingThreadPanel(threadRef);
          else details.cancel();
          return;
        }
        if (open) requestWorkspaceFocus({ area: "details" }, ownerDocument);
        useRightPanelStore.getState().setThreadPanelOpen(threadRef, open);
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
              "transition-[top] duration-(--motion-quick) ease-out motion-reduce:transition-none",
          )}
          style={{
            right: placement.right,
            top: placement.y,
            width: placement.width,
            maxHeight: placement.height,
          }}
          data-thread-details-panel="inline"
          ref={cardSlot}
        />
      ) : null}
      {/* A pinned card's normal place, which it glides back to. */}
      {moved ? (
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
            // Outside the canvas, so it can go anywhere in the window.
            <div
              {...detailsArea}
              ref={(element) => drag.attach(element, position, titlebarHeight)}
              role={placement ? "complementary" : "dialog"}
              aria-label={gt`Thread details`}
              data-workspace-focus-key={`details:${threadRef.environmentId}:${threadRef.threadId}`}
              className={cn(
                "fixed top-0 left-0 z-50 transition-transform duration-(--motion-quick) ease-out [-webkit-app-region:no-drag] data-dragging:transition-none motion-reduce:transition-none",
                unavailable && "invisible",
              )}
              style={{ width: placement?.width ?? "var(--thread-details-panel-width)" }}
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
        anchor={anchor}
        align="end"
        // Account for the find panel's 8px card padding.
        alignOffset={THREAD_DETAILS_CARD_GAP - 8}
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
