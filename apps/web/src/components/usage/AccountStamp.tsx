import { useContext, useId, type ReactNode } from "react";
import { normalizeProviderAccentColor, type ProviderInstanceEntry } from "../../providerInstances";
import { ProviderMark } from "../runs/RunArt";
import { UsageConsoleContext } from "./consoleView";
import "./ConsoleArt.css";

type StampMotif = "sun" | "sail" | "pier" | "stars";

interface StampPalette {
  readonly tint: string;
  readonly ink: string;
  readonly motif: StampMotif;
}

const STAMP_PALETTES: readonly StampPalette[] = [
  { tint: "#163f3a", ink: "#91e1c9", motif: "sun" },
  { tint: "#3a2d18", ink: "#f1d198", motif: "sail" },
  { tint: "#22343c", ink: "#faf4e6", motif: "pier" },
  { tint: "#1f2650", ink: "#a9b4ff", motif: "stars" },
];

const PERFORATION_HOLES: readonly { readonly x: number; readonly y: number }[] = (() => {
  const holes: { x: number; y: number }[] = [];
  for (let x = 2; x <= 38; x += 4) {
    holes.push({ x, y: 0 }, { x, y: 48 });
  }
  for (let y = 2; y <= 46; y += 4) {
    holes.push({ x: 0, y }, { x: 40, y });
  }
  return holes;
})();

const SUN_RAYS: readonly string[] = Array.from({ length: 9 }, (_, index) => {
  const angle = (Math.PI * (index + 1)) / 10;
  return `M${(20 - Math.cos(angle) * 5.2).toFixed(2)} ${(34 - Math.sin(angle) * 5.2).toFixed(2)}L${(20 - Math.cos(angle) * 8.6).toFixed(2)} ${(34 - Math.sin(angle) * 8.6).toFixed(2)}`;
});

const STARS: readonly (readonly [number, number, number])[] = [
  [8, 27, 0.55],
  [12.5, 30.6, 0.4],
  [16, 26.2, 0.35],
  [25.5, 28.8, 0.5],
  [30.8, 26.4, 0.4],
  [33, 31, 0.35],
  [20, 30.4, 0.3],
];

function hashString(input: string): number {
  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function stampPaletteFor(entry: ProviderInstanceEntry): StampPalette {
  const hash = hashString(`${entry.driverKind}:${entry.instanceId}`);
  let base: StampPalette;
  switch (entry.driverKind) {
    case "claudeAgent":
    case "anthropic":
      if (entry.isDefault) {
        base = STAMP_PALETTES[0]!;
      } else {
        const order = [1, 0, 2, 3] as const;
        base = STAMP_PALETTES[order[hash % order.length]!]!;
      }
      break;
    case "codex":
    case "openai":
      if (entry.isDefault) {
        base = STAMP_PALETTES[2]!;
      } else {
        const order = [3, 1, 0, 2] as const;
        base = STAMP_PALETTES[order[hash % order.length]!]!;
      }
      break;
    case "antigravity":
      base = entry.isDefault
        ? STAMP_PALETTES[3]!
        : STAMP_PALETTES[([3, 2, 1, 0] as const)[hash % 4]!]!;
      break;
    default:
      base = STAMP_PALETTES[hash % STAMP_PALETTES.length]!;
      break;
  }

  const accent = normalizeProviderAccentColor(entry.accentColor);
  if (!accent) return base;
  return {
    tint: `color-mix(in srgb, ${accent} 30%, var(--uc-ink, #0e1922))`,
    ink: `color-mix(in srgb, ${accent} 44%, var(--uc-text, #faf4e6))`,
    motif: base.motif,
  };
}

function SeaWaves({ ink, from = 35.6 }: { ink: string; from?: number }) {
  return (
    <>
      {[0, 1, 2].map((index) => (
        <path
          key={index}
          d={`M6 ${from + index * 2.4}q1.75-1.1 3.5 0t3.5 0 3.5 0 3.5 0 3.5 0 3.5 0 3.5 0 3.5 0`}
          fill="none"
          stroke={ink}
          strokeOpacity={0.62 - index * 0.16}
          strokeWidth={0.5}
        />
      ))}
    </>
  );
}

function renderMotif(motif: StampMotif, ink: string): ReactNode {
  switch (motif) {
    case "sun":
      return (
        <>
          <g stroke={ink} strokeWidth={0.5} fill="none" strokeOpacity={0.7}>
            {SUN_RAYS.map((d) => (
              <path key={d} d={d} />
            ))}
            <path d="M16.2 34a3.8 3.8 0 0 1 7.6 0" />
          </g>
          <path d="M5 34H35" stroke={ink} strokeWidth={0.45} strokeOpacity={0.55} />
          <SeaWaves ink={ink} />
        </>
      );
    case "sail":
      return (
        <>
          <path
            d="M8 33.6c4-2.6 8-3.4 11-3.1"
            fill="none"
            stroke={ink}
            strokeWidth={0.45}
            strokeOpacity={0.45}
          />
          <path d="M24 33.4V25.6L28.6 33Z" fill={ink} fillOpacity={0.8} />
          <path d="M23.4 33.4V26.6L20 33Z" fill={ink} fillOpacity={0.45} />
          <path d="M19.6 34h9.6l-1.3 1.3h-7Z" fill={ink} fillOpacity={0.7} />
          <SeaWaves ink={ink} from={36.4} />
        </>
      );
    case "pier":
      return (
        <>
          <path
            d="M30 27.6L36 25.4M30 28.4L36 29"
            stroke={ink}
            strokeWidth={0.4}
            strokeOpacity={0.45}
          />
          <path d="M28.6 34V28.4h2.2V34Z" fill={ink} fillOpacity={0.75} />
          <path d="M28.2 28.4l1.5-1.6 1.5 1.6Z" fill={ink} fillOpacity={0.9} />
          <path d="M28.6 30.6h2.2" data-uc-stamp-band="" strokeWidth={0.55} />
          <path d="M5 34h20.6M25.6 34h9.4" stroke={ink} strokeWidth={0.45} strokeOpacity={0.55} />
          <path
            d="M9 34v-2.2M13 34v-2.2M17 34v-2.2M21 34v-2.2M8 31.8h15"
            stroke={ink}
            strokeWidth={0.4}
            strokeOpacity={0.5}
          />
          <SeaWaves ink={ink} />
        </>
      );
    case "stars":
      return (
        <>
          <g fill={ink}>
            {STARS.map(([cx, cy, r]) => (
              <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r={r} />
            ))}
          </g>
          <path
            d="M8 27L12.5 30.6L16 26.2M25.5 28.8L30.8 26.4L33 31"
            fill="none"
            stroke={ink}
            strokeWidth={0.3}
            strokeOpacity={0.45}
          />
          <path d="M5 34H35" stroke={ink} strokeWidth={0.45} strokeOpacity={0.55} />
          <SeaWaves ink={ink} />
        </>
      );
  }
}

export function AccountStamp({ entry, width }: { entry: ProviderInstanceEntry; width: number }) {
  const maskId = `uc-pf-${useId().replaceAll(":", "")}`;
  const view = useContext(UsageConsoleContext);
  const active = view?.active?.entry.instanceId === entry.instanceId;
  const palette = stampPaletteFor(entry);
  const markSize = Math.max(8, Math.round((width * 16) / 44));

  return (
    <span
      data-uc-stamp=""
      data-active={active || undefined}
      aria-hidden="true"
      style={{ width: `${width}px` }}
    >
      <svg data-uc-stamp-svg="" viewBox="0 0 44 52" aria-hidden="true" focusable="false">
        <defs>
          <mask id={maskId}>
            <rect width={40} height={48} data-uc-stamp-mask-keep="" />
            <g data-uc-stamp-mask-cut="">
              {PERFORATION_HOLES.map((hole) => (
                <circle key={`${hole.x}-${hole.y}`} cx={hole.x} cy={hole.y} r={1.5} />
              ))}
            </g>
          </mask>
        </defs>
        <g mask={`url(#${maskId})`}>
          <rect width={40} height={48} data-uc-stamp-margin="" />
          <rect x={3.4} y={3.4} width={33.2} height={41.2} fill={palette.tint} />
          <rect
            x={4.6}
            y={4.6}
            width={30.8}
            height={38.8}
            fill="none"
            stroke={palette.ink}
            strokeOpacity={0.32}
            strokeWidth={0.45}
          />
          {renderMotif(palette.motif, palette.ink)}
        </g>
      </svg>
      <span data-uc-stamp-mark="">
        <ProviderMark entry={entry} size={markSize} />
      </span>
      {active ? (
        <svg data-uc-stamp-postmark="" viewBox="0 0 44 52" aria-hidden="true" focusable="false">
          <g fill="none" stroke="var(--uc-mint, #91e1c9)" strokeLinecap="round">
            <circle cx={34} cy={41} r={9} strokeWidth={1.05} />
            <circle cx={34} cy={41} r={6.6} strokeWidth={0.55} strokeOpacity={0.8} />
            <path d="M29.6 39.4h8.8M29.2 42.6h9.6" strokeWidth={0.6} strokeOpacity={0.85} />
            <path
              d="M15 40.2q2-1.3 4 0t4 0 4 0M13 43.4q2-1.3 4 0t4 0 4 0"
              strokeWidth={0.7}
              strokeOpacity={0.7}
            />
          </g>
        </svg>
      ) : null}
    </span>
  );
}
