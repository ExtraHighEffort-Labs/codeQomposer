import { Collapsible } from "@base-ui/react/collapsible";
import {
  ArchiveIcon,
  AudioLinesIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  ClockIcon,
} from "lucide-react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { plural, part, useGT } from "gt-react";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { cn } from "~/lib/utils";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import {
  animateSidebarLayoutChanges,
  sidebarMarkerId,
  type SidebarListMarker,
} from "../Sidebar.logic";
import { SIDEBAR_SORTABLE_DRAG_DISABLED } from "./SidebarThreadRow";

function SortableSidebarMarker(props: {
  marker: SidebarListMarker;
  inline?: boolean;
  className?: string;
  children?: ReactNode;
  revealOverflow?: boolean;
  "data-testid"?: string;
}) {
  const { node, setNodeRef, transform, transition } = useSortable({
    id: sidebarMarkerId(props.marker),
    disabled: SIDEBAR_SORTABLE_DRAG_DISABLED,
    animateLayoutChanges: animateSidebarLayoutChanges,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the projected drop box inside the scroll viewport as drag transforms move it
  useLayoutEffect(() => {
    if (props.revealOverflow && transform?.y !== undefined) {
      node.current?.firstElementChild?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [node, props.revealOverflow, transform?.y]);
  const Marker = props.inline ? "div" : "li";
  return (
    <Marker
      ref={setNodeRef}
      data-thread-selection-safe
      data-testid={props["data-testid"]}
      className={cn("list-none", props.className)}
      style={{
        transform: CSS.Translate.toString(transform),
        transition: props.marker.endsWith("-placeholder") ? "none" : transition,
        visibility: transform?.scaleY === 0 ? "hidden" : undefined,
      }}
    >
      {props.children}
    </Marker>
  );
}

export function SidebarSectionPlaceholder(props: {
  marker: "active-placeholder" | "settled-placeholder";
  label: string;
  showHint: boolean;
  isDropTarget: boolean;
}) {
  return (
    <SortableSidebarMarker
      marker={props.marker}
      data-testid={`sidebar-${props.marker}`}
      className="relative mx-0.5 -mb-px h-0"
      // Revealing on every drag scrolls the list out from under the pointer.
      revealOverflow={
        props.marker === "settled-placeholder" && props.showHint && props.isDropTarget
      }
    >
      {props.showHint ? (
        <div
          className={cn(
            "absolute inset-x-0 top-0 flex h-9 items-center justify-center rounded-md border border-dashed border-sidebar-foreground/25 text-xs text-sidebar-foreground/80",
            props.isDropTarget && "border-primary/40 bg-primary/5 text-primary",
          )}
        >
          {props.label}
        </div>
      ) : null}
    </SortableSidebarMarker>
  );
}

export function SidebarDragBoundary(props: {
  marker: "pinned-header" | "pinned-divider";
  label: string;
  visible: boolean;
  isDropTarget: boolean;
}) {
  return (
    <SortableSidebarMarker
      marker={props.marker}
      data-testid={`sidebar-${props.marker}`}
      className={cn("pointer-events-none relative mx-0.5 -mb-px", props.visible ? "h-6" : "h-0")}
    >
      {props.visible ? (
        <div className="sidebar-drag-boundary-label absolute inset-x-2 top-1 flex h-4 items-center gap-2">
          <span
            className={cn(
              "shrink-0 text-xs font-medium",
              props.isDropTarget ? "text-primary" : "text-sidebar-foreground/80",
            )}
          >
            {props.label}
          </span>
          <span
            aria-hidden
            className={cn(
              "h-px flex-1",
              props.isDropTarget ? "bg-primary/50" : "bg-sidebar-foreground/25",
            )}
          />
        </div>
      ) : null}
    </SortableSidebarMarker>
  );
}

const drawerIcons = {
  working: AudioLinesIcon,
  snoozed: ClockIcon,
  settled: CircleCheckIcon,
  archive: ArchiveIcon,
};

export function ConversationDrawer({
  shelf,
  label,
  count,
  expanded,
  onToggle,
  isDropTarget,
  children,
  peek,
  placeholder,
}: {
  shelf: keyof typeof drawerIcons;
  label: string;
  count: number | null;
  expanded: boolean;
  onToggle: () => void;
  isDropTarget?: boolean;
  children: ReactNode;
  peek?: ReactNode;
  placeholder?: ReactNode;
}) {
  const section = useRef<HTMLLIElement>(null);
  const reveal = () => {
    const drawer = section.current;
    const scroll = drawer?.closest<HTMLElement>(".cq-library-drawers");
    if (!drawer || !scroll || !drawer.querySelector(".cq-drawer-trigger[aria-expanded=true]"))
      return;
    const top = drawer.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
    const bottom = top + drawer.offsetHeight - scroll.clientHeight;
    if (bottom > 0 || top < 0) scroll.scrollTop += Math.min(top, bottom);
  };
  const Icon = drawerIcons[shelf];
  const gt = useGT();
  const shortCount = new Intl.NumberFormat(useFormattingLocale(), {
    notation: "compact",
    maximumFractionDigits: 1,
  });
  const trigger = (
    <Collapsible.Trigger
      className="cq-drawer-trigger"
      aria-label={
        count
          ? gt`${plural(
              { count },
              {
                one: part`${{ label }}, ${{ count }} thread`,
                other: part`${{ label }}, ${{ count }} threads`,
              },
            )}`
          : undefined
      }
      data-sidebar-row={`shelf:${shelf}`}
      data-testid={`sidebar-${shelf}-shelf-toggle`}
      data-thread-selection-safe=""
      data-drop-target={isDropTarget || undefined}
    >
      <Icon aria-hidden size={17} />
      <span className="cq-drawer-name">
        <span>{label}</span>
        <small>{count ? shortCount.format(count) : null}</small>
      </span>
      <ChevronRightIcon size={14} aria-hidden />
    </Collapsible.Trigger>
  );
  return (
    <li ref={section} className="cq-library-drawer">
      <Collapsible.Root
        open={expanded}
        onOpenChange={(open) => {
          onToggle();
          if (open) requestAnimationFrame(reveal);
        }}
      >
        {shelf === "archive" ? (
          trigger
        ) : (
          <SortableSidebarMarker
            inline
            marker={`${shelf}-header`}
            data-testid={`sidebar-${shelf}-header`}
          >
            {trigger}
          </SortableSidebarMarker>
        )}
        {placeholder && <ul>{placeholder}</ul>}
        <Collapsible.Panel
          className="cq-drawer-panel"
          inert={!expanded}
          onTransitionEnd={(event) => {
            if (event.target === event.currentTarget && event.propertyName === "height") reveal();
          }}
        >
          <div>{!expanded && peek ? null : children}</div>
        </Collapsible.Panel>
        {!expanded ? peek : null}
      </Collapsible.Root>
    </li>
  );
}
