import { useState } from "react";
import { flushSync } from "react-dom";

import { cn } from "../../lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const REDACTED_TEXT_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

export function redactedPlaceholder(value: string): string {
  let state = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    state ^= value.charCodeAt(index);
    state = Math.imul(state, 0x01000193);
  }

  const nextChar = () => {
    state = Math.imul(state ^ (state >>> 13), 0x85ebca6b);
    state = Math.imul(state ^ (state >>> 16), 0xc2b2ae35);
    return REDACTED_TEXT_ALPHABET[Math.abs(state) % REDACTED_TEXT_ALPHABET.length] ?? "x";
  };

  return Array.from(value, (char) => {
    if (char === "@" || char === "." || char === "-" || char === "_") return char;
    return nextChar();
  }).join("");
}

export function RedactedSensitiveText(props: {
  readonly value: string | null | undefined;
  readonly ariaLabel: string;
  readonly revealTooltip: string;
  readonly hideTooltip: string;
  readonly className?: string;
}) {
  const [visibility, setVisibility] = useState<"hidden" | "hiding" | "revealed">("hidden");
  const revealed = visibility === "revealed";
  const value = props.value?.trim();
  const redacted = value ? redactedPlaceholder(value) : "";

  if (!value) return null;

  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          className={cn(
            "relative min-w-0 cursor-pointer rounded-sm font-mono text-2xs leading-normal text-muted-foreground outline-none after:absolute after:inset-x-0 after:-inset-y-1.5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            props.className,
          )}
          onClick={(event) => {
            if (!revealed) return setVisibility("revealed");
            const button = event.currentTarget;
            flushSync(() => setVisibility("hiding"));
            const finishHiding = () =>
              setVisibility((current) => (current === "hiding" ? "hidden" : current));
            const blur = button
              .getAnimations({ subtree: true })
              .find(
                (animation) =>
                  animation instanceof CSSTransition && animation.transitionProperty === "filter",
              );
            // Theme changes suppress the transition; a reversed one settles once revealed.
            if (blur) void blur.finished.then(finishHiding, finishHiding);
            else finishHiding();
          }}
          aria-label={props.ariaLabel}
        >
          {/* The blur stays off the button, so its focus ring is sharp. */}
          <span
            className={cn(
              "block overflow-hidden text-ellipsis transition motion-reduce:transition-none",
              revealed ? null : "select-none blur-xs",
            )}
          >
            {visibility === "hidden" ? redacted : value}
          </span>
        </button>
      }
      label={revealed ? props.hideTooltip : props.revealTooltip}
    />
  );
}
