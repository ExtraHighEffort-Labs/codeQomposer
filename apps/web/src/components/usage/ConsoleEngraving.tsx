import { useContext } from "react";
import { UsageConsoleContext, type ConsoleTab } from "./consoleView";
import "./ConsoleArt.css";

const W = 420;
const H = 56;
const IVORY = "var(--uc-text, #faf4e6)";
const QUIET = "var(--uc-dim, #a6b9bd)";
const GLASS = "var(--uc-mint, #91e1c9)";
const BRASS = "var(--uc-gold, #f1d198)";

const LH = { x: 104, base: 30, top: 10 } as const;
const PIER = { a: 138, b: 262, y: 40 } as const;
const HEADLAND_OUTLINE =
  "M60 40.6C66 39 70 35.6 76 34.2C80 31.8 85 30.4 92 30.2L120 29.6C126 29.8 129 31.6 132 34C135 36.4 137 38.8 140 40.4";
const TOWER_PATH = `M${LH.x - 5.2} ${LH.base}L${LH.x - 3.3} ${LH.top}H${LH.x + 3.3}L${LH.x + 5.2} ${LH.base}Z`;

const TAB_FRAME: Record<ConsoleTab, 1 | 2 | 3 | 4 | 5> = {
  accounts: 1,
  models: 2,
  limits: 3,
  context: 4,
  fallback: 5,
};

const FRAME_GLOW: Record<1 | 2 | 3 | 4 | 5, number> = {
  1: 0.9,
  2: 0.7,
  3: 0.8,
  4: 0.6,
  5: 1,
};

const FRAME_SWING: Record<1 | 2 | 3 | 4 | 5, number> = {
  1: 0,
  2: -2,
  3: 2.5,
  4: -1,
  5: 1.5,
};

const FRAME_DRIFT: Record<1 | 2 | 3 | 4 | 5, number> = {
  1: 0,
  2: -1.5,
  3: 1.5,
  4: -0.5,
  5: 1,
};

const FRAME_BOAT_X: Record<1 | 2 | 3 | 4 | 5, number> = {
  1: 296,
  2: 312,
  3: 329,
  4: 344,
  5: 358,
};

interface StrokeSpec {
  readonly d: string;
  readonly stroke: string;
  readonly strokeWidth: number;
  readonly strokeOpacity: number;
}

const f = (value: number): number => +value.toFixed(2);
const rnd = (seed: number): number => {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};
const edge = (x: number, a = 34, b = 46): number => Math.max(0, Math.min(1, x / a, (W - x) / b));

const CONTOURS: readonly StrokeSpec[] = (() => {
  const items: StrokeSpec[] = [];
  for (let k = 0; k < 4; k += 1) {
    const y = 33.5 + k * 1.7;
    items.push({
      d: `M${2 + k * 5} ${f(y + 2.4)}C${18 + k * 4} ${f(y - 2.6 + k * 0.4)} ${34 + k * 3} ${f(y - 3.2)} ${52 + k * 2} ${f(y - 0.6)}S70 ${f(y + 0.6)} ${78 - k * 2} ${f(y + 1.2)}`,
      stroke: QUIET,
      strokeWidth: 0.5,
      strokeOpacity: f(0.2 + k * 0.07),
    });
  }
  for (let k = 0; k < 4; k += 1) {
    const y = 36.6 - k * 0.05;
    items.push({
      d: `M${334 + k * 4} ${f(y + 0.4)}C${346 + k * 3} ${f(y - 4.6 + k * 1.1)} ${358 + k * 2} ${f(y - 5 + k * 1.2)} 367 ${f(y - 2.2 + k * 0.5)}S${382 - k} ${f(y - 3.6 + k * 0.9)} ${404 - k * 4} ${f(y + 0.4)}`,
      stroke: QUIET,
      strokeWidth: 0.5,
      strokeOpacity: f(0.16 + k * 0.06),
    });
  }
  const sky: readonly (readonly [number, number, number])[] = [
    [150, 7, 40],
    [176, 10.4, 52],
    [292, 6, 34],
    [318, 9.6, 46],
    [348, 4, 30],
  ];
  for (const [x, y, len] of sky) {
    items.push({
      d: `M${x} ${y}h${len}`,
      stroke: QUIET,
      strokeWidth: 0.45,
      strokeOpacity: f(0.12 * edge(x + len / 2)),
    });
  }
  return items;
})();

const HEADLAND_STROKES: readonly string[] = Array.from({ length: 15 }, (_, k) => {
  const x = 68 + k * 4.6 + rnd(k) * 1.6;
  const top = x < 92 ? 34.6 - (x - 68) * 0.16 : x < 122 ? 31.2 : 31.6 + (x - 122) * 0.5;
  return `M${f(x)} ${f(top + 0.8)}l${f(-1.6 - rnd(k + 9))} ${f(4.4 + rnd(k + 3) * 2)}`;
});

const TOWER_HATCH: readonly string[] = [0, 1, 2, 3].map((k) => {
  const t = 0.3 + k * 0.17;
  return `M${f(LH.x + 3.3 * t)} ${LH.top + 1.2}L${f(LH.x + 5.2 * t)} ${LH.base - 0.6}`;
});

const TOWER_BANDS: readonly string[] = (
  [
    [15.5, 17.6],
    [22.4, 24.6],
  ] as const
).map(([y1, y2]) => {
  const at = (y: number) => 3.3 + ((5.2 - 3.3) * (y - LH.top)) / (LH.base - LH.top);
  return `M${f(LH.x - at(y1))} ${y1}H${f(LH.x + at(y1))}L${f(LH.x + at(y2))} ${y2}H${f(LH.x - at(y2))}Z`;
});

const PIER_PILINGS: readonly { readonly x: number; readonly refl: number }[] = (() => {
  const list: { x: number; refl: number }[] = [];
  for (let px = PIER.a + 4, k = 0; px <= PIER.b; px += 8, k += 1) {
    list.push({ x: px, refl: f(1.2 + rnd(k) * 1.4) });
  }
  return list;
})();

const PIER_BRACES: readonly string[] = (() => {
  const list: string[] = [];
  for (let px = PIER.a + 4; px < PIER.b - 6; px += 16) {
    list.push(`M${px} ${PIER.y + 4.2}L${px + 8} ${PIER.y + 1}L${px + 16} ${PIER.y + 4.2}`);
  }
  return list;
})();

const WATER_SEGMENTS: readonly StrokeSpec[] = (() => {
  const items: StrokeSpec[] = [];
  let y = 38.2;
  let row = 0;
  while (y < 55.5) {
    let x = 4 + rnd(row * 3.1) * 14;
    let seg = 0;
    while (x < W - 6) {
      const len = 5 + rnd(row * 17 + seg) * (12 + row * 1.5);
      const gap = 2 + rnd(row * 29 + seg * 3) * 6;
      const mid = x + len / 2;
      const hidden = y < 40.8 && x > 56 && x < 140;
      const opacity = (0.22 + row * 0.035) * edge(mid);
      if (!hidden && opacity > 0.03) {
        items.push({
          d: `M${f(x)} ${f(y)}h${f(len)}`,
          stroke: GLASS,
          strokeWidth: 0.5,
          strokeOpacity: f(Math.min(opacity, 0.62)),
        });
      }
      x += len + gap;
      seg += 1;
    }
    row += 1;
    y += 1.15 + row * 0.16;
  }
  return items;
})();

const SPARKS: readonly (readonly [number, number])[] = [
  [176, 44.2],
  [212, 47.6],
  [248, 43.6],
  [286, 50.4],
  [322, 45.2],
  [366, 49],
  [52, 47],
];

const BIRDS: readonly (readonly [number, number, number, number])[] = [
  [170, 16, 1, 0.7],
  [181, 11.6, 0.8, 0.6],
  [194, 18.4, 0.7, 0.5],
  [230, 13, 0.6, 0.4],
  [384, 20, 0.7, 0.45],
  [30, 22, 0.6, 0.35],
];

const BEAM_RAYS: readonly (readonly [number, number, number])[] = [
  [-6, 58, 0.4],
  [-1, 76, 0.5],
  [4, 64, 0.4],
  [9, 44, 0.28],
  [186, 40, 0.32],
  [180, 52, 0.38],
  [174, 36, 0.26],
];

export function ConsoleEngraving() {
  const view = useContext(UsageConsoleContext);
  const frame = TAB_FRAME[view?.tab ?? "accounts"];
  const glow = FRAME_GLOW[frame];
  const swing = FRAME_SWING[frame];
  const drift = FRAME_DRIFT[frame];
  const boatX = FRAME_BOAT_X[frame];
  const boatY = 45.6;
  const beamCenterY = LH.top - 3.4;

  return (
    <svg
      data-uc-engraving=""
      width={W}
      height={H}
      viewBox={`0 0 ${W} ${H}`}
      aria-hidden="true"
      focusable="false"
    >
      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        {CONTOURS.map((item) => (
          <path
            key={item.d}
            d={item.d}
            stroke={item.stroke}
            strokeWidth={item.strokeWidth}
            strokeOpacity={item.strokeOpacity}
          />
        ))}
      </g>

      <g>
        <path
          d="M307.6 10.4a4.8 4.8 0 1 0 0 9.2a3.7 3.7 0 1 1 0-9.2z"
          fill={BRASS}
          fillOpacity={0.85}
        />
        {[0, 1, 2].map((k) => (
          <circle
            key={k}
            cx={306}
            cy={15}
            r={f(7.4 + k * 2.6)}
            fill="none"
            stroke={BRASS}
            strokeWidth={0.4}
            strokeOpacity={f(0.2 - k * 0.05)}
          />
        ))}
      </g>

      <g fill="none" stroke={IVORY} strokeWidth={0.55} strokeLinecap="round" strokeLinejoin="round">
        {BIRDS.map(([x, y, z, opacity]) => (
          <path
            key={`${x}-${y}`}
            d={`M${x} ${y}q${f(1.5 * z)} ${f(-1.6 * z)} ${f(3 * z)} 0q${f(1.5 * z)} ${f(-1.6 * z)} ${f(3 * z)} 0`}
            strokeOpacity={opacity}
          />
        ))}
      </g>

      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        {WATER_SEGMENTS.map((item) => (
          <path
            key={item.d}
            d={item.d}
            stroke={item.stroke}
            strokeWidth={item.strokeWidth}
            strokeOpacity={item.strokeOpacity}
          />
        ))}
      </g>

      <g
        fill="none"
        stroke={BRASS}
        strokeWidth={0.45}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeDasharray="1.6 2.2"
      >
        {BEAM_RAYS.map(([deg, length, opacity]) => {
          const angle = ((deg + swing) * Math.PI) / 180;
          return (
            <path
              key={`${deg}-${length}`}
              d={`M${f(LH.x + Math.cos(angle) * 4.6)} ${f(beamCenterY + Math.sin(angle) * 4.6)}L${f(LH.x + Math.cos(angle) * length)} ${f(beamCenterY + Math.sin(angle) * length)}`}
              strokeOpacity={opacity}
            />
          );
        })}
      </g>

      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        {[0, 1, 2, 3, 4, 5, 6].map((k) => {
          const y = 42 + k * 1.9;
          const width = 1.6 + k * 0.9;
          const x = LH.x + drift * (k / 6) - width / 2 + (k % 2 ? 0.8 : -0.6);
          return (
            <path
              key={k}
              d={`M${f(x)} ${f(y)}h${f(width)}`}
              stroke={BRASS}
              strokeWidth={0.55}
              strokeOpacity={f(0.55 - k * 0.05)}
            />
          );
        })}
        {SPARKS.map(([x, y]) => (
          <g key={`${x}-${y}`} stroke={GLASS}>
            <path d={`M${x - 2.2} ${y}h4.4`} strokeWidth={0.7} strokeOpacity={f(0.85 * edge(x))} />
            <path d={`M${x + 3.6} ${y}h1`} strokeWidth={0.6} strokeOpacity={f(0.6 * edge(x))} />
          </g>
        ))}
      </g>

      <g>
        <path d={`${HEADLAND_OUTLINE}Z`} fill={QUIET} fillOpacity={0.08} />
        <path
          d={HEADLAND_OUTLINE}
          fill="none"
          stroke={QUIET}
          strokeWidth={0.8}
          strokeOpacity={0.85}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <g fill="none" stroke={QUIET} strokeWidth={0.45} strokeOpacity={0.45} strokeLinecap="round">
          {HEADLAND_STROKES.map((d) => (
            <path key={d} d={d} />
          ))}
        </g>
        <path d="M116 29.6v-4.4h8.6v4.4z" fill={IVORY} fillOpacity={0.14} />
        <path
          d="M116 29.6v-4.4h8.6v4.4M115 25.4l5.3-3.6 5.3 3.6"
          fill="none"
          stroke={IVORY}
          strokeWidth={0.65}
          strokeOpacity={0.85}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M119.6 29.6v-2.2h1.6v2.2"
          fill="none"
          stroke={IVORY}
          strokeWidth={0.5}
          strokeOpacity={0.7}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path d="M122.4 26.4h1.2v1.2h-1.2z" fill={BRASS} fillOpacity={0.9} />
      </g>

      <g>
        <path d={TOWER_PATH} fill={IVORY} fillOpacity={0.16} />
        <g fill="none" stroke={IVORY} strokeWidth={0.35} strokeOpacity={0.42} strokeLinecap="round">
          {TOWER_HATCH.map((d) => (
            <path key={d} d={d} />
          ))}
        </g>
        {TOWER_BANDS.map((d) => (
          <path key={d} d={d} fill={BRASS} fillOpacity={0.55} />
        ))}
        <path
          d={TOWER_PATH}
          fill="none"
          stroke={IVORY}
          strokeWidth={0.8}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d={`M${LH.x - 0.9} ${LH.base}v-2.6h1.8v2.6`}
          fill="none"
          stroke={IVORY}
          strokeWidth={0.5}
          strokeOpacity={0.8}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d={`M${LH.x - 5} ${LH.top}h10M${LH.x - 4.6} ${LH.top - 0.1}v-1.4M${LH.x + 4.6} ${LH.top - 0.1}v-1.4M${LH.x - 4.6} ${LH.top - 1.2}h9.2`}
          fill="none"
          stroke={IVORY}
          strokeWidth={0.6}
          strokeOpacity={0.9}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle
          cx={LH.x}
          cy={beamCenterY}
          r={f(4.4 + glow * 1.6)}
          fill={BRASS}
          fillOpacity={f(0.06 + glow * 0.06)}
        />
        <path d={`M${LH.x - 2.4} ${LH.top - 1.2}v-4.4h4.8v4.4z`} fill={BRASS} fillOpacity={0.95} />
        <path
          d={`M${LH.x - 2.4} ${LH.top - 1.2}v-4.4h4.8v4.4M${LH.x} ${LH.top - 5.6}v4.4`}
          fill="none"
          stroke={IVORY}
          strokeWidth={0.45}
          strokeOpacity={0.7}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d={`M${LH.x - 3.2} ${LH.top - 5.6}L${LH.x} ${LH.top - 8.6}L${LH.x + 3.2} ${LH.top - 5.6}z`}
          fill={IVORY}
          fillOpacity={0.85}
        />
        <path
          d={`M${LH.x} ${LH.top - 8.6}v-1.2`}
          fill="none"
          stroke={IVORY}
          strokeWidth={0.55}
          strokeLinecap="round"
        />
      </g>

      <g fill="none" stroke={QUIET} strokeLinecap="round" strokeLinejoin="round">
        <path d={`M${PIER.a} ${PIER.y}H${PIER.b}`} strokeWidth={0.85} strokeOpacity={0.9} />
        <path
          d={`M${PIER.a + 2} ${PIER.y - 2.6}H${PIER.b - 1}`}
          strokeWidth={0.45}
          strokeOpacity={0.55}
        />
        {PIER_PILINGS.map(({ x, refl }) => (
          <g key={x}>
            <path
              d={`M${x} ${PIER.y - 2.6}V${PIER.y + 5.6}`}
              strokeWidth={0.6}
              strokeOpacity={0.8}
            />
            <path d={`M${x} ${PIER.y + 6.8}v${refl}`} strokeWidth={0.45} strokeOpacity={0.35} />
          </g>
        ))}
        {PIER_BRACES.map((d) => (
          <path key={d} d={d} strokeWidth={0.35} strokeOpacity={0.32} />
        ))}
        <path d={`M${PIER.b - 3} ${PIER.y - 2.6}v-7.2`} strokeWidth={0.6} strokeOpacity={0.85} />
        <path d={`M${PIER.b - 4.6} ${PIER.y - 9.8}h3.2`} strokeWidth={0.5} strokeOpacity={0.8} />
        <circle cx={PIER.b - 3} cy={PIER.y - 10.9} r={1.15} fill={BRASS} stroke="none" />
      </g>

      <g>
        <path
          d={`M${boatX - 5.4} ${boatY}h10.8l-2 2h-6.8z`}
          fill={QUIET}
          fillOpacity={0.6}
          stroke={IVORY}
          strokeWidth={0.55}
          strokeOpacity={0.9}
          strokeLinejoin="round"
        />
        <path
          d={`M${boatX} ${boatY - 0.6}V${boatY - 11}L${boatX + 5} ${boatY - 0.6}z`}
          fill={IVORY}
          fillOpacity={0.9}
        />
        <path
          d={`M${boatX - 0.7} ${boatY - 0.6}V${boatY - 8.6}L${boatX - 4.2} ${boatY - 0.6}z`}
          fill={IVORY}
          fillOpacity={0.55}
        />
        <path
          d={`M${boatX} ${boatY}V${boatY - 11.6}`}
          fill="none"
          stroke={IVORY}
          strokeWidth={0.45}
          strokeLinecap="round"
        />
        <path d={`M${boatX} ${boatY - 11.6}l1.8 .6-1.8 .6z`} fill={BRASS} />
        <path
          d={`M${boatX - 7} ${boatY + 2.4}h-6M${boatX - 9} ${boatY + 4}h-8`}
          fill="none"
          stroke={GLASS}
          strokeWidth={0.45}
          strokeOpacity={0.5}
          strokeLinecap="round"
        />
        <path
          d={`M${boatX + 0.4} ${boatY + 2.8}v3.6M${boatX + 1.8} ${boatY + 3.2}v2`}
          fill="none"
          stroke={IVORY}
          strokeWidth={0.4}
          strokeOpacity={0.3}
          strokeLinecap="round"
        />
      </g>
    </svg>
  );
}
