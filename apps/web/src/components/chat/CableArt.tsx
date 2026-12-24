import { memo, useId, useState, type CSSProperties, type ReactNode } from "react";

type CableArtPhase = "team" | "project" | "context" | "access" | "saved";
type Point = readonly [x: number, y: number];
type Sprite = readonly [x: number, y: number, size: number];
type Segment = readonly [start: Point, c1: Point, c2: Point, end: Point];
type Contour = readonly [d: string, offsets: ReadonlyArray<number>];
type Rope = readonly [from: Point, to: Point];

// How far setup has come: a later phase keeps what earlier phases put in place.
const RANK: Readonly<Record<CableArtPhase, number>> = {
  team: 0,
  project: 1,
  context: 2,
  access: 3,
  saved: 4,
};

const round = (n: number) => Math.round(n * 100) / 100;
const sec = (n: number) => round(n) + "s";
const at = ([x, y]: Point) => round(x) + " " + round(y);
const nums = (text: string) =>
  text
    .trim()
    .split(/\s+/)
    .map((p) => p.split(",").map(Number));
const pts = (text: string) => nums(text).map(([x, y]): Point => [x!, y!]);
const sprites = (text: string) => nums(text).map(([x, y, size]): Sprite => [x!, y!, size!]);
const poly = (list: ReadonlyArray<Point>) => "M" + list.map(at).join("L") + "Z";
const line = (list: ReadonlyArray<Point>) => "M" + list.map(at).join("L");
// Integer hash jitter in [0, 1): generated woods look hand-placed yet render identically everywhere.
const jitter = (i: number) => (Math.imul(i + 11, 2654435761) >>> 0) / 4294967296;
const delay = (when: number) => ({ "--cqart-at": sec(when) }) as CSSProperties;

function spark(x: number, y: number, r: number) {
  const k = r * 0.24;
  return `M${at([x, y - r])}L${at([x + k, y - k])} ${at([x + r, y])} ${at([x + k, y + k])} ${at([x, y + r])} ${at([x - k, y + k])} ${at([x - r, y])} ${at([x - k, y - k])}Z`;
}

// Catmull-Rom through the points as cubic Béziers: one segment per gap, so segment i starts at point i.
function spline(list: ReadonlyArray<Point>, closed?: boolean) {
  const n = list.length;
  const pick = (i: number) => list[closed ? (i + n) % n : Math.min(n - 1, Math.max(0, i))]!;
  return Array.from({ length: closed ? n : n - 1 }, (_, i): Segment => {
    const [a, b, c, d] = [pick(i - 1), pick(i), pick(i + 1), pick(i + 2)];
    return [
      b,
      [b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6],
      [c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6],
      c,
    ];
  });
}
const curve = (segs: ReadonlyArray<Segment>, closed?: boolean) =>
  "M" +
  at(segs[0]![0]) +
  segs.map(([, a, b, c]) => `C${at(a)} ${at(b)} ${at(c)}`).join("") +
  (closed ? "Z" : "");
const blob = (list: ReadonlyArray<Point>) => curve(spline(list, true), true);

// A brush stroke along mostly level points: `w` deep in the middle, thin at both ends.
function brush(text: string, w: number) {
  const list = pts(text);
  const half = (i: number) => (w / 2) * Math.sin((Math.PI * i) / (list.length - 1));
  const under = list.map(([x, y], i): Point => [x, y + half(i)]).slice(1, -1);
  return blob([...list.map(([x, y], i): Point => [x, y - half(i)]), ...under.reverse()]);
}

// Height of a crest line at x, by straight runs between its points.
function ground(list: ReadonlyArray<Point>) {
  return (x: number) => {
    let i = 1;
    while (i < list.length - 1 && list[i]![0] < x) i++;
    const [[x0, y0], [x1, y1]] = [list[i - 1]!, list[i]!];
    return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0 || 1);
  };
}

const SUN = [300, 42] as const;

// The near track rope sags gently from the valley station's bay, through the gondola's carriage and out past the
// top edge. `ropeAt` seats a point on it; the haul rope runs HAUL below.
const ROPE = { a: [124, 88], b: [540, -44], sag: 3 } as const;
const SPAN = ROPE.b[0] - ROPE.a[0];
const ropeAt = (x: number): Point => {
  const t = (x - ROPE.a[0]) / SPAN;
  return [x, ROPE.a[1] + (ROPE.b[1] - ROPE.a[1]) * t + 4 * ROPE.sag * t * (1 - t)];
};
const tiltAt = (x: number) => {
  const t = (x - ROPE.a[0]) / SPAN;
  return (Math.atan((ROPE.b[1] - ROPE.a[1] + 4 * ROPE.sag * (1 - 2 * t)) / SPAN) * 180) / Math.PI;
};
const ropePath = (drop: number) =>
  `M${at([ROPE.a[0], ROPE.a[1] + drop])}Q${at([(ROPE.a[0] + ROPE.b[0]) / 2, (ROPE.a[1] + ROPE.b[1]) / 2 + 2 * ROPE.sag + drop])} ${at([ROPE.b[0], ROPE.b[1] + drop])}`;
const HAUL = 2.5;
// The carriage always comes to rest here, so the gondola hangs in front of the sun. CAR scales the gondola's own units.
const PIVOT = ropeAt(SUN[0]);
const TILT = round(tiltAt(SUN[0]));
const CAR = 1.1;

const STARS = sprites(
  "16,14,.55 38,30,.6 56,8,.7 84,20,.5 110,7,.6 176,7,.65 196,20,.5 216,6,.6 232,40,.45 254,13,.7 270,4,.5 246,28,.5 330,10,.6 344,24,.5 360,6,.7 376,30,.55 394,13,.6 410,26,.5 432,6,.6 470,6,.65 486,22,.55 504,10,.6 316,4,.5 380,44,.45",
);
const SPARKLES = [spark(68, 15, 2.3), spark(226, 18, 2.6), spark(492, 34, 2.2)];

const CONTOURS: Readonly<Record<"west" | "east", ReadonlyArray<Contour>>> = {
  west: [
    ["M-6 18C14 10 30 27 52 23S86 4 118 9", [0, 5.5, 11, 16.5]],
    ["M-6 56C9 50 22 63 40 60S62 47 84 49", [0, 5.5, 11]],
  ],
  east: [
    ["M430 10C446 18 462 5 480 11S510 27 528 15", [0, 5.5, 11, 16.5]],
    ["M470 56C482 50 492 60 504 56S516 48 528 49", [0, 5.5, 11]],
  ],
};

const RANGE_RIDGE = pts(
  "170,100 182,90 194,82 206,75.4 217,70 226,66 233,63.2 239,61.4 244,60.6 249,62 254,64.6 260,67 268,68.8 278,69.8 288,70 298,69.6 308,68.6 318,67 328,64.6 337,61.8 345,59 351,57.2 356,56.4 361,57.8 367,60.6 375,64.4 385,69.2 397,75 411,82 426,90 440,100",
);
const RANGE = poly(RANGE_RIDGE);
const RANGE_SNOW =
  "M244 60.6L249 62 247.4 63.4 245.8 62.6 244.2 64.4 242.6 62.8 240.6 63.6 239 61.4ZM356 56.4L361 57.8 359.2 59.2 357.6 58.4 356 60.2 354.4 58.6 352.4 59.4 351 57.2Z";

// Each massif: its ridge, the faces turned from the low sun, a snowline, snow gullies and the rim the sun lights.
type Massif = {
  key: string;
  rock: string;
  ridge: ReadonlyArray<Point>;
  shade: string;
  snow: string;
  gullies: readonly [lit: string, shaded: string];
  rim: string;
};
const above = (zig: ReadonlyArray<Point>) =>
  poly([[zig[0]![0] - 6, -10], ...zig, [zig[zig.length - 1]![0] + 6, -10]]);
const MASSIFS: ReadonlyArray<Massif> = [
  {
    key: "w",
    rock: "var(--cqart-rock)",
    ridge: pts(
      "-6,100 4,92.6 14,85.4 24,78.4 34,71.6 44,65 53,59 61,53.8 69,49.4 76,45.8 82,43.2 87,41.8 91,42.6 95,40.4 100,36.6 106,32 112,27.6 118,23.6 124,20 130,17 135,14.8 140,13.6 144,14.4 148,12.6 152,11.4 156,11 160,12.4 164,14.6 169,17.8 174,21.4 180,25.2 186,28.8 192,32.4 198,36 203,38.6 207,39.2 211,37.4 214.6,36.2 218,37.8 222,41.2 227,45.4 233,50.4 240,55.6 247,60.6 254,65.4 261,69.8 268,74.2 276,79 284,83.8 291,88.6 298,93.6 304,100",
    ),
    shade:
      poly(
        pts(
          "156,-10 156,11 154.6,18 157,25 153.4,33 156.6,42 151.6,53 154.4,64 148.6,76 151,88 146,104 -10,104 -10,-10",
        ),
      ) + poly(pts("174,21.4 180,25.2 178.4,32 182.4,39 178.6,47 183,56 176.6,48 174,40 176,32")),
    snow: above(
      pts(
        "96,47 100,43.2 103.6,46.8 107,41.8 110.6,45.8 114,40.6 117.6,44.8 121,39.4 124.6,43.8 128,38.4 131.6,42.8 135,37.6 138.6,42.2 142,37 145.6,41.6 149,36.4 152.6,41.2 156,36 159.6,40.8 163,36.6 166.6,41.4 170,37.8 173.6,42.6 177,39.4 180.6,44 184,41 188,45.6 192,43 196,47.6 200,44.6 204,47.4 208,43.8 212,46.4 216,42.6 220,46.2 224,44.2 228,48.8",
      ),
    ),
    gullies: [
      "M162 41L166 51 172.6 60 168 50.4 165 41ZM236 53L240 61.4 246.4 68 242 59.8 239.6 53Z",
      "M138 42L134.6 53 129 62.6 136 54.4 141.4 42ZM120 44L116.6 53.4 111 60.8 118.4 54.4 123.4 44ZM104 46L100.4 54 95.4 60 102.4 55 107 46Z",
    ],
    rim: line(
      pts(
        "156,11 160,12.4 164,14.6 169,17.8 174,21.4 180,25.2 186,28.8 192,32.4 198,36 203,38.6 207,39.2 211,37.4 214.6,36.2 218,37.8 222,41.2 227,45.4 233,50.4 240,55.6 247,60.6 254,65.4 261,69.8 268,74.2 276,79 284,83.8",
      ),
    ),
  },
  {
    key: "e",
    rock: "var(--cqart-rock-2)",
    ridge: pts(
      "316,100 323,93.6 330,87.6 337,82 344,76.8 351,72 358,67.6 365,63.6 372,60 379,56.8 385,54.4 390,53 394,52.6 398,50.6 402,47.6 406,44.4 410,41.8 414,40 418,39.2 422,38.8 426,38.4 429,37.6 432,35.4 435,32.2 438,28.6 441,24.8 444,20.8 447,17 450,13.8 453,11.6 456,10.8 459,12 462,14.6 465,17.8 469,21.8 473,26.4 478,31.6 483,37 489,43 495,49.4 502,56 509,62.8 516,70 524,78 528,84 528,100",
    ),
    shade:
      poly(
        pts(
          "456,-10 456,10.8 457.4,18 454.6,25 458,33 455,42 459,51 456,61 460,72 457,84 461,104 530,104 530,-10",
        ),
      ) + poly(pts("398,50.6 402,47.6 400.6,54 404,61 400.4,68 403.6,76 398.6,68 397.4,60 399,54")),
    snow: above(
      pts(
        "400,50.6 404,46.6 407.6,50 411,45.4 414.6,49.2 418,44.8 421.6,48.4 425,43.6 428.6,47.6 432,42.6 435.6,46.8 439,41.4 442.6,46.2 446,40.6 449.6,45.4 453,40.2 456.6,45.2 460,40.8 463.6,45.8 467,42.2 470.6,47.2 474,43.8 478,48.8 482,46 486,51 490,48.4 494,53",
      ),
    ),
    gullies: [
      "M438 47L433.4 57.6 426 66.4 434.8 59 441.4 47ZM418 49L413.6 58 407.4 65 415.6 59 421 49Z",
      "M466 46L470.4 56 477.6 64.4 472.4 55 469.4 46Z",
    ],
    rim: line(
      pts(
        "456,10.8 453,11.6 450,13.8 447,17 444,20.8 441,24.8 438,28.6 435,32.2 432,35.4 429,37.6 426,38.4 422,38.8 418,39.2 414,40 410,41.8 406,44.4 402,47.6 398,50.6 394,52.6 390,53 385,54.4 379,56.8 372,60 365,63.6 358,67.6 351,72 344,76.8",
      ),
    ),
  },
];

// The glacier pours off the west massif's sunlit flank into the lake: a tongue that narrows as it bends down from the
// snowfield, cracked across by crevasses. `flow` gives each centre point its width and its normal.
const FLOW = sprites(
  "181,30,21 184.6,40,19.4 190,49.6,17.4 198.4,58.4,15.8 208.4,66.6,14.6 217.8,75,13.8 224.8,83.6,13.6 229.2,92,14.6 230.8,101.4,16.4",
);
const flow = FLOW.map(([x, y, w], i) => {
  const [a, b] = [FLOW[Math.max(0, i - 1)]!, FLOW[Math.min(FLOW.length - 1, i + 1)]!];
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return { x, y, w, nx: -(b[1] - a[1]) / len, ny: (b[0] - a[0]) / len };
});
const edge = (side: number) =>
  flow.map(({ x, y, w, nx, ny }): Point => [x + nx * side * (w / 2), y + ny * side * (w / 2)]);
const GLACIER = blob([...edge(1), ...edge(-1).reverse()]);
// The shaded west side widens through the bend and narrows again toward the snout.
const SHADE = [0, 0, 0, 0.9, 2, 2.7, 2.4, 1.7, 1.2];
const GLACIER_SHADE = blob([
  ...edge(1).slice(3),
  ...flow
    .map(({ x, y, w, nx, ny }, i): Point => [
      x + nx * (w / 2 - SHADE[i]!),
      y + ny * (w / 2 - SHADE[i]!),
    ])
    .slice(3)
    .reverse(),
]);
// Short crevasses where the ice tumbles through the bend
const CREVASSES = flow
  .slice(2, 5)
  .flatMap(({ x, y, w, nx, ny }, i) =>
    [i % 2 ? -0.2 : 0.17, i % 2 ? 0.21 : -0.15].map((off, k) => {
      const r = w * (k ? 0.13 : 0.19);
      const [cx, cy] = [x + nx * off * w, y + ny * off * w];
      return `M${at([cx - nx * r, cy - ny * r])}Q${at([cx + ny * 1.2, cy - nx * 1.2])} ${at([cx + nx * r, cy + ny * r])}`;
    }),
  )
  .join("");
// Below the icefall the tongue flattens into ogives: bands bowed downhill, wider than the ice so its outline trims them.
const OGIVES = [5.2, 6.1, 7]
  .map((f) => {
    const [a, b] = [flow[Math.floor(f)]!, flow[Math.floor(f) + 1]!];
    const mix = (key: keyof typeof a) => a[key] + (b[key] - a[key]) * (f % 1);
    const [x, y, w] = [mix("x"), mix("y"), mix("w")];
    const len = Math.hypot(mix("nx"), mix("ny"));
    const [nx, ny] = [mix("nx") / len, mix("ny") / len];
    const side = (s: number, k: number): Point => [
      x + nx * k * (w / 2 + 1) + ny * s,
      y + ny * k * (w / 2 + 1) - nx * s,
    ];
    const bow = (s: number): Point => [x + ny * (s + w * 0.62), y - nx * (s + w * 0.62)];
    return `M${at(side(0, 1))}Q${at(bow(0))} ${at(side(0, -1))}L${at(side(1.3, -1))}Q${at(bow(1.8))} ${at(side(1.3, 1))}Z`;
  })
  .join("");
// The ice cliff where the tongue meets the water, scored by meltwater; both are cut to the tongue's outline.
const SNOUT = "M196 96.2H270V100H196Z";
const CALVING = Array.from({ length: 9 }, (_, i) =>
  line([
    [217.4 + i * 3.3, 96.8],
    [217.4 + i * 3.3, 99.4],
  ]),
).join("");

const HILL_W = pts(
  "-8,103 2,95 12,89.4 24,85 38,82 52,80.2 66,79.2 80,79 94,79.6 108,80.8 122,82.6 136,85 150,87.8 164,91 178,94.2 190,97 200,99.4 208,102",
);
const HILL_E = pts(
  "316,103 324,97 334,92.6 346,89.6 360,87.8 374,86.8 388,86.4 402,86.6 416,87.2 430,88.2 444,89.6 458,91.4 472,93.6 486,96.2 500,99 514,101.6 528,103",
);
const HILL_W_LIT = poly(
  pts(
    "80,79 94,79.6 108,80.8 122,82.6 136,85 150,87.8 164,91 178,94.2 162,92.6 148,89.6 134,87 120,84.8 106,83 92,81.8",
  ),
);
const HILL_E_LIT = poly(
  pts(
    "324,97 334,92.6 346,89.6 360,87.8 374,86.8 388,86.4 402,86.6 388,88.4 374,88.8 360,89.8 347,91.6 336,94.4",
  ),
);

// Dark woods along a crest: a serrated mass of pine tips, a row of trees in front of it.
function forest(crest: ReadonlyArray<Point>, x0: number, x1: number, seed: number) {
  const step = 2.7;
  const tall = 7.4;
  const y = ground(crest);
  const top: Array<Point> = [];
  for (let x = x0, i = seed; x <= x1; x += step, i++) {
    const h = tall * (0.66 + 0.5 * jitter(i));
    const g = y(x) + 1.2;
    top.push(
      [x - step / 2, g - h * 0.34],
      [x - step * 0.2, g - h * 0.62],
      [x - step * 0.12, g - h * 0.6],
      [x, g - h],
    );
    top.push([x + step * 0.12, g - h * 0.6], [x + step * 0.2, g - h * 0.62]);
  }
  const last = top[top.length - 1]![0] + step * 0.3;
  return poly([[x0 - step / 2, y(x0) + 9], ...top, [last, y(last) - 1], [last, y(last) + 9]]);
}
function rows(
  crest: ReadonlyArray<Point>,
  x0: number,
  x1: number,
  { step, k, sink, seed }: { step: number; k: number; sink: number; seed: number },
) {
  const y = ground(crest);
  const out: Array<Sprite> = [];
  for (let x = x0, i = seed; x <= x1; x += step, i++)
    out.push([
      round(x + (jitter(i + 40) - 0.5) * step * 0.5),
      round(y(x) + sink),
      round(k * (0.82 + 0.4 * jitter(i + 90))),
    ]);
  return out;
}
const WOODS = [
  forest(HILL_W, 0, 206, 3),
  forest(HILL_E, 316, 346, 61) + forest(HILL_E, 400, 530, 83),
] as const;
const LAKE_TOP = 99.2;

const KNOLL = pts(
  "-8,96 6,94.6 22,94.6 40,95.6 58,96.8 76,97.8 96,98.4 116,98.8 136,99.4 152,100.4 164,102.4 174,105.6 182,110 188,116 192,124 194,134 194,152 -8,152",
);
const KNOLL_LIT = poly(
  pts(
    "6,94.6 22,94.6 40,95.6 58,96.8 76,97.8 96,98.4 116,98.8 136,99.4 152,100.4 164,102.4 174,105.6 162,104.4 150,102.6 134,101.4 114,100.8 94,100.4 74,99.8 56,98.8 38,97.6 20,96.8",
  ),
);
const BANK = pts(
  "424,152 425,140 428,130 433,121.6 440,115.4 449,110.6 460,107.4 474,105.4 490,104.6 528,104.4 528,152",
);
const BANK_LIT = poly(
  pts(
    "433,121.6 440,115.4 449,110.6 460,107.4 474,105.4 490,104.6 528,104.4 528,106.6 490,106.8 474,107.6 461,109.6 450,112.8 442,117.2",
  ),
);
const SAND =
  brush("152,102.4 162,104.6 171,108 179,112.6 185,118.4", 1.6) +
  brush("427,129 430,122.4 436,116.6 444,111.6", 1.2);

const PINES = {
  west: rows(HILL_W, 6, 74, { step: 6.4, k: 0.5, sink: 3, seed: 7 }).concat(
    rows(HILL_W, 150, 204, { step: 6, k: 0.46, sink: 2.6, seed: 21 }),
  ),
  east: rows(HILL_E, 318, 344, { step: 6.4, k: 0.44, sink: 2.6, seed: 31 }).concat(
    rows(HILL_E, 402, 524, { step: 6.6, k: 0.5, sink: 3, seed: 47 }),
  ),
  knoll: sprites(
    "20,95.6,1.04 30,95.2,1.3 40,96.2,1.1 50,96.6,1.42 60,97.2,1.06 69,97.6,1.24 178,109,.82 186,114.2,1.02",
  ),
  front: sprites("2,112,1.52 14,118.4,1.94 27,124.8,1.6"),
  bank: sprites(
    "437,119,1.16 447,113.8,1.52 457,110.6,1.26 467,108.8,1.72 478,107.8,1.34 489,107.4,1.62 500,107.6,1.22 511,108.4,1.5 443,130,1.08 455,126.6,.92",
  ),
  shore: sprites("332,97.6,.3 337,97.2,.36 341,97.6,.28"),
};

// The woods double in the lake as dark teeth below the far shore.
function glass(x0: number, x1: number, seed: number) {
  const top: Array<Point> = [];
  for (let x = x0, i = seed; x <= x1; x += 3.4, i++)
    top.push([x, LAKE_TOP + 0.6], [x + 1.7, LAKE_TOP + 3 + 4.4 * jitter(i)]);
  return poly([[x0, LAKE_TOP], ...top, [x1 + 1.7, LAKE_TOP]]);
}
const WOODS_GLASS = glass(0, 206, 5) + glass(316, 344, 13) + glass(400, 528, 29);
// The summits upside down in the water, squashed as a calm lake seen from low down would show them.
const mirror = (list: ReadonlyArray<Point>) =>
  list.map(([x, y]): Point => [x, LAKE_TOP + (LAKE_TOP - y) * 0.3]);
const PEAKS_GLASS = [RANGE_RIDGE, ...MASSIFS.map((m) => m.ridge)]
  .map((list) => poly(mirror(list)))
  .join("");
const ICE_GLASS = blob(mirror([...edge(1).slice(3), ...edge(-1).slice(3).reverse()]));
const CURRENTS =
  brush("140,104.6 168,106.6 198,107.6 226,107.6", 1.6) +
  brush("330,104.6 360,106.8 394,107.8 428,107", 1.8) +
  brush("200,116.4 236,118.6 274,119.2 312,118.2", 1.7) +
  brush("340,121.4 376,123.4 414,123.6", 1.5) +
  brush("216,128 250,130 288,130.4", 1.4);
const PATH =
  "M287 101.8H313M290 104.4H320M283 107H300M304 109.6H318M292 112.2H306M297 116H309M290 120.4H300";
const RIPPLES =
  "M176 112.8H184M150 118.6H158M244 112.4H252M262 105.6H270M332 112H340M350 116.4H358M380 112.6H387M412 114.8H420M398 104.4H404M236 124H244M322 126.4H330M194 123H200";

// Ice floes off the glacier's snout: [x, y, width]
const FLOES: ReadonlyArray<Sprite> = [
  [233, 102.4, 5.4],
  [246.4, 104.6, 4],
  [258, 102.8, 3.2],
  [224, 107.2, 3.6],
  [270, 108.6, 4.4],
  [252, 111.8, 2.8],
];
const floe = ([x, y, w]: Sprite) =>
  `M${at([x - w / 2, y])}L${at([x - w * 0.3, y - w * 0.26])} ${at([x + w * 0.18, y - w * 0.3])} ${at([x + w / 2, y - w * 0.06])} ${at([x + w * 0.36, y + w * 0.08])} ${at([x - w * 0.4, y + w * 0.1])}Z`;
const floeShade = ([x, y, w]: Sprite) =>
  `M${at([x - w / 2, y])}L${at([x + w / 2, y - w * 0.06])} ${at([x + w * 0.36, y + w * 0.08])} ${at([x - w * 0.4, y + w * 0.1])}Z`;

// Sparkles on the lake by place, so a shimmer can spread out from under the gondola.
const GLINTS = [
  [spark(312, 108.6, 2.1), spark(286, 113.6, 1.7)],
  [spark(250, 108.4, 1.8), spark(343, 105.4, 1.6)],
  [spark(210, 113.4, 2), spark(376, 116.6, 2.1)],
  [spark(170, 122, 1.6), spark(404, 120.8, 1.7)],
].map((list) => list.join(""));
const BIRDS = sprites("226,25,1 237,19.4,.82 244.6,27,.7");

// The far tramway climbs the east massif on two track ropes, one cabin going up as the other comes down.
const FAR = [
  [
    [354.6, 91.2],
    [420.2, 33.8],
  ],
  [
    [357.2, 92],
    [422.8, 34.6],
  ],
] as const;
const farAt = ([[x0, y0], [x1, y1]]: Rope, s: number): Point => [
  x0 + (x1 - x0) * s,
  y0 + (y1 - y0) * s,
];
const FAR_TILT = round(
  (Math.atan2(FAR[0][1][1] - FAR[0][0][1], FAR[0][1][0] - FAR[0][0][0]) * 180) / Math.PI,
);
const CABINS = [
  { rope: 0, s: 0.36, from: 0.2 },
  { rope: 1, s: 0.64, from: 0.8 },
] as const;

const Defs = memo(function Defs({ id }: { id: string }) {
  return (
    <defs>
      <linearGradient id={id + "fade"} gradientUnits="userSpaceOnUse" x1="0" x2="520" y1="0" y2="0">
        <stop stopColor="var(--cqart-line)" stopOpacity="0" />
        <stop offset=".1" stopColor="var(--cqart-line)" />
        <stop offset=".27" stopColor="var(--cqart-line)" stopOpacity=".2" />
        <stop offset=".76" stopColor="var(--cqart-line)" stopOpacity=".2" />
        <stop offset=".91" stopColor="var(--cqart-line)" />
        <stop offset="1" stopColor="var(--cqart-line)" stopOpacity="0" />
      </linearGradient>
      <radialGradient id={id + "dusk"}>
        <stop stopColor="var(--cqart-dusk)" stopOpacity=".5" />
        <stop offset=".6" stopColor="var(--cqart-dusk)" stopOpacity=".22" />
        <stop offset="1" stopColor="var(--cqart-dusk)" stopOpacity="0" />
      </radialGradient>
      <radialGradient id={id + "lamp"}>
        <stop stopColor="var(--cqart-lamp)" stopOpacity=".6" />
        <stop offset=".45" stopColor="var(--cqart-lamp)" stopOpacity=".2" />
        <stop offset="1" stopColor="var(--cqart-lamp)" stopOpacity="0" />
      </radialGradient>
      <linearGradient
        id={id + "ice-fall"}
        gradientUnits="userSpaceOnUse"
        x1="186"
        x2="232"
        y1="36"
        y2="96"
      >
        <stop offset=".12" stopColor="var(--cqart-snow)" />
        <stop offset=".46" stopColor="var(--cqart-ice)" />
        <stop offset="1" stopColor="var(--cqart-ice-deep)" />
      </linearGradient>
      <linearGradient
        id={id + "water"}
        gradientUnits="userSpaceOnUse"
        x1="0"
        x2="0"
        y1="99"
        y2="150"
      >
        <stop stopColor="var(--cqart-water-far)" />
        <stop offset=".34" stopColor="var(--cqart-water)" />
        <stop offset="1" stopColor="var(--cqart-water-deep)" />
      </linearGradient>
      {/* oxlint-disable shadcn/no-raw-colors -- mask luminance, not a theme color: white keeps the scene visible */}
      <linearGradient
        id={id + "sides"}
        gradientUnits="userSpaceOnUse"
        x1="0"
        x2="520"
        y1="0"
        y2="0"
      >
        <stop stopColor="#fff" stopOpacity="0" />
        <stop offset=".05" stopColor="#fff" stopOpacity=".24" />
        <stop offset=".1" stopColor="#fff" stopOpacity=".68" />
        <stop offset=".145" stopColor="#fff" />
        <stop offset=".86" stopColor="#fff" />
        <stop offset=".91" stopColor="#fff" stopOpacity=".66" />
        <stop offset=".96" stopColor="#fff" stopOpacity=".2" />
        <stop offset="1" stopColor="#fff" stopOpacity="0" />
      </linearGradient>
      {/* oxlint-enable shadcn/no-raw-colors */}
      <linearGradient
        id={id + "foot"}
        gradientUnits="userSpaceOnUse"
        x1="0"
        x2="0"
        y1="118"
        y2="150"
      >
        <stop stopOpacity="0" />
        <stop offset=".38" stopOpacity=".26" />
        <stop offset=".74" stopOpacity=".76" />
        <stop offset="1" />
      </linearGradient>
      <linearGradient id={id + "head"} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="0" y2="10">
        <stop />
        <stop offset="1" stopOpacity="0" />
      </linearGradient>
      <mask id={id + "veil"} maskUnits="userSpaceOnUse" x="0" y="0" width="520" height="150">
        <path d="M0 0H520V150H0Z" fill={`url(#${id}sides)`} />
        <path d="M0 118H520V150H0Z" fill={`url(#${id}foot)`} />
        <path d="M0 0H520V10H0Z" fill={`url(#${id}head)`} />
      </mask>
      {MASSIFS.map(({ key, ridge, snow }) => (
        <g key={key}>
          <clipPath id={id + "m" + key}>
            <path d={poly(ridge)} />
          </clipPath>
          <clipPath id={id + "s" + key}>
            <path d={snow} />
          </clipPath>
        </g>
      ))}
      <clipPath id={id + "ice"}>
        <path d={GLACIER} />
      </clipPath>
      <clipPath id={id + "lake"}>
        <path d={`M-8 ${LAKE_TOP}H528V152H-8Z`} />
      </clipPath>
      <clipPath id={id + "body"}>
        <path d={BODY} />
      </clipPath>
      <clipPath id={id + "panes"}>
        <path d={PANES} />
      </clipPath>
      <g id={id + "pine"}>
        <path d="M0-20Q.8-16.6 2.7-14.2Q1.7-14.6 1.1-14.4Q2-11.6 4.1-9.4Q2.7-9.9 1.7-9.7Q2.8-6.8 5.3-4.5Q3.6-5.1 2.3-4.8Q3.4-2 6.2 0Q3-.9.7-.7V1.8H-.7V-.7Q-3-.9-6.2 0Q-3.4-2-2.3-4.8Q-3.6-5.1-5.3-4.5Q-2.8-6.8-1.7-9.7Q-2.7-9.9-4.1-9.4Q-2-11.6-1.1-14.4Q-1.7-14.6-2.7-14.2Q-.8-16.6 0-20Z" />
        <path
          d="M0-20Q.8-16.6 2.7-14.2Q1.7-14.6 1.1-14.4Q2-11.6 4.1-9.4Q2.7-9.9 1.7-9.7Q2.8-6.8 5.3-4.5Q3.6-5.1 2.3-4.8Q3.4-2 6.2 0Q4-.6 2.5-.7Q1.9-4.2.9-8T0-20Z"
          fill="var(--cqart-needle)"
        />
      </g>
      <g id={id + "spruce"}>
        <path d="M0-23Q.6-20 2-17.8Q1.2-18.1.8-17.9Q1.4-15.4 2.9-13.4Q1.9-13.8 1.2-13.6Q1.9-11 3.7-9Q2.5-9.4 1.6-9.2Q2.4-6.6 4.4-4.5Q3-5 2-4.7Q2.8-2 5 0Q2.4-.8.6-.6V1.8H-.6V-.6Q-2.4-.8-5 0Q-2.8-2-2-4.7Q-3-5-4.4-4.5Q-2.4-6.6-1.6-9.2Q-2.5-9.4-3.7-9Q-1.9-11-1.2-13.6Q-1.9-13.8-2.9-13.4Q-1.4-15.4-.8-17.9Q-1.2-18.1-2-17.8Q-.6-20 0-23Z" />
        <path
          d="M0-23Q.6-20 2-17.8Q1.2-18.1.8-17.9Q1.4-15.4 2.9-13.4Q1.9-13.8 1.2-13.6Q1.9-11 3.7-9Q2.5-9.4 1.6-9.2Q2.4-6.6 4.4-4.5Q3-5 2-4.7Q2.8-2 5 0Q3.4-.6 2.1-.6Q1.6-4.4.8-9T0-23Z"
          fill="var(--cqart-needle)"
        />
      </g>
    </defs>
  );
});

// Trees turn their lit side to the sun.
function Pines({ id, list }: { id: string; list: ReadonlyArray<Sprite> }) {
  return list.map(([x, y, k], i) => (
    <use
      key={x + "-" + y}
      href={"#" + id + (i % 3 ? "pine" : "spruce")}
      transform={`translate(${x} ${y}) scale(${x > SUN[0] ? -k : k} ${k})`}
      fill={i % 4 === 1 ? "var(--cqart-fir)" : "var(--cqart-pine)"}
    />
  ));
}

const Sky = memo(function Sky({ id }: { id: string }) {
  return (
    <>
      <ellipse className="cqart-night" cx="270" cy="56" rx="262" ry="74" fill={`url(#${id}dusk)`} />
      <g fill="none" stroke={`url(#${id}fade)`} strokeWidth=".6" opacity="var(--cqart-line-o)">
        {Object.entries(CONTOURS).map(([side, groups]) => (
          <g key={side} className={"cqart-lines cqart-" + side}>
            {groups.flatMap(([d, offsets]) =>
              offsets.map((y) => <path key={y + d} d={d} transform={`translate(0 ${y})`} />),
            )}
          </g>
        ))}
      </g>
      <g className="cqart-day cqart-sun">
        <circle cx={SUN[0]} cy={SUN[1]} r="51" fill="var(--cqart-sun-3)" opacity=".42" />
        <circle cx={SUN[0]} cy={SUN[1]} r="38" fill="var(--cqart-sun-3)" opacity=".88" />
        <circle cx={SUN[0]} cy={SUN[1]} r="28" fill="var(--cqart-sun-2)" />
        <circle cx={SUN[0]} cy={SUN[1]} r="21.5" fill="var(--cqart-sun-1)" />
        <circle cx={SUN[0]} cy={SUN[1]} r="16" fill="var(--cqart-sun)" />
      </g>
      <g className="cqart-night cqart-moon" fill="var(--cqart-moon)">
        <circle cx={SUN[0]} cy={SUN[1]} r="36" opacity=".05" />
        <circle cx={SUN[0]} cy={SUN[1]} r="25" opacity=".09" />
        <circle cx={SUN[0]} cy={SUN[1]} r="15.5" />
        <path
          d="M290.4 37.6a2.8 2.8 0 1 0 5.6 0 2.8 2.8 0 1 0-5.6 0ZM303.4 34a1.7 1.7 0 1 0 3.4 0 1.7 1.7 0 1 0-3.4 0ZM306.2 45.4a2.3 2.3 0 1 0 4.6 0 2.3 2.3 0 1 0-4.6 0ZM288.6 47.2a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0ZM297.6 50.6a1.1 1.1 0 1 0 2.2 0 1.1 1.1 0 1 0-2.2 0Z"
          fill="var(--cqart-crater)"
        />
      </g>
      {SPARKLES.map((d, set) => (
        <g
          key={d}
          className="cqart-night cqart-stars"
          fill="var(--cqart-star)"
          style={delay(0.5 + set * 0.35)}
        >
          {STARS.filter((_, i) => i % 3 === set).map(([x, y, r]) => (
            <circle key={x} cx={x} cy={y} r={r} />
          ))}
          <path d={d} />
        </g>
      ))}
    </>
  );
});

// The valley station: a chalet with a timbered bay where the ropes come down to the bullwheel.
const Station = memo(function Station({ id }: { id: string }) {
  return (
    <g>
      <circle className="cqart-night" cx="132" cy="90" r="22" fill={`url(#${id}lamp)`} />
      <path d="M73 98.8H153L154.6 104.4H71.4Z" fill="var(--cqart-stone)" />
      <path d="M140 98.8H153L154.6 104.4H141.4Z" fill="var(--cqart-stone-shade)" />
      <path
        d="M80 101.6H92M100 101.6H114M122 101.6H134M86 98.8V101.6M108 98.8V101.6M128 98.8V101.6M94 101.6V104.4M118 101.6V104.4M144 101.6H151"
        stroke="var(--cqart-stone-line)"
        strokeWidth=".45"
      />
      <path d="M78 77.6H118.4V99H78Z" fill="var(--cqart-wall)" />
      <path d="M78 89H118.4V99H78Z" fill="var(--cqart-wood)" />
      <path
        d="M82 89V99M86.6 89V99M91.2 89V99M95.8 89V99M100.4 89V99M105 89V99"
        stroke="var(--cqart-wood-shade)"
        strokeWidth=".4"
      />
      <path d="M78 88.4H118.4V89.6H78Z" fill="var(--cqart-wood-deep)" />
      <path d="M78 77.6H118.4V80.4H78Z" fill="var(--cqart-shadow)" />
      <path d="M81.6 80.8H89.6V87.6H81.6ZM93.6 80.8H101.6V87.6H93.6Z" fill="var(--cqart-pane)" />
      <path
        d="M81.6 80.8H89.6V87.6H81.6ZM93.6 80.8H101.6V87.6H93.6ZM85.6 80.8V87.6M81.6 84.2H89.6M97.6 80.8V87.6M93.6 84.2H101.6"
        fill="none"
        stroke="var(--cqart-trim)"
        strokeWidth=".8"
      />
      <path d="M81 87.6H90.2V89.2H81ZM93 87.6H102.2V89.2H93Z" fill="var(--cqart-box)" />
      <g fill="var(--cqart-bloom)">
        {[82.4, 84.4, 86.4, 88.6, 94.4, 96.4, 98.4, 100.6].map((x) => (
          <circle key={x} cx={x} cy="87.3" r=".62" />
        ))}
      </g>
      <path d="M106 99V86.4Q106 83 109.6 83T113.2 86.4V99Z" fill="var(--cqart-wood-deep)" />
      <path d="M107.4 88.6V86.6Q107.4 84.6 109.6 84.6T111.8 86.6V88.6Z" fill="var(--cqart-pane)" />
      <circle cx="111.6" cy="93.4" r=".5" fill="var(--cqart-gold-lit)" />
      <path d="M115.4 84.2V82.4" stroke="var(--cqart-steel)" strokeWidth=".5" />
      <path d="M114.4 84.2H116.4V86.8H114.4Z" fill="var(--cqart-lantern)" />
      <path d="M118.4 79.6H147.6V99H118.4Z" fill="var(--cqart-hollow)" />
      <path d="M118.4 79.6H147.6V82.4H118.4Z" fill="var(--cqart-hollow-deep)" />
      <path d="M118.4 96.2H147.6V99H118.4Z" fill="var(--cqart-wood-lit)" />
      <path d="M118.4 96.2H147.6" stroke="var(--cqart-wood-shade)" strokeWidth=".5" />
      <path d="M117.6 78H120.2V99H117.6ZM145.6 78H148.2V99H145.6Z" fill="var(--cqart-wood)" />
      <path d="M145.6 78H146.6V99H145.6Z" fill="var(--cqart-wood-lit)" />
      <path d="M116 77.2H150V79.8H116Z" fill="var(--cqart-wood-lit)" />
      <path d="M116 79H150" stroke="var(--cqart-wood-shade)" strokeWidth=".5" />
      <path
        d="M120.2 79.8L124 84M145.6 79.8L141.8 84"
        stroke="var(--cqart-wood)"
        strokeWidth="1.3"
      />
      <path
        d="M71.6 79.4L84.6 64.6H139.4L152.4 79.4Z"
        transform="translate(.6 1.1)"
        fill="var(--cqart-shadow)"
      />
      <path d="M71.6 79.4L84.6 64.6H139.4L152.4 79.4Z" fill="var(--cqart-roof)" />
      <path d="M139.4 64.6L152.4 79.4H144.6L134.4 66.4Z" fill="var(--cqart-roof-lit)" />
      <path d="M71.6 79.4L74 76.6H150L152.4 79.4Z" fill="var(--cqart-roof-shade)" />
      <path
        d="M80.4 69.4H143.6M76.6 73.6H147.4"
        stroke="var(--cqart-roof-shade)"
        strokeWidth=".55"
        opacity=".8"
      />
      <path
        d="M84.6 64.6H139.4"
        stroke="var(--cqart-roof-lit)"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
      <path d="M71.6 79.4H152.4" stroke="var(--cqart-trim)" strokeWidth="1" strokeLinecap="round" />
      <path d="M120.8 64.8V59.6H128.2V64.8Z" fill="var(--cqart-wall)" />
      <path d="M126 59.6H128.2V64.8H126Z" fill="var(--cqart-wall-shade)" />
      <path d="M123.2 61H125.4V63.6H123.2Z" fill="var(--cqart-pane)" />
      <path d="M119.6 60L124.5 55.8 129.4 60Z" fill="var(--cqart-roof)" />
      <path d="M124.5 55.8L129.4 60H127.2Z" fill="var(--cqart-roof-lit)" />
      <path d="M124.5 55.8V53.4" stroke="var(--cqart-steel)" strokeWidth=".5" />
      <path d="M96 64.8V46.6" stroke="var(--cqart-steel)" strokeWidth=".75" strokeLinecap="round" />
      <circle cx="96" cy="46.2" r=".85" fill="var(--cqart-gold)" />
      <path d="M150 99.6V90.4" stroke="var(--cqart-steel)" strokeWidth="1.3" />
      <path d="M148.6 87.2H151.4V90.6H148.6Z" fill="var(--cqart-steel)" />
      <path
        d="M148.2 87.2H151.8"
        stroke="var(--cqart-steel)"
        strokeWidth=".7"
        strokeLinecap="round"
      />
    </g>
  );
});

// The far line: its two stations, a lattice pylon and the twin track ropes.
const FarLine = memo(function FarLine({ id }: { id: string }) {
  const [[a0, a1], [b0, b1]] = FAR;
  return (
    <g>
      <circle className="cqart-night" cx="350.6" cy="95" r="8" fill={`url(#${id}lamp)`} />
      <circle className="cqart-night" cx="424" cy="36" r="8" fill={`url(#${id}lamp)`} />
      <path
        d="M385.4 73.6L386.8 62.8M389.6 73.6L388.2 62.8M385.8 71.2L389 68.4M389.2 71.2L386 68.4M386.2 67.4L388.8 65M388.8 67.4L386.2 65M384.6 62.6H391.6"
        stroke="var(--cqart-steel-far)"
        strokeWidth=".45"
        strokeLinecap="round"
      />
      <path d={line([a0, a1]) + line([b0, b1])} stroke="var(--cqart-rope-far)" strokeWidth=".5" />
      <path d="M344.6 92.6H356.2V98.8H344.6Z" fill="var(--cqart-wall)" />
      <path d="M352.4 92.6H356.2V98.8H352.4Z" fill="var(--cqart-hollow)" />
      <path d="M347.2 94.4H349.8V96.6H347.2Z" fill="var(--cqart-pane)" />
      <path d="M343 93.2L350 88.6 358 93.2Z" fill="var(--cqart-roof)" />
      <path d="M350 88.6L358 93.2H354.8Z" fill="var(--cqart-roof-lit)" />
      <path d="M417 35.2H429.4V40.4H417Z" fill="var(--cqart-wall)" />
      <path d="M417 35.2H421.4V40.4H417Z" fill="var(--cqart-hollow)" />
      <path d="M424.6 36.4H427V38.6H424.6Z" fill="var(--cqart-pane)" />
      <path d="M415.6 35.6L423.2 31.2 430.8 35.6Z" fill="var(--cqart-roof)" />
      <path d="M423.2 31.2L430.8 35.6H427.8Z" fill="var(--cqart-roof-lit)" />
    </g>
  );
});

// Everything that holds still, drawn once behind a soft vignette. Only small groups above it ever move.
const Land = memo(function Land({ id }: { id: string }) {
  return (
    <g mask={`url(#${id}veil)`}>
      <path d={RANGE} fill="var(--cqart-far)" />
      <path d={RANGE_SNOW} fill="var(--cqart-far-snow)" />
      {MASSIFS.map(({ key, rock, ridge, shade, snow, gullies, rim }) => (
        <g key={key}>
          <path d={poly(ridge)} transform="translate(.9 1.1)" fill="var(--cqart-shadow)" />
          <g clipPath={`url(#${id}m${key})`}>
            <path d={poly(ridge)} fill={rock} />
            <path
              d={rim}
              fill="none"
              stroke="var(--cqart-glow)"
              strokeWidth="3.6"
              strokeLinejoin="round"
            />
            <path d={shade} fill="var(--cqart-rock-shade)" />
            <path d={snow + gullies[0]} fill="var(--cqart-snow)" />
            <path d={gullies[1]} fill="var(--cqart-snow-shade)" />
            <g clipPath={`url(#${id}s${key})`}>
              <path d={shade} fill="var(--cqart-snow-shade)" />
            </g>
            {key === "w" && (
              <>
                <path d={GLACIER} fill={`url(#${id}ice-fall)`} />
                <g clipPath={`url(#${id}ice)`}>
                  <path d={GLACIER_SHADE} fill="var(--cqart-ice-shade)" opacity=".75" />
                  <path d={OGIVES} fill="var(--cqart-ice-shade)" opacity=".42" />
                  <path
                    d={CREVASSES}
                    fill="none"
                    stroke="var(--cqart-crevasse)"
                    strokeWidth=".55"
                    strokeLinecap="round"
                  />
                  <path d={SNOUT} fill="var(--cqart-ice-shade)" />
                  <path d={CALVING} stroke="var(--cqart-crevasse)" strokeWidth=".45" />
                </g>
              </>
            )}
          </g>
        </g>
      ))}
      <path
        className="cqart-day"
        d="M184 64h20m-12 4.2h17M354 40h18m-11 4h15M40 58h16m-10 4h14"
        fill="none"
        stroke="var(--cqart-wisp)"
        strokeWidth="2.3"
        strokeLinecap="round"
      />
      <path d={poly(HILL_E)} transform="translate(.8 1)" fill="var(--cqart-shadow)" />
      <path d={poly(HILL_E)} fill="var(--cqart-hill-2)" />
      <path d={HILL_E_LIT} fill="var(--cqart-glow)" opacity=".5" />
      <path d={poly(HILL_W)} transform="translate(.8 1)" fill="var(--cqart-shadow)" />
      <path d={poly(HILL_W)} fill="var(--cqart-hill)" />
      <path d={HILL_W_LIT} fill="var(--cqart-glow)" opacity=".5" />
      <path d={WOODS[1]} fill="var(--cqart-woods)" />
      <path d={WOODS[0]} fill="var(--cqart-woods)" />
      <Pines id={id} list={PINES.east} />
      <Pines id={id} list={PINES.west} />
      <path
        d={`M-8 ${LAKE_TOP}C70 98.8 150 99.6 230 99.2S410 98.8 528 99.4V152H-8Z`}
        fill={`url(#${id}water)`}
      />
      <g clipPath={`url(#${id}lake)`}>
        <path d={PEAKS_GLASS} fill="var(--cqart-reflect)" opacity=".42" />
        <path d={ICE_GLASS} fill="var(--cqart-ice-lit)" opacity=".5" />
        <path d={WOODS_GLASS} fill="var(--cqart-water-shade)" opacity=".38" />
        <path
          className="cqart-day"
          d="M282 100.4Q300 98.4 318 100.4Q300 104.2 282 100.4Z"
          fill="var(--cqart-sun-1)"
          opacity=".6"
        />
        <path
          d={PATH}
          stroke="var(--cqart-path)"
          strokeWidth="1.2"
          strokeLinecap="round"
          opacity=".85"
        />
        <path d={CURRENTS} fill="var(--cqart-current)" opacity=".58" />
        <path
          d={RIPPLES}
          stroke="var(--cqart-ripple)"
          strokeWidth=".9"
          strokeLinecap="round"
          opacity=".8"
        />
        <path
          d="M343 101.2V104.6M352 101.6V106M358 101.4V103.8"
          className="cqart-night"
          stroke="var(--cqart-lamp)"
          strokeWidth=".9"
          strokeLinecap="round"
          opacity=".55"
        />
        <path
          d="M160 104.6H168M156 107.4H170M162 110.2H167"
          className="cqart-night"
          stroke="var(--cqart-lamp)"
          strokeWidth=".8"
          strokeLinecap="round"
          opacity=".45"
        />
        {FLOES.map((f) => (
          <g key={f[0]}>
            <path
              d={`M${at([f[0] - f[2] * 0.6, f[1] + f[2] * 0.22])}H${at([f[0] + f[2] * 0.6, f[1] + f[2] * 0.22])}`}
              stroke="var(--cqart-ripple)"
              strokeWidth=".6"
              strokeLinecap="round"
            />
            <path d={floe(f)} fill="var(--cqart-floe)" />
            <path d={floeShade(f)} fill="var(--cqart-floe-shade)" />
          </g>
        ))}
      </g>
      <path d="M316 99.6H420" stroke="var(--cqart-shore)" strokeWidth=".8" opacity=".6" />
      <Pines id={id} list={PINES.shore} />
      <FarLine id={id} />
      <path d={poly(KNOLL)} transform="translate(.6 1)" fill="var(--cqart-shadow)" />
      <path d={poly(KNOLL)} fill="var(--cqart-bank)" />
      <path d={KNOLL_LIT} fill="var(--cqart-bank-lit)" />
      <Pines id={id} list={PINES.knoll} />
      <Station id={id} />
      <path d={poly(BANK)} transform="translate(.6 1)" fill="var(--cqart-shadow)" />
      <path d={poly(BANK)} fill="var(--cqart-bank)" />
      <path d={BANK_LIT} fill="var(--cqart-bank-lit)" />
      <path d={SAND} fill="var(--cqart-sand)" />
      <Pines id={id} list={PINES.bank} />
      <Pines id={id} list={PINES.front} />
      <path d={ropePath(HAUL)} fill="none" stroke="var(--cqart-rope)" strokeWidth=".6" />
      <path d={ropePath(0)} fill="none" stroke="var(--cqart-rope)" strokeWidth="1.1" />
    </g>
  );
});

const Birds = memo(function Birds() {
  return (
    <g className="cqart-flock" fill="var(--cqart-bird)">
      {BIRDS.map(([x, y, k], i) => (
        <g key={x} transform={`translate(${x} ${y}) scale(${k})`}>
          <path
            className="cqart-bird"
            d="M-6.4-2.2Q-3-4.6 0-.4Q3-4.6 6.4-2.2Q3.4-2.8.2 1.4H-.2Q-3.4-2.8-6.4-2.2Z"
            style={delay(0.2 + i * 0.12)}
          />
        </g>
      ))}
    </g>
  );
});

// The gondola in its own units: the carriage rides the rope at the origin, the cabin hangs below it.
const BODY =
  "M-24.6 23.6H24.6C25.9 29 26.3 35 25.9 40.2C25.5 45.2 24 48.8 21 51.4Q19.8 52.2 18 52.2H-18Q-19.8 52.2-21 51.4C-24 48.8-25.5 45.2-25.9 40.2C-26.3 35-25.9 29-24.6 23.6Z";
const BELLY =
  "M-25.4 45C-24.6 47.8-23.2 49.8-21 51.4Q-19.8 52.2-18 52.2H18Q19.8 52.2 21 51.4C23.2 49.8 24.6 47.8 25.4 45Q12 48 0 48T-25.4 45Z";
const pane = (x0: number, x1: number) =>
  `M${x0} 38.6V28.8Q${x0} 26.6 ${round(x0 + 2.2)} 26.6H${round(x1 - 2.2)}Q${x1} 26.6 ${x1} 28.8V38.6Z`;
const WINDOWS: ReadonlyArray<readonly [x0: number, x1: number]> = [
  [-22.4, -9.2],
  [-6.6, 6.6],
  [9.2, 22.4],
];
const PANES = WINDOWS.map(([a, b]) => pane(a, b)).join("");
const STREAKS = WINDOWS.map(
  ([a]) =>
    `M${round(a + 1.2)} 38.6L${round(a + 6.4)} 26.6H${round(a + 8.8)}L${round(a + 3.6)} 38.6Z`,
).join("");

// Three tiny passengers, one at each window: the planner in a bobble hat, the implementer in a cap and the reviewer
// in spectacles. In the team phase the reviewer waves; once saved they all cheer.
const PEOPLE: ReadonlyArray<{ x: number; coat: string; top: (x: number) => ReactNode }> = [
  {
    x: -15.8,
    coat: "var(--cqart-coat-1)",
    top: (x) => (
      <>
        <path
          d={`M${x - 2.8} 30.9C${x - 2.9} 28 ${x - 1.5} 27.2 ${x} 27.2S${x + 2.9} 28 ${x + 2.8} 30.9Z`}
          fill="var(--cqart-hat-1)"
        />
        <path
          d={`M${round(x - 2.9)} 30.7H${round(x + 2.9)}`}
          stroke="var(--cqart-band)"
          strokeWidth=".9"
        />
        <circle cx={x} cy="27" r=".95" fill="var(--cqart-band)" />
      </>
    ),
  },
  {
    x: 0,
    coat: "var(--cqart-coat-2)",
    top: (x) => (
      <>
        <path
          d={`M${x - 2.6} 31.2C${x - 2.6} 28.8 ${x - 1.3} 28.2 ${x} 28.2S${x + 2.6} 28.8 ${x + 2.6} 31.2Z`}
          fill="var(--cqart-hat-2)"
        />
        <path
          d={`M${x + 1.2} 30.5H${x + 4.4}Q${x + 4.7} 31.3 ${x + 4} 31.4H${x + 1.2}Z`}
          fill="var(--cqart-hat-2)"
        />
      </>
    ),
  },
  {
    x: 15.8,
    coat: "var(--cqart-coat-3)",
    top: (x) => (
      <>
        <path
          d={`M${x - 2.7} 33C${x - 3.1} 29.4 ${x - 1.5} 28.8 ${x} 28.8S${x + 3.1} 29.4 ${x + 2.7} 33C${x + 2} 31.4 ${x + 1} 31 ${x} 31S${x - 2} 31.4 ${x - 2.7} 33Z`}
          fill="var(--cqart-hair)"
        />
        <circle cx={x + 0.5} cy="28.7" r="1.1" fill="var(--cqart-hair)" />
        <path
          d={`M${round(x - 1.95)} 32.6a.85.85 0 1 0 1.7 0a.85.85 0 1 0-1.7 0ZM${round(x + 0.25)} 32.6a.85.85 0 1 0 1.7 0a.85.85 0 1 0-1.7 0ZM${round(x - 0.25)} 32.5H${round(x + 0.25)}`}
          fill="none"
          stroke="var(--cqart-specs)"
          strokeWidth=".42"
        />
      </>
    ),
  },
];

function Passengers({ phase }: { phase: CableArtPhase }) {
  const team = phase === "team";
  const saved = phase === "saved";
  return PEOPLE.map(({ x, coat, top }, i) => (
    <g
      key={x}
      className="cqart-pax"
      data-rise={team ? "" : undefined}
      style={delay(0.15 + i * 0.17)}
    >
      {saved && (
        <g className="cqart-hurrah" style={delay(0.35 + i * 0.14)}>
          <path
            d={`M${round(x - 3.6)} 36L${round(x - 5.2)} 29.6M${round(x + 3.6)} 36L${round(x + 5.2)} 29.6`}
            stroke={coat}
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <circle cx={round(x - 5.3)} cy="29" r=".85" fill="var(--cqart-skin)" />
          <circle cx={round(x + 5.3)} cy="29" r=".85" fill="var(--cqart-skin)" />
        </g>
      )}
      <path
        d={`M${round(x - 5.4)} 38.8C${round(x - 5.2)} 35.6 ${round(x - 3.2)} 34.6 ${x} 34.6S${round(x + 5.2)} 35.6 ${round(x + 5.4)} 38.8Z`}
        fill={coat}
      />
      <circle cx={x} cy="32.4" r="2.45" fill="var(--cqart-skin)" />
      {top(x)}
      {i === 2 && (
        <path
          d={`M${round(x - 3)} 35.4Q${x} 36.8 ${round(x + 3)} 35.4L${round(x + 2.8)} 36.6Q${x} 38 ${round(x - 2.8)} 36.6Z`}
          fill="var(--cqart-scarf)"
        />
      )}
      {i === 2 && team && (
        <g className="cqart-wave" style={{ transformOrigin: `${round(x + 3.6)}px 36px` }}>
          <path
            d={`M${round(x + 3.6)} 36L${round(x + 5.1)} 30.4`}
            stroke={coat}
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <circle cx={round(x + 5.2)} cy="29.8" r=".85" fill="var(--cqart-skin)" />
        </g>
      )}
    </g>
  ));
}

// The plan, rolled and strapped to the roof.
const Scroll = ({ drop }: { drop: boolean }) => (
  <g className="cqart-scroll" data-drop={drop ? "" : undefined}>
    <g transform="translate(-17.4 18.6) rotate(-5)">
      <path d="M-6.2-1.8H6Q7.6-1.8 7.6 0T6 1.8H-6.2Z" fill="var(--cqart-cream)" />
      <path d="M-6.2.4H7.5Q7.2 1.8 6 1.8H-6.2Z" fill="var(--cqart-cream-shade)" />
      <path d="M-1.3-1.8H1V1.8H-1.3Z" fill="var(--cqart-coral)" />
      <ellipse cx="-6.2" cy="0" rx="1.1" ry="1.8" fill="var(--cqart-cream-shade)" />
      <ellipse cx="-6.2" cy="0" rx=".4" ry=".7" fill="var(--cqart-coral-shade)" />
    </g>
  </g>
);

// A pennant: the project's colours, flown at the station and on the gondola alike.
const Pennant = ({ x, y, k = 1, hoist }: { x: number; y: number; k?: number; hoist: boolean }) => (
  <g className="cqart-hoist" data-hoist={hoist ? "" : undefined}>
    <g transform={`translate(${x} ${y}) scale(${k})`}>
      <g className="cqart-flag" data-hoist={hoist ? "" : undefined}>
        <path d="M0 0L10.4 2.4L0 4.8Z" fill="var(--cqart-coral)" />
        <path d="M0 2.4H10.4L0 4.8Z" fill="var(--cqart-coral-shade)" />
        <path d="M2.2.5V4.3" stroke="var(--cqart-cream)" strokeWidth="1" />
      </g>
    </g>
  </g>
);

const SWINGS: Readonly<Record<CableArtPhase, string>> = {
  team: "sway",
  project: "coast",
  context: "nod",
  access: "jolt",
  saved: "cheer",
};

function Gondola({ id, phase, first }: { id: string; phase: CableArtPhase; first: boolean }) {
  const rank = RANK[phase];
  const saved = phase === "saved";
  return (
    <g transform={`translate(${at(PIVOT)}) scale(${CAR})`}>
      <g className="cqart-swing" data-swing={first ? "arrive" : SWINGS[phase]}>
        <ellipse
          className="cqart-night"
          cx="0"
          cy="38"
          rx="46"
          ry="28"
          fill={`url(#${id}lamp)`}
          opacity=".7"
        />
        {saved && (
          <ellipse
            className="cqart-lit"
            cx="0"
            cy="36"
            rx="40"
            ry="24"
            fill={`url(#${id}lamp)`}
            style={delay(0.5)}
          />
        )}
        <path d="M0 0V12.6" stroke="var(--cqart-steel)" strokeWidth="1.7" strokeLinecap="round" />
        <path
          d="M-10.6 20.2Q-8.8 14.2 0 12.4Q8.8 14.2 10.6 20.2"
          fill="none"
          stroke="var(--cqart-steel)"
          strokeWidth="1.3"
          strokeLinecap="round"
        />
        <path d="M-1.35 7H1.35V9.6H-1.35Z" fill="var(--cqart-steel-lit)" />
        <circle cx="0" cy="12.5" r="1.2" fill="var(--cqart-steel-lit)" />
        {rank >= 1 && (
          <>
            <path
              d="M20.4 20.8V12.4"
              stroke="var(--cqart-steel)"
              strokeWidth=".6"
              strokeLinecap="round"
            />
            <Pennant x={20.6} y={12.4} k={0.62} hoist={!first && phase === "project"} />
          </>
        )}
        <path
          d="M-26.2 23.8Q-25.6 21.4-22 20.8Q-12 18.8 0 18.6Q12 18.8 22 20.8Q25.6 21.4 26.2 23.8Z"
          fill="var(--cqart-roof-car)"
        />
        <path
          d="M-22 20.8Q-12 18.8 0 18.6Q12 18.8 22 20.8Q14 20 0 20T-22 20.8Z"
          fill="var(--cqart-roof-car-lit)"
        />
        <path
          d="M-10.6 20.2H-8.4M8.4 20.2H10.6"
          stroke="var(--cqart-steel)"
          strokeWidth="1.2"
          strokeLinecap="round"
        />
        {rank >= 2 && <Scroll drop={!first && phase === "context"} />}
        <path d={BODY} fill="var(--cqart-gold)" />
        <g clipPath={`url(#${id}body)`}>
          <path d="M-27 23.6H27V25.6H-27Z" fill="var(--cqart-gold-lit)" />
          <path d={BELLY} fill="var(--cqart-gold-shade)" />
          <path
            d="M22.4 23.6H27V53H22.4Q24.6 38 22.4 23.6Z"
            fill="var(--cqart-gold-shade)"
            opacity=".7"
          />
          <path d="M-27 40.6H27V43.4H-27Z" fill="var(--cqart-coral)" />
          <path d="M-27 44.2H27" stroke="var(--cqart-cream)" strokeWidth=".6" />
          <path d="M-27 40.6H27" stroke="var(--cqart-coral-lit)" strokeWidth=".5" />
        </g>
        <path d={PANES} fill="var(--cqart-glass)" />
        <g clipPath={`url(#${id}panes)`}>
          {saved &&
            WINDOWS.map(([a, b], i) => (
              <path
                key={a}
                className="cqart-lit"
                d={pane(a, b)}
                fill="var(--cqart-lamp)"
                style={delay(0.2 + (2 - i) * 0.16)}
              />
            ))}
          <Passengers phase={phase} />
          <path d={STREAKS} fill="var(--cqart-glass-hi)" opacity=".28" />
        </g>
        <path
          d={PANES}
          fill="none"
          stroke="var(--cqart-cream)"
          strokeWidth="1.1"
          strokeLinejoin="round"
        />
        <path d="M-7.9 25.2V51.6M7.9 25.2V51.6" stroke="var(--cqart-gold-deep)" strokeWidth=".5" />
        <path
          d="M4.8 46.6H6.8"
          stroke="var(--cqart-cream)"
          strokeWidth=".8"
          strokeLinecap="round"
        />
        <circle cx="-15.8" cy="47.6" r="2.3" fill="var(--cqart-cream)" />
        <path d={spark(-15.8, 47.6, 1.7)} fill="var(--cqart-coral)" />
        <path d="M13 46.4H18.6V48.8H13Z" fill="var(--cqart-cream)" />
        <path d="M14.2 47.6H17.4" stroke="var(--cqart-gold-deep)" strokeWidth=".5" />
        <path
          d="M-18 52.2H18Q16.8 54.2 14.4 54.2H-14.4Q-16.8 54.2-18 52.2Z"
          fill="var(--cqart-gold-deep)"
        />
        <path
          d="M-6.4 55.2H6.4"
          stroke="var(--cqart-steel)"
          strokeWidth=".9"
          strokeLinecap="round"
        />
        <path d="M-4.4 54.2V55.2M4.4 54.2V55.2" stroke="var(--cqart-steel)" strokeWidth=".6" />
      </g>
      <g transform={`rotate(${TILT})`}>
        {[-4.5, 4.5].map((x) => (
          <g key={x}>
            <circle cx={x} cy="-2.1" r="2.1" fill="var(--cqart-steel-shade)" />
            <path
              d={`M${x - 1.5}-3.6A2.1 2.1 0 0 1 ${x + 1.5}-3.6`}
              fill="none"
              stroke="var(--cqart-steel-lit)"
              strokeWidth=".5"
            />
            <circle cx={x} cy="-2.1" r=".55" fill="var(--cqart-gold)" />
          </g>
        ))}
        <path
          d="M-8.2-2.3H8.2Q8.8-2.3 8.6-1.7L7 2.9Q6.8 3.5 6.2 3.5H-6.2Q-6.8 3.5-7 2.9L-8.6-1.7Q-8.8-2.3-8.2-2.3Z"
          fill="var(--cqart-steel)"
        />
        <path
          d="M-8.4-1.6H8.4"
          stroke="var(--cqart-steel-lit)"
          strokeWidth=".5"
          strokeLinecap="round"
        />
        <path d="M-1.8 3.4H1.8L1.4 5.2H-1.4Z" fill="var(--cqart-steel-shade)" />
        <circle cx="0" cy=".7" r=".75" fill="var(--cqart-gold)" />
      </g>
    </g>
  );
}

function FarCabin({
  rope,
  s,
  from,
  move,
  lit,
}: {
  rope: 0 | 1;
  s: number;
  from: number;
  move: boolean;
  lit: boolean;
}) {
  const [x, y] = farAt(FAR[rope], s);
  const [fx, fy] = farAt(FAR[rope], from);
  return (
    <g
      className="cqart-far"
      data-move={move ? "" : undefined}
      style={
        {
          "--cqart-dx": round(fx - x) + "px",
          "--cqart-dy": round(fy - y) + "px",
          "--cqart-lean": Math.sign(s - from),
        } as CSSProperties
      }
    >
      <g transform={`translate(${at([x, y])})`}>
        <g className="cqart-far-swing" data-move={move ? "" : undefined}>
          <path d="M0 0V4.6" stroke="var(--cqart-steel-far)" strokeWidth=".7" />
          <path d="M-4.8 5.8Q-4.6 4.6-3.4 4.4H3.4Q4.6 4.6 4.8 5.8Z" fill="var(--cqart-roof-car)" />
          <path
            d="M-4.8 5.8H4.8V9.8Q4.8 11 3.6 11H-3.6Q-4.8 11-4.8 9.8Z"
            fill="var(--cqart-gold)"
          />
          <path d="M-3.8 6.6H-.5V8.6H-3.8ZM.5 6.6H3.8V8.6H.5Z" fill="var(--cqart-glass-far)" />
          {lit && (
            <path
              className="cqart-lit"
              d="M-3.8 6.6H-.5V8.6H-3.8ZM.5 6.6H3.8V8.6H.5Z"
              fill="var(--cqart-lamp)"
              style={delay(0.9)}
            />
          )}
          <path d="M-4.8 9.5H4.8" stroke="var(--cqart-coral)" strokeWidth=".7" />
        </g>
        <path
          d="M-2.4-1.1H2.4V.5H-2.4Z"
          transform={`rotate(${FAR_TILT})`}
          fill="var(--cqart-steel-far)"
        />
      </g>
    </g>
  );
}

// The boom across the platform lifts once the agents may go; its lamp turns from waiting amber to green.
function Gate({ open, lift }: { open: boolean; lift: boolean }) {
  return (
    <>
      <g className="cqart-boom" data-lift={lift ? "" : undefined}>
        <g transform={open ? "rotate(-60 150 95.6)" : undefined}>
          <path
            d="M150 95.6H164.4"
            stroke="var(--cqart-cream)"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <path
            d="M152.6 95.6H164.4"
            stroke="var(--cqart-coral)"
            strokeWidth="1.5"
            strokeDasharray="2.3 2.1"
          />
          <path d="M145.8 94.4H149.4V96.8H145.8Z" fill="var(--cqart-steel)" />
          <circle cx="150" cy="95.6" r=".8" fill="var(--cqart-gold)" />
        </g>
      </g>
      <circle
        className="cqart-night"
        cx="150"
        cy="88.9"
        r="4.2"
        fill={open ? "var(--cqart-signal-go)" : "var(--cqart-signal-wait)"}
        opacity=".22"
      />
      <circle cx="150" cy="88.9" r="1" fill="var(--cqart-signal-wait)" />
      {open && (
        <circle
          className="cqart-green"
          data-lift={lift ? "" : undefined}
          cx="150"
          cy="88.9"
          r="1"
          fill="var(--cqart-signal-go)"
        />
      )}
    </>
  );
}

const STATION_PANES =
  "M81.6 80.8H89.6V87.6H81.6ZM93.6 80.8H101.6V87.6H93.6ZM107.4 88.6V86.6Q107.4 84.6 109.6 84.6T111.8 86.6V88.6Z";

// What the station shows in a phase, and the moving parts of it.
function Yard({ id, phase, first }: { id: string; phase: CableArtPhase; first: boolean }) {
  const rank = RANK[phase];
  const turn = first ? "long" : phase === "project" ? "short" : undefined;
  return (
    <>
      <g className="cqart-wheel" data-turn={turn}>
        <circle
          cx="131"
          cy="91.6"
          r="4.4"
          fill="none"
          stroke="var(--cqart-gold-shade)"
          strokeWidth="1.1"
        />
        <path
          d="M131 87.2V96M127.19 89.4L134.81 93.8M127.19 93.8L134.81 89.4"
          stroke="var(--cqart-steel-lit)"
          strokeWidth=".55"
        />
        <circle cx="131" cy="91.6" r="1.1" fill="var(--cqart-gold)" />
      </g>
      {rank >= 1 && <Pennant x={96.4} y={47} hoist={phase === "project"} />}
      <Gate open={rank >= 3} lift={phase === "access"} />
      {phase === "saved" && (
        <>
          <ellipse
            className="cqart-lit cqart-night"
            cx="98"
            cy="91.4"
            rx="24"
            ry="8.4"
            fill={`url(#${id}lamp)`}
            style={delay(0.75)}
          />
          <path
            className="cqart-lit"
            d={STATION_PANES}
            fill="var(--cqart-lamp)"
            style={delay(0.7)}
          />
          <path
            d="M85.6 80.8V87.6M81.6 84.2H89.6M97.6 80.8V87.6M93.6 84.2H101.6"
            stroke="var(--cqart-trim)"
            strokeWidth=".8"
          />
        </>
      )}
    </>
  );
}

// Context: the plan rides along once, its route lit up the line ahead.
const TRAIL = Array.from({ length: 4 }, (_, run) =>
  Array.from({ length: 3 }, (_, k) => ropeAt(SUN[0] + 21 + (run * 3 + k) * 4.6)),
);
const TRAIL_END = ropeAt(SUN[0] + 79);
function Trail() {
  return (
    <g fill="var(--cqart-route)" stroke="var(--cqart-halo)" strokeWidth="1.2" paintOrder="stroke">
      {TRAIL.map((run, i) => (
        <g key={at(run[0]!)} className="cqart-run" style={delay(0.55 + i * 0.15)}>
          {run.map(([x, y]) => (
            <circle key={round(x)} cx={round(x)} cy={round(y)} r="1.05" />
          ))}
        </g>
      ))}
      <path
        className="cqart-star"
        d={spark(TRAIL_END[0], TRAIL_END[1], 3.2)}
        fill="var(--cqart-find)"
        stroke="none"
        style={delay(0.55 + TRAIL.length * 0.15)}
      />
    </g>
  );
}

const CHEERS = [spark(262, 30, 3.4), spark(338, 47, 3), spark(300, 13, 2.8)];

// Where a first visit starts the gondola from, along the rope, and how a project change lets it coast in.
const ride = (x: number, dur: number, lead: number) => {
  const [fx, fy] = ropeAt(x);
  return {
    "--cqart-dx": round(fx - PIVOT[0]) + "px",
    "--cqart-dy": round(fy - PIVOT[1]) + "px",
    "--cqart-dur": sec(dur),
    "--cqart-lead": sec(lead),
  } as CSSProperties;
};
const RIDES = { first: ride(192, 2.5, 0.1), coast: ride(272, 1.4, 0.05) };

export const CableArt = memo(function CableArt({
  phase,
  pulse = 0,
}: {
  phase: CableArtPhase;
  pulse?: number | undefined;
}) {
  const id = "cqart-" + useId().replace(/[^\w-]/g, "") + "-";
  const step = Number.isFinite(pulse) ? Math.trunc(pulse) : 0;
  // `n` counts arrivals and pulses. Keying the moving parts by it replays them, and 0 is the first visit.
  const [seen, setSeen] = useState(() => ({ phase, step, n: 0 }));
  let { n } = seen;
  if (seen.phase !== phase || seen.step !== step) {
    n += 1;
    setSeen({ phase, step, n });
  }
  const first = n === 0;
  const moving = first ? "first" : phase === "project" ? "coast" : undefined;
  return (
    <svg
      className="cqart"
      viewBox="0 0 520 150"
      width="100%"
      data-phase={phase}
      data-first={first ? "" : undefined}
      aria-hidden="true"
      focusable="false"
    >
      <Defs id={id} />
      <Sky id={id} />
      <Land id={id} />
      <Birds />
      <g key={"scene" + n}>
        <g fill="var(--cqart-ripple)">
          {GLINTS.map((d, i) => (
            <path key={d} className="cqart-glint" d={d} style={delay(0.2 + i * 0.28)} />
          ))}
        </g>
        <Yard id={id} phase={phase} first={first} />
        {CABINS.map((cabin) => (
          <FarCabin
            key={cabin.rope}
            {...cabin}
            move={first || phase === "project" || phase === "saved"}
            lit={phase === "saved"}
          />
        ))}
        {phase === "context" && <Trail />}
        <g className="cqart-ride" data-ride={moving} style={moving ? RIDES[moving] : undefined}>
          <Gondola id={id} phase={phase} first={first} />
        </g>
        {phase === "saved" &&
          CHEERS.map((d, i) => (
            <path
              key={d}
              className="cqart-cheer"
              d={d}
              fill="var(--cqart-find)"
              style={delay(0.6 + i * 0.16)}
            />
          ))}
      </g>
    </svg>
  );
});
