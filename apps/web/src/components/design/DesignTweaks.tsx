import type { DesignToken } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { type ReactNode, useEffect, useEffectEvent, useId, useRef, useState } from "react";

import { type HsvColor, hexToHsv, hsvToHex } from "~/lib/color";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { ColorHueSlider, ColorSaturationValuePlane } from "../ui/color-picker";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import {
  formatTokenLength,
  isTokenValue,
  parseTokenLength,
  tokenLabel,
  tokenLengthRange,
  type TweakKind,
} from "./designTokens.logic";

interface TweakTarget {
  /** The design's revision the shown values come from. */
  readonly revision: number;
  /** Shows a value on the page without saving it; null goes back to the saved one. */
  readonly onPreview: (name: string, value: string | null) => void;
  /**
   * Saves one value as one undo step. Answers the revision that has it, or null if none does.
   * `replaces` holds the values the control showed while the new one was chosen.
   */
  readonly onCommit: (
    name: string,
    value: string,
    replaces: readonly string[],
  ) => Promise<number | null>;
  /** The newest value of a variable is saved, so it needs no preview any more. */
  readonly onSettled: (name: string, value: string) => void;
}

type TweakToken = DesignToken & { readonly kind: TweakKind };

/** The design's variables, tried live on the page and saved when the hand lets go. */
export function DesignTweaks({
  tokens,
  ...target
}: TweakTarget & { readonly tokens: readonly DesignToken[] }) {
  const gt = useGT();
  const shown = tokens.filter(({ kind }) => kind !== "other");
  // An older server does not say, and then every variable counts as used.
  const used = shown.filter((token) => token.used !== false);
  const unused = shown.filter((token) => token.used === false);
  return (
    <section
      aria-label={gt`Tweaks`}
      className="flex max-h-2/5 flex-none flex-col gap-3 overflow-y-auto border-t border-border bg-background px-3 py-2 text-xs"
    >
      {shown.length === 0 ? (
        <p className="text-muted-foreground">
          {gt`This design has no colors, sizes or fonts to adjust yet.`}
        </p>
      ) : (
        <TweakGroups tokens={used} {...target} />
      )}
      {unused.length > 0 ? (
        <Collapsible>
          <CollapsibleTrigger className="group flex items-center gap-1 rounded-sm font-semibold text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
            <ChevronRightIcon
              aria-hidden="true"
              className="size-3.5 rtl:rotate-180 group-data-panel-open:rotate-90"
            />
            {gt`Not used on this page`}
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <div className="flex flex-col gap-3 pt-2">
              <p className="text-muted-foreground">
                {gt`This page does not use these variables, so changing them does not change how it looks.`}
              </p>
              <TweakGroups tokens={unused} {...target} />
            </div>
          </CollapsiblePanel>
        </Collapsible>
      ) : null}
    </section>
  );
}

/** A control for each color, font and size. */
export function TweakGroups({
  tokens,
  ...target
}: TweakTarget & { readonly tokens: readonly DesignToken[] }) {
  const gt = useGT();
  const groups = [
    { kind: "color", label: gt`Colors`, Control: ColorTweak },
    { kind: "font", label: gt`Fonts`, Control: FontTweak },
    { kind: "length", label: gt`Sizes`, Control: LengthTweak },
  ] as const;
  return groups.map(({ kind, label, Control }) => {
    const own = tokens.filter((token): token is TweakToken => token.kind === kind);
    return own.length === 0 ? null : (
      <div key={kind} role="group" aria-label={label} className="flex flex-col gap-1.5">
        <h3 className="font-semibold">{label}</h3>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,10rem),1fr))] gap-x-4 gap-y-2">
          {own.map((token) => (
            <Control key={token.name} token={token} {...target} />
          ))}
        </div>
      </div>
    );
  });
}

/** One variable between its first change and its save. */
function useTweak(token: TweakToken, { revision, onPreview, onCommit, onSettled }: TweakTarget) {
  const { name, kind, value: saved } = token;
  const latest = useRef<string | null>(null);
  const commits = useRef(0);
  const replaces = useRef<readonly string[]>([]);
  const [draft, setDraft] = useState<string | null>(null);
  /** The revision that has the draft. The draft covers until the design's own state gets there. */
  const [settledAt, setSettledAt] = useState<number | null>(null);
  if (settledAt !== null && revision >= settledAt) {
    setSettledAt(null);
    setDraft(null);
  }
  const dropPreview = useEffectEvent(() => {
    if (latest.current !== null) onPreview(name, null);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- takes a value that was never saved off the sandboxed page when its control goes away
  useEffect(() => () => dropPreview(), []);
  const change = (next: string) => {
    if (latest.current === null) replaces.current = draft === null ? [saved] : [saved, draft];
    latest.current = next;
    setSettledAt(null);
    setDraft(next);
    // Half-typed text shows the saved value, never an earlier keystroke.
    onPreview(name, isTokenValue(kind, next) ? next.trim() : null);
  };
  const commit = async () => {
    const next = latest.current;
    if (next === null || !isTokenValue(kind, next)) return;
    latest.current = null;
    const value = next.trim();
    // Once something was sent, `saved` may be behind it. Sending what is saved changes nothing.
    if (commits.current === 0 && value === saved) {
      setDraft(null);
      onPreview(name, null);
      return;
    }
    commits.current += 1;
    const own = commits.current;
    const savedAt = await onCommit(name, value, replaces.current);
    // A newer change saves itself.
    if (own !== commits.current || latest.current !== null) return;
    if (savedAt !== null) {
      onSettled(name, value);
      setSettledAt(savedAt);
    } else {
      setDraft(null);
      onPreview(name, null);
    }
  };
  return {
    value: draft ?? saved,
    invalid: draft !== null && !isTokenValue(kind, draft),
    change,
    commit: () => void commit(),
  };
}

type Tweak = ReturnType<typeof useTweak>;

function TweakField({
  token,
  labelId,
  children,
}: {
  readonly token: TweakToken;
  readonly labelId?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col justify-end gap-1">
      <span id={labelId} dir="ltr" className="wrap-anywhere">
        {tokenLabel(token.name)}
      </span>
      <div className="flex min-w-0 items-center gap-2">{children}</div>
    </div>
  );
}

function ValueInput({ label, tweak }: { readonly label: string; readonly tweak: Tweak }) {
  return (
    <Input
      size="compact"
      font="mono"
      spellCheck={false}
      aria-label={label}
      aria-invalid={tweak.invalid || undefined}
      value={tweak.value}
      onChange={(event) => tweak.change(event.currentTarget.value)}
      onBlur={tweak.commit}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing) tweak.commit();
      }}
    />
  );
}

function LengthTweak({ token, ...target }: TweakTarget & { readonly token: TweakToken }) {
  const gt = useGT();
  const tweak = useTweak(token, target);
  const label = tokenLabel(token.name);
  // Half-typed text has no length yet, so the slider waits where it was.
  const length = parseTokenLength(tweak.value) ?? parseTokenLength(token.value);
  // The ends stay put while a value moves between them, or the thumb would jump after each save.
  const [range, setRange] = useState(() => length && tokenLengthRange(length));
  if (length && (range === null || length.amount < range.min || length.amount > range.max))
    setRange(tokenLengthRange(length));
  return (
    <TweakField token={token}>
      {length && range ? (
        <span className="flex min-w-0 flex-1">
          <input
            type="range"
            className="h-6 w-full min-w-0 cursor-pointer accent-primary"
            aria-label={label}
            aria-valuetext={tweak.value}
            min={range.min}
            max={range.max}
            step={range.step}
            value={length.amount}
            onChange={(event) =>
              tweak.change(
                formatTokenLength({ amount: event.currentTarget.valueAsNumber, unit: length.unit }),
              )
            }
            onPointerUp={tweak.commit}
            onPointerCancel={tweak.commit}
            onKeyUp={tweak.commit}
            onBlur={tweak.commit}
          />
        </span>
      ) : null}
      <span className={length && range ? "w-20 flex-none" : "min-w-0 flex-1"}>
        <ValueInput label={gt`${{ label }} value`} tweak={tweak} />
      </span>
    </TweakField>
  );
}

/** Any color a browser can draw, as hex. Null for one that depends on the page, such as `var()`. */
function colorToHex(value: string): string | null {
  if (!isTokenValue("color", value) || /var\(|currentcolor/i.test(value)) return null;
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.fillStyle = value;
  context.fillRect(0, 0, 1, 1);
  const [red = 0, green = 0, blue = 0, alpha = 255] = context.getImageData(0, 0, 1, 1).data;
  const channels = alpha === 255 ? [red, green, blue] : [red, green, blue, alpha];
  return `#${channels.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}

function ColorTweak({ token, ...target }: TweakTarget & { readonly token: TweakToken }) {
  const gt = useGT();
  const tweak = useTweak(token, target);
  const label = tokenLabel(token.name);
  return (
    <TweakField token={token}>
      <Popover
        onOpenChange={(open) => {
          if (!open) tweak.commit();
        }}
      >
        <PopoverTrigger
          render={
            <Button
              size="xs"
              variant="outline"
              aria-label={gt`${{ label }}: ${{ value: tweak.value }}. Change color`}
            />
          }
        >
          <span
            aria-hidden="true"
            className="size-3.5 rounded-full border border-border forced-color-adjust-none"
            style={{ backgroundColor: tweak.value }}
          />
          <span dir="ltr" className="max-w-24 truncate font-mono">
            {tweak.value}
          </span>
        </PopoverTrigger>
        <PopoverPopup side="top" align="end" padding="none" aria-label={label}>
          <ColorPanel label={label} tweak={tweak} />
        </PopoverPopup>
      </Popover>
    </TweakField>
  );
}

function ColorPanel({ label, tweak }: { readonly label: string; readonly tweak: Tweak }) {
  const gt = useGT();
  const { value } = tweak;
  const [shown, setShown] = useState(() => {
    const hex = colorToHex(value);
    return { value, alpha: hex?.slice(7) ?? "", hsv: hexToHsv(hex ?? "#000000") };
  });
  // Typed here, undone or changed by the agent. A color this panel made keeps its exact hue.
  if (shown.value !== value) {
    const hex = colorToHex(value);
    setShown({ value, alpha: hex?.slice(7) ?? "", hsv: hex ? hexToHsv(hex) : shown.hsv });
  }
  const change = (hsv: HsvColor) => {
    const next = `${hsvToHex(hsv.h, hsv.s, hsv.v)}${shown.alpha}`;
    setShown({ value: next, alpha: shown.alpha, hsv });
    tweak.change(next);
  };
  return (
    <div className="flex w-56 flex-col gap-3 p-3" onKeyUp={tweak.commit}>
      <ColorSaturationValuePlane
        label={label}
        value={shown.hsv}
        onChange={change}
        onInteractionEnd={tweak.commit}
      />
      <ColorHueSlider
        label={gt`${{ label }} hue`}
        value={shown.hsv.h}
        onChange={(h) => change({ ...shown.hsv, h })}
        onInteractionEnd={tweak.commit}
      />
      <div onKeyUp={(event) => event.stopPropagation()}>
        <ValueInput label={gt`${{ label }} value`} tweak={tweak} />
      </div>
    </div>
  );
}

function FontTweak({ token, ...target }: TweakTarget & { readonly token: TweakToken }) {
  const gt = useGT();
  const labelId = useId();
  const tweak = useTweak(token, target);
  // A design has no network, so only fonts that machines already have can show.
  const fonts = [
    { value: 'system-ui, -apple-system, "Segoe UI", sans-serif', label: gt`System` },
    { value: 'Optima, Candara, "Noto Sans", sans-serif', label: gt`Humanist` },
    { value: "Avenir, Montserrat, Corbel, sans-serif", label: gt`Geometric` },
    { value: 'Georgia, "Times New Roman", serif', label: gt`Serif` },
    { value: '"Iowan Old Style", "Palatino Linotype", Palatino, serif', label: gt`Bookish` },
    { value: 'Rockwell, "Rockwell Nova", "Roboto Slab", serif', label: gt`Slab` },
    { value: 'ui-monospace, Menlo, "Cascadia Code", Consolas, monospace', label: gt`Monospace` },
  ];
  const items = fonts.some(({ value }) => value === tweak.value)
    ? fonts
    : [{ value: tweak.value, label: tweak.value.split(",")[0]!.replace(/["']/g, "") }, ...fonts];
  return (
    <TweakField token={token} labelId={labelId}>
      <span className="min-w-0 flex-1">
        <Select
          items={items}
          value={tweak.value}
          onValueChange={(next) => {
            if (typeof next !== "string") return;
            tweak.change(next);
            tweak.commit();
          }}
        >
          <SelectTrigger size="xs" aria-labelledby={labelId}>
            <SelectValue />
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            {items.map(({ value, label }) => (
              <SelectItem key={value} value={value}>
                <span style={{ fontFamily: value }}>{label}</span>
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </span>
    </TweakField>
  );
}
