import { ChevronRightIcon } from "lucide-react";
import { useId, useLayoutEffect, useRef, type ComponentProps, type ReactNode } from "react";
import { cn } from "../../lib/utils";

/** Groups may span virtualized timeline items. Each part owns its trailing space. */
export function WorkLogBlock({
  layout = "standalone",
  continues = false,
  children,
}: {
  layout?: "standalone" | "group-header" | "group-content";
  continues?: boolean | undefined;
  children: ReactNode;
}) {
  return (
    <div
      className={
        layout === "group-header"
          ? "mh-act-head pb-0"
          : continues
            ? "pb-0"
            : layout === "group-content"
              ? "pb-1"
              : "pb-2"
      }
    >
      {children}
    </div>
  );
}

/** The rows a group opens to, on a rail under the group's icon. */
export function WorkLogList({ children }: { children: ReactNode }) {
  return <div className="mh-act-group flex flex-col">{children}</div>;
}

type RowContent = {
  icon?: ReactNode;
  /** Colors the icon. The row's words say the same. */
  state?: "running" | "failed" | undefined;
  label: ReactNode;
  /** Links right after the label. They sit outside a toggle, which would hide them from assistive tech. */
  beside?: ReactNode;
  trailing?: ReactNode;
  wrapLabel?: boolean;
};

type LineProps = Omit<ComponentProps<"div">, "className" | "style" | "children">;

function WorkLogLine({
  icon,
  state,
  label,
  beside,
  trailing,
  wrapLabel,
  ...lineProps
}: RowContent & LineProps) {
  const name = (
    <>
      {icon ? (
        <span className="mh-act-icon" data-state={state}>
          {icon}
        </span>
      ) : null}
      <div
        // A wrapped label with no spaces still has to break, or the lane clips it unmarked.
        className={cn(
          "mh-act-label",
          wrapLabel ? "wrap-anywhere" : "truncate [&_*]:whitespace-nowrap",
        )}
      >
        {label}
      </div>
    </>
  );
  return (
    <div
      {...(beside ? {} : lineProps)}
      className="mh-act-line select-none [&_*]:select-none"
      data-wrap={wrapLabel ? "" : undefined}
    >
      {beside ? (
        <>
          <div {...lineProps} className="mh-act-toggle">
            {name}
          </div>
          <div className="me-auto flex max-w-1/2 shrink-0 flex-wrap items-baseline gap-x-1.5">
            {beside}
          </div>
        </>
      ) : (
        name
      )}
      {trailing}
    </div>
  );
}

export function WorkLogChevron({ open }: { open: boolean }) {
  return (
    <span className="mh-act-chev" data-open={open ? "" : undefined} aria-hidden>
      <ChevronRightIcon />
    </span>
  );
}

const rowClassName = "mh-act group/timeline-row";

export function WorkLogButton({
  icon,
  state,
  label,
  trailing,
  wrapLabel = false,
  ...buttonProps
}: RowContent & Omit<ComponentProps<"button">, "className" | "style" | "children">) {
  return (
    <button {...buttonProps} type="button" className={rowClassName} data-interactive="">
      <WorkLogLine
        icon={icon}
        state={state}
        label={label}
        trailing={trailing}
        wrapLabel={wrapLabel}
      />
    </button>
  );
}

type RowProps = Omit<ComponentProps<"div">, "className" | "style"> & {
  toggle?: LineProps | undefined;
};

/**
 * Div disclosure permits selectable detail and nested actions. `toggle` goes on
 * the header line only: assistive tech hides a button's children.
 */
export function WorkLogRow({
  icon,
  state,
  label,
  beside,
  trailing,
  wrapLabel = false,
  toggle,
  children,
  ...rowProps
}: RowContent & RowProps) {
  const detailsId = useId();
  return (
    <div
      {...rowProps}
      className={rowClassName}
      data-interactive={rowProps.onClick === undefined ? undefined : ""}
      data-open={toggle?.["aria-expanded"] === true ? "" : undefined}
    >
      <WorkLogLine
        aria-controls={toggle ? detailsId : undefined}
        {...toggle}
        icon={icon}
        state={state}
        label={label}
        beside={beside}
        trailing={trailing}
        wrapLabel={wrapLabel}
      />
      {toggle ? (
        <div id={detailsId} className="mh-act-details">
          {children}
        </div>
      ) : (
        children
      )}
    </div>
  );
}

const LIVE_EDGE_PX = 4;

export function WorkLogDetails({
  children,
  kind = "text",
  followLive = false,
}: {
  children: ReactNode;
  kind?: "text" | "panel" | "compact-panel" | "media";

  followLive?: boolean;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const atLiveEdgeRef = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pins the scroller's scrollTop to the bottom after each commit while following live output
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (followLive && atLiveEdgeRef.current && scroller) {
      scroller.scrollTop = scroller.scrollHeight;
    }
  });
  return (
    <div
      ref={scrollerRef}
      onScroll={(event) => {
        const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
        atLiveEdgeRef.current = scrollHeight - scrollTop - clientHeight <= LIVE_EDGE_PX;
      }}
      className="mh-act-body"
      data-kind={kind}
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      {children}
    </div>
  );
}
