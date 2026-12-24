import "./InboxReel.css";

import { useGT } from "gt-react";
import {
  ArrowLeft,
  ArrowRight,
  CircleAlert,
  CircleCheck,
  Clock3,
  MessageCircleQuestion,
  Monitor,
  PencilLine,
  ShieldCheck,
} from "lucide-react";
import {
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type Ref,
} from "react";

import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import { observeResize } from "../../lib/observeResize";
import { usePendingUserInputAnswers } from "../../questionAttachments";
import type { AttentionKind } from "../../state/attention";
import { InboxScene } from "./InboxArt";
import { InboxButton } from "./InboxControls";
import { centreAfterScroll, drawnCards, offsetToReveal } from "./InboxReel.logic";

export interface InboxReelRow {
  key: string;
  projectKey: string;
  project: string;
  machine: string;
  title: string;
  kind: AttentionKind;
  /** Why it waits, its outcome in History, or only the time it returns when snoozed. */
  summary: string;
  timestamp: string;
  draftKey?: string;
  history?: boolean;
  snoozed?: boolean;
}

export function InboxDraft({ draftKey }: { draftKey: string }) {
  const gt = useGT();
  const started = usePendingUserInputAnswers((answers) =>
    Object.values(answers[draftKey] ?? {}).some(
      (answer) =>
        answer.selectedOptionValues?.length ||
        answer.customAnswer?.trim() ||
        answer.attachmentCount,
    ),
  );
  if (!started) return null;
  return (
    <span data-fi-draft>
      <PencilLine size={13} aria-hidden />
      {gt`Draft`}
    </span>
  );
}

export function InboxAge({ timestamp }: { timestamp: string }) {
  const age = useRelativeTimeState(timestamp);
  if (age.status !== "relative") return null;
  return (
    <time dateTime={timestamp}>
      <span aria-hidden>{age.value}</span>
      <span className="sr-only">{age.label}</span>
    </time>
  );
}

function ReelCard({
  row,
  index,
  count,
  selected,
  compact,
  onPick,
  ref,
}: {
  row: InboxReelRow;
  index: number;
  count: number;
  selected: boolean;
  compact: boolean;
  onPick: () => void;
  ref: Ref<HTMLButtonElement> | undefined;
}) {
  const gt = useGT();
  const stopped = row.kind === "failed" || row.kind === "limited";
  const kind = stopped
    ? gt`Stopped`
    : row.kind === "approval"
      ? gt`Approval`
      : row.kind === "question"
        ? gt`Question`
        : gt`Guest message`;
  const Icon = row.history
    ? CircleCheck
    : row.snoozed
      ? Clock3
      : stopped
        ? CircleAlert
        : row.kind === "approval"
          ? ShieldCheck
          : MessageCircleQuestion;
  const tone = row.history ? "done" : row.snoozed ? "later" : stopped ? "stopped" : row.kind;
  const summary = row.snoozed ? gt`Snoozed until ${{ time: row.summary }}` : row.summary;
  const draft = row.draftKey && <InboxDraft draftKey={row.draftKey} />;
  const title = (
    <strong data-fi-name dir="auto">
      {row.title}
    </strong>
  );
  return (
    <li aria-setsize={count} aria-posinset={index + 1} style={{ gridColumnStart: index + 1 }}>
      <button
        type="button"
        ref={ref}
        data-inbox-row={row.key}
        data-fi-tone={tone}
        aria-current={selected || undefined}
        tabIndex={selected ? 0 : -1}
        onClick={onPick}
      >
        <span data-fi-art aria-hidden>
          <InboxScene projectKey={row.projectKey} kind="tile" />
        </span>
        {compact ? (
          <span data-fi-copy>
            <span data-fi-project dir="auto">
              {row.project}
            </span>
            {title}
            <span data-fi-state>
              <span data-fi-kind>
                <Icon size={14} aria-hidden />
                {row.snoozed ? (
                  <>
                    <span aria-hidden>{row.summary}</span>
                    <span className="sr-only">{summary}</span>
                  </>
                ) : (
                  <span>{row.history ? summary : kind}</span>
                )}
              </span>
              {draft}
              {!row.snoozed && <InboxAge timestamp={row.timestamp} />}
            </span>
          </span>
        ) : (
          <span data-fi-copy>
            <span data-fi-state>
              <span data-fi-kind>
                <Icon size={14} aria-hidden />
                <span>{kind}</span>
              </span>
              {draft}
              <InboxAge timestamp={row.timestamp} />
            </span>
            {title}
            <span data-fi-summary dir="auto">
              {summary}
            </span>
            <span data-fi-project>
              <Monitor size={14} aria-hidden />
              <span dir="auto">
                {row.project} · {row.machine}
              </span>
            </span>
          </span>
        )}
      </button>
    </li>
  );
}

export function InboxReel({
  rows,
  position,
  compact,
  onSelect,
  onOpen,
}: {
  rows: readonly InboxReelRow[];
  position: number;
  compact: boolean;
  onSelect: (index: number) => void;
  onOpen: (index: number) => void;
}) {
  const gt = useGT();
  const strip = useRef<HTMLUListElement>(null);
  const current = useRef<HTMLButtonElement>(null);
  const focused = useRef(false);
  const count = rows.length;
  const empty = count === 0;
  const selected = Math.max(0, Math.min(position, count - 1));
  const spot = `${selected}:${rows[selected]?.key}`;
  const [view, setView] = useState({ spot, centre: selected });
  // Until the strip is scrolled by hand, it draws the cards around the selected one.
  const centre = view.spot === spot ? view.centre : selected;

  const reveal = useEffectEvent((behavior: ScrollBehavior) => {
    const list = strip.current;
    if (!list?.clientWidth) return;
    const left = offsetToReveal(list, count, selected);
    const far = Math.abs(left - list.scrollLeft) > list.clientWidth;
    list.scrollTo({ left, behavior: far ? "instant" : behavior });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the browser owns the scroll offset and focus, and both follow the selected card.
  useLayoutEffect(() => {
    reveal("auto");
    const active = document.activeElement;
    // A focused card that was just removed leaves focus on the body.
    const lost = focused.current && (!active || active === document.body);
    if (lost || strip.current?.contains(active)) current.current?.focus({ preventScroll: true });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A new selection, or a new place for the same one, brings the strip and focus along.
  }, [spot]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only ResizeObserver reports a new strip size, which moves every card.
  useLayoutEffect(() => {
    if (empty || !strip.current) return;
    return observeResize(strip.current, () => reveal("instant"));
  }, [empty]);

  function go(index: number) {
    if (index !== selected && rows[index]) onSelect(index);
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
      return;
    const next =
      event.key === "ArrowLeft"
        ? selected - 1
        : event.key === "ArrowRight"
          ? selected + 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? count - 1
              : null;
    if (next === null) return;
    event.preventDefault();
    go(next);
  }

  if (empty) return null;
  return (
    <div
      role="group"
      aria-label={gt`Requests`}
      data-fi-reel
      data-compact={compact || undefined}
      onKeyDown={onKeyDown}
    >
      {count > 1 && (
        <InboxButton
          icon={ArrowLeft}
          label={gt`Previous item`}
          className=""
          data-fi-nav="previous"
          aria-disabled={selected === 0}
          onClick={() => go(selected - 1)}
        />
      )}
      <div data-fi-band>
        <ul
          ref={strip}
          style={{ "--fi-count": count } as CSSProperties}
          onFocus={() => {
            focused.current = true;
          }}
          onBlur={() => {
            focused.current = false;
          }}
          onScroll={(event) => {
            const next = centreAfterScroll(event.currentTarget, count, centre);
            if (next !== centre) setView({ spot, centre: next });
          }}
        >
          {drawnCards(count, centre, selected).map((index) => {
            const row = rows[index]!;
            return (
              <ReelCard
                key={row.key}
                ref={index === selected ? current : undefined}
                row={row}
                index={index}
                count={count}
                selected={index === selected}
                compact={compact}
                onPick={() => (compact || index === selected ? onOpen : onSelect)(index)}
              />
            );
          })}
        </ul>
      </div>
      {count > 1 && (
        <InboxButton
          icon={ArrowRight}
          label={gt`Next item`}
          className=""
          data-fi-nav="next"
          aria-disabled={selected === count - 1}
          onClick={() => go(selected + 1)}
        />
      )}
    </div>
  );
}
