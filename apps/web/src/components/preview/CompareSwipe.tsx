import { useGT } from "gt-react";
import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, Scaling, Scan } from "lucide-react";
import { useEffect, useId, useRef, useState, type CSSProperties } from "react";

import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { clampPosition, swipeKeyPosition, swipeView, type SwipeSide } from "./CompareSwipe.logic";
import type { CompareImage } from "./compareTypes";
import "./CompareSwipe.css";

function SwipeTag({
  side,
  number,
  compact,
}: {
  side: SwipeSide;
  number: string;
  compact: boolean;
}) {
  const gt = useGT();
  return (
    <span data-cswipe="tag" data-side={side}>
      {compact ? (
        gt`V${{ number }}`
      ) : (
        <>
          <i aria-hidden />
          <b>
            {side === "before"
              ? gt({ context: "the older capture in a comparison" })`Before`
              : gt({ context: "the newer capture in a comparison" })`After`}
          </b>{" "}
          <span>{gt`Version ${{ number }}`}</span>
        </>
      )}
    </span>
  );
}

/**
 * Compact columns in Sizes share a device scale. Only the full Swipe view can fit two
 * different viewports to a common width.
 */
export function CompareSwipe({
  before,
  after,
  beforeVersion,
  afterVersion,
  position,
  onPosition,
  aligned,
  compact = false,
  onMatch,
  matching = false,
  focus = false,
}: {
  before: CompareImage | null;
  after: CompareImage | null;
  beforeVersion: number;
  afterVersion: number;
  position: number;
  onPosition: (value: number) => void;
  aligned: boolean;
  compact?: boolean | undefined;
  onMatch?: (() => void) | undefined;
  matching?: boolean | undefined;
  focus?: boolean | undefined;
}) {
  const gt = useGT();
  const [choice, setChoice] = useState<SwipeSide | "scaled">("scaled");
  const noteId = useId();
  // Focus inside moves to the new view's control when the old one unmounts.
  const [within, setWithin] = useState(false);
  const slider = useRef<HTMLInputElement>(null);
  const control = useRef<HTMLButtonElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves DOM focus into the comparison when the parent asks for it
  useEffect(() => {
    const target = slider.current ?? control.current;
    if (!focus || !target) return;
    // A delayed image must not take focus back from the filmstrip or another control.
    const active = document.activeElement;
    if (active === document.body || active === target.closest("dialog")) {
      target.focus({ preventScroll: true });
    }
  }, [focus]);

  const view = swipeView(before, after, aligned, !compact);
  const scaled = view.kind === "scaled" && choice === "scaled";
  const pair = (view.kind === "split" || scaled) && before && after ? { before, after } : null;
  const side: SwipeSide = before && (choice === "before" || !after) ? "before" : "after";
  const shown = pair ? pair[scaled ? view.taller : "after"] : side === "before" ? before : after;
  const only = before ?? after;
  const frames =
    view.kind === "scaled" && shown ? [shown] : [before, after].filter((entry) => entry !== null);
  const at = clampPosition(position);
  const percent = String(Math.round(at));
  const numbers = { before: String(beforeVersion), after: String(afterVersion) };
  const beforeWord = gt({ context: "the older capture in a comparison" })`Before`;
  const afterWord = gt({ context: "the newer capture in a comparison" })`After`;

  let note: string | null = null;
  if (view.kind === "none") {
    note = gt`Neither Version ${{ before: numbers.before }} nor Version ${{ after: numbers.after }} has a capture here.`;
  } else if (view.kind === "scaled" && before && after) {
    note = gt`Before ${{ beforeWidth: String(before.width) }} × ${{ beforeHeight: String(before.height) }} · After ${{ afterWidth: String(after.width) }} × ${{ afterHeight: String(after.height) }}. Details may not line up when scaled to the same width.`;
  } else if (view.kind === "apart") {
    if (only && (view.reason === "no-before" || view.reason === "no-after"))
      note = gt`Version ${{ missing: view.reason === "no-before" ? numbers.before : numbers.after }} has no ${{ width: String(only.width) }} px capture, so there is no divider here.`;
    else if (before && after && view.reason === "size")
      note = gt`Version ${{ before: numbers.before }} is ${{ beforeWidth: String(before.width) }} × ${{ beforeHeight: String(before.height) }} and Version ${{ after: numbers.after }} is ${{ afterWidth: String(after.width) }} × ${{ afterHeight: String(after.height) }}, so there is no divider here.`;
    else if (view.reason === "scroll")
      note = gt`Version ${{ before: numbers.before }} and Version ${{ after: numbers.after }} show different parts of the page, so there is no divider here.`;
    else if (view.reason === "scroll-unknown")
      note = gt`Version ${{ before: numbers.before }} and Version ${{ after: numbers.after }} may show different parts of the page, so there is no divider here.`;
    else
      note = gt`Version ${{ before: numbers.before }} and Version ${{ after: numbers.after }} can't be lined up exactly, so there is no divider here.`;
  }

  return (
    <div
      data-cswipe="root"
      data-compact={compact ? "" : undefined}
      data-view={view.kind}
      style={
        shown
          ? ({
              "--cswipe-w": String(shown.width),
              "--cswipe-h": String(shown.height),
              "--cswipe-mw": String(Math.max(...frames.map((entry) => entry.width))),
              "--cswipe-mh": String(Math.max(...frames.map((entry) => entry.height))),
            } as CSSProperties)
          : undefined
      }
      onFocus={() => setWithin(true)}
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (!(next instanceof Node) || !event.currentTarget.contains(next)) setWithin(false);
      }}
    >
      {shown && (
        <div data-cswipe="area">
          <div data-cswipe="stage" style={{ "--cswipe-pos": `${at}%` } as CSSProperties}>
            <div data-cswipe="frame">
              {pair ? (
                <>
                  <img
                    data-cswipe="layer"
                    data-side="after"
                    src={pair.after.src}
                    alt={gt`After, Version ${{ number: numbers.after }}`}
                    draggable={false}
                    decoding="async"
                  />
                  <img
                    data-cswipe="layer"
                    data-side="before"
                    src={pair.before.src}
                    alt={gt`Before, Version ${{ number: numbers.before }}`}
                    draggable={false}
                    decoding="async"
                  />
                  <span data-cswipe="half" data-side="before">
                    <SwipeTag side="before" number={numbers.before} compact={compact} />
                  </span>
                  <span data-cswipe="half" data-side="after">
                    <SwipeTag side="after" number={numbers.after} compact={compact} />
                  </span>
                  {!compact && !scaled && (
                    <span data-cswipe="chip">
                      <Scan aria-hidden />
                      {gt`Same viewport`}{" "}
                      <span>
                        {gt`${{ width: String(pair.after.width) }} × ${{ height: String(pair.after.height) }}`}
                      </span>
                    </span>
                  )}
                </>
              ) : (
                <>
                  <img
                    data-cswipe="still"
                    src={shown.src}
                    alt={
                      side === "before"
                        ? gt`Before, Version ${{ number: numbers.before }}`
                        : gt`After, Version ${{ number: numbers.after }}`
                    }
                    draggable={false}
                    decoding="async"
                  />
                  <SwipeTag side={side} number={numbers[side]} compact={compact} />
                </>
              )}
            </div>
            {pair && (
              <>
                <input
                  ref={slider}
                  data-cswipe="input"
                  type="range"
                  dir="ltr"
                  min={0}
                  max={100}
                  step="any"
                  value={at}
                  autoFocus={within}
                  aria-describedby={scaled ? noteId : undefined}
                  aria-label={
                    scaled
                      ? gt`Scaled divider: Before is Version ${{ before: numbers.before }}, After is Version ${{ after: numbers.after }}`
                      : gt`Divider: Before is Version ${{ before: numbers.before }}, After is Version ${{ after: numbers.after }}`
                  }
                  aria-valuetext={gt`${{ percent }}% Before`}
                  onChange={(event) => onPosition(clampPosition(event.currentTarget.valueAsNumber))}
                  onKeyDown={(event) => {
                    if (event.altKey || event.ctrlKey || event.metaKey) return;
                    const next = swipeKeyPosition(event.key, event.shiftKey, at);
                    if (next === null) return;
                    event.preventDefault();
                    event.stopPropagation();
                    onPosition(next);
                  }}
                  onDoubleClick={() => onPosition(50)}
                />
                <span data-cswipe="line" aria-hidden />
                <span data-cswipe="knob" aria-hidden>
                  <ChevronLeft data-side="before" strokeWidth={compact ? 2.6 : 2.4} />
                  {!compact && (
                    <span data-cswipe="grip">
                      <i />
                      <i />
                      <i />
                    </span>
                  )}
                  <ChevronRight data-side="after" strokeWidth={compact ? 2.6 : 2.4} />
                </span>
                {!compact && (
                  <>
                    <span data-cswipe="percent" aria-hidden>
                      {gt`${{ percent }}%`}
                    </span>
                    <span data-cswipe="keys" aria-hidden>
                      <kbd>
                        <ArrowLeft strokeWidth={2.2} />
                      </kbd>
                      <kbd>
                        <ArrowRight strokeWidth={2.2} />
                      </kbd>
                      {gt({ context: "keyboard hint: the arrow keys move the divider" })`Move`}
                      <i />
                      <kbd>Shift</kbd>
                      {gt({
                        context: "keyboard hint: with Shift the divider moves 10% at a time",
                      })`10% steps`}
                    </span>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      )}
      {note && (
        <div data-cswipe="note">
          <p id={noteId} role="status">
            {note}
          </p>
          {(view.kind === "apart" || view.kind === "scaled") && (
            <ToggleGroup
              data-cswipe="sides"
              aria-label={view.kind === "scaled" ? gt`Comparison view` : gt`Show one version`}
              value={[scaled ? "scaled" : side]}
              onValueChange={([next]) => {
                if (next === "before" || next === "after" || next === "scaled") setChoice(next);
              }}
            >
              <Toggle
                value="before"
                disabled={!before}
                ref={!scaled && side === "before" ? control : undefined}
                autoFocus={within && !scaled && side === "before"}
              >
                {beforeWord}
              </Toggle>
              {view.kind === "scaled" && <Toggle value="scaled">{gt`Scaled slider`}</Toggle>}
              <Toggle
                value="after"
                disabled={!after}
                ref={!scaled && side === "after" ? control : undefined}
                autoFocus={within && !scaled && side === "after"}
              >
                {afterWord}
              </Toggle>
            </ToggleGroup>
          )}
          {(onMatch || matching) && (
            <Button
              data-cswipe="match"
              variant="outline"
              size="sm"
              ref={view.kind === "none" ? control : undefined}
              autoFocus={within && view.kind === "none"}
              aria-disabled={matching || !onMatch || undefined}
              onClick={() => {
                if (!matching) onMatch?.();
              }}
            >
              {matching ? <Spinner aria-hidden /> : <Scaling aria-hidden />}
              {matching
                ? gt`Matching size…`
                : gt({ context: "button: captures the newest version at this size" })`Match size`}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
