import { memo, useId, useState, type CSSProperties } from "react";

const TX = 272,
  TY = 24;
const r2 = (n: number) => Math.round(n * 100) / 100;
const arc = (r: number, deg: number) => {
  const a = (deg * Math.PI) / 180,
    c = r2(r * Math.cos(a)),
    s = r2(r * Math.sin(a));
  return (
    "M" +
    c +
    " " +
    -s +
    "A" +
    r +
    " " +
    r +
    " 0 0 1 " +
    c +
    " " +
    s +
    "M" +
    -c +
    " " +
    -s +
    "A" +
    r +
    " " +
    r +
    " 0 0 0 " +
    -c +
    " " +
    s
  );
};
const ARCS = (
  [
    [10.5, 2.8, 1],
    [18, 2.5, 0.8],
    [25.5, 2.2, 0.58],
    [33, 1.9, 0.36],
  ] as const
).map(([r, w, o]) => ({ d: arc(r, 40), w, o }));
const GHOST = arc(10.5, 40) + arc(18, 40) + arc(25.5, 40);
const WAVE = arc(24, 38);

const TOP = 40,
  BASE = 101,
  WT = 3,
  WB = 11,
  BAND = (BASE - TOP) / 7;
const half = (y: number) => WT + ((WB - WT) * (y - TOP)) / (BASE - TOP);
const slab = (y0: number, y1: number) =>
  "M" +
  r2(TX - half(y0)) +
  " " +
  r2(y0) +
  "H" +
  r2(TX + half(y0)) +
  "L" +
  r2(TX + half(y1)) +
  " " +
  r2(y1) +
  "H" +
  r2(TX - half(y1)) +
  "Z";
const TOWER = slab(TOP, BASE);
const BANDS = [1, 3, 5].map((k) => slab(TOP + k * BAND, TOP + (k + 1) * BAND)).join("");
const SHADE = "M" + (TX - WT) + " " + TOP + "H" + TX + "V" + BASE + "H" + (TX - WB) + "Z";
const BRACES = Array.from({ length: 7 }, (_, k) => {
  const y0 = TOP + k * BAND,
    y1 = y0 + BAND;
  return (
    "M" +
    r2(TX - half(y0)) +
    " " +
    r2(y0) +
    "L" +
    r2(TX + half(y1)) +
    " " +
    r2(y1) +
    "M" +
    r2(TX + half(y0)) +
    " " +
    r2(y0) +
    "L" +
    r2(TX - half(y1)) +
    " " +
    r2(y1)
  );
}).join("");
const LEGS =
  "M" +
  (TX - WT) +
  " " +
  TOP +
  "L" +
  (TX - WB) +
  " " +
  BASE +
  "M" +
  (TX + WT) +
  " " +
  TOP +
  "L" +
  (TX + WB) +
  " " +
  BASE;

const CUT =
  "M20 126C52 114 74 96 108 84C146 70 166 44 210 31C252 19 282 7 326 9C376 11 408 38 450 57C494 77 540 98 602 116Q566 172 346 184Q120 183 20 126Z";
const CONTOURS = Array.from(
  { length: 7 },
  (_, i) =>
    "M0 " +
    (42 + 9 * i) +
    "C64 " +
    (26 + 8 * i) +
    " 126 " +
    (74 + 5 * i) +
    " 206 " +
    (60 + 6 * i) +
    "S336 " +
    (16 + 8 * i) +
    " 430 " +
    (40 + 7 * i) +
    "S562 " +
    (88 + 4 * i) +
    " 620 " +
    (52 + 9 * i),
);
const CLOUDS = "M342 62H390M358 54H378M434 41H472M448 33.5H463M188 52H226M202 44.5H216M500 80H530";
const SNOW =
  "M370.6 81L380 74L387.9 81L384.5 79.5L380.5 83L376 79ZM436.6 68L452 58L462 68L457.4 65.8L453 70.2L448 65.6L443 69ZM148.3 86.5L158 80L167.3 86.5L162.6 84.8L158.6 88.6L154.4 84.8Z";
const GLINT =
  "M384 121H416M390 125.5H410M380 130H402M396 134.5H414M386 139.5H400M394 144.5H406M388 150H396";
const WAVES =
  "M446 124H462M500 129H522M520 140H540M366 152H384M436 166H452M500 152H518M244 154H264M300 160H320M392 164H410M470 165H488M196 168H216M340 176H360M412 174H428M270 178H288";
const BIRDS =
  "M146 74q3.6-3 6.8.8q3-3.8 6.8-.8M164 66q3-2.4 5.6.6q2.4-3.2 5.6-.6M512 66q3.6-3 6.8.8q3-3.8 6.8-.8";
const STARS = [
  [118, 86, 1.5],
  [146, 62, 2.3],
  [178, 40, 1.4],
  [208, 64, 1.1],
  [226, 26, 1.2],
  [318, 50, 2.3],
  [336, 24, 1.4],
  [358, 40, 1],
  [470, 30, 2.1],
  [494, 64, 1.3],
  [524, 54, 1.7],
  [552, 88, 1.1],
  [88, 100, 1],
  [440, 24, 1.2],
] as const;
const DOTS = [
  [134, 74],
  [192, 30],
  [350, 30],
  [380, 18],
  [455, 48],
  [505, 40],
  [540, 70],
  [575, 98],
  [110, 96],
  [160, 52],
  [236, 44],
  [488, 86],
] as const;
// [x, base y, scale, shape (0 pine, 1 spruce), tone (0 trees, 1 pine)]
const BACK = [
  [24, 128, 0.52, 1, 0],
  [40, 126, 0.7, 0, 1],
  [58, 123, 0.46, 1, 0],
  [76, 121, 0.64, 0, 0],
  [96, 119, 0.42, 1, 1],
  [116, 117, 0.6, 0, 0],
  [134, 115, 0.46, 1, 1],
  [154, 113, 0.66, 0, 0],
  [170, 111.5, 0.44, 1, 1],
  [186, 110.5, 0.58, 0, 0],
  [202, 109.5, 0.38, 1, 1],
  [106, 141, 0.5, 1, 1],
  [132, 138, 0.62, 0, 1],
  [160, 135, 0.44, 1, 1],
  [186, 137, 0.56, 0, 1],
  [212, 142, 0.5, 1, 1],
  [354, 121, 0.3, 1, 1],
];
const FRONT = [
  [18, 131, 0.72, 0, 1],
  [35, 136, 0.98, 1, 1],
  [53, 140, 0.62, 0, 1],
  [71, 144, 0.84, 1, 1],
  [91, 148, 0.52, 0, 1],
  [108, 151, 0.42, 1, 1],
  [566, 116, 0.44, 1, 0],
  [579, 115, 0.68, 0, 1],
  [593, 116, 0.5, 1, 0],
  [604, 118.5, 0.34, 0, 1],
];

function Trees({ list, id }: { list: number[][]; id: string }) {
  return list.map(([x, y, s, shape, tone]) => (
    <use
      key={x + "-" + y}
      href={"#" + id + (shape ? "spruce" : "pine")}
      transform={"translate(" + x + " " + y + ") scale(" + s + ")"}
      fill={tone ? "var(--sa-pine)" : "var(--sa-trees)"}
    />
  ));
}

const Scene = memo(function Scene({ id }: { id: string }) {
  const u = (k: string) => "url(#" + id + k + ")";
  return (
    <>
      <defs>
        <linearGradient
          id={id + "sky"}
          gradientUnits="userSpaceOnUse"
          x1="0"
          y1="8"
          x2="0"
          y2="120"
        >
          <stop offset=".08" stopColor="var(--sa-sky)" />
          <stop offset="1" stopColor="var(--sa-haze)" />
        </linearGradient>
        <linearGradient
          id={id + "wind"}
          gradientUnits="userSpaceOnUse"
          x1="0"
          y1="0"
          x2="620"
          y2="0"
        >
          <stop stopColor="var(--sa-wind)" stopOpacity="0" />
          <stop offset=".17" stopColor="var(--sa-wind)" />
          <stop offset=".83" stopColor="var(--sa-wind)" />
          <stop offset="1" stopColor="var(--sa-wind)" stopOpacity="0" />
        </linearGradient>
        <radialGradient id={id + "glow"}>
          <stop stopColor="var(--sa-glow)" stopOpacity=".85" />
          <stop offset=".45" stopColor="var(--sa-glow)" stopOpacity=".32" />
          <stop offset="1" stopColor="var(--sa-glow)" stopOpacity="0" />
        </radialGradient>
        <clipPath id={id + "cut"}>
          <path d={CUT} />
        </clipPath>
        <mask id={id + "moon"} maskUnits="userSpaceOnUse" x="0" y="0" width="620" height="188">
          <rect width="620" height="188" fill="var(--color-white)" />
          <circle className="signal-art-night" cx="417" cy="62" r="32" fill="var(--color-black)" />
        </mask>
        <path
          id={id + "pine"}
          d="M0-44L5.5-32H3L9-20H5.5L12-7H2V0H-2V-7H-12L-5.5-20H-9L-3-32H-5.5Z"
        />
        <path
          id={id + "spruce"}
          d="M0-40L4-29H2L7-17H4.4L9.5-5H1.6V0H-1.6V-5H-9.5L-4.4-17H-7L-2-29H-4Z"
        />
        <path id={id + "star"} d="M0-7Q.7-.8 6 0Q.7.8 0 7Q-.7.8-6 0Q-.7-.8 0-7Z" />
      </defs>
      <g stroke={u("wind")} strokeWidth=".85" opacity=".62">
        {CONTOURS.map((d) => (
          <path key={d} d={d} />
        ))}
      </g>
      <g clipPath={u("cut")}>
        <path d="M0 0H620V188H0Z" fill={u("sky")} />
        <circle cx="400" cy="74" r="49" fill="var(--sa-sun)" opacity=".2" />
        <circle cx="400" cy="74" r="37" fill="var(--sa-sun)" mask={u("moon")} />
        <g className="signal-art-night" fill="var(--sa-star)">
          {STARS.map(([x, y, s]) => (
            <use
              key={x}
              href={"#" + id + "star"}
              transform={"translate(" + x + " " + y + ") scale(" + r2(s / 5) + ")"}
            />
          ))}
          {DOTS.map(([x, y]) => (
            <circle key={x} cx={x} cy={y} r=".85" />
          ))}
        </g>
        <path d={CLOUDS} stroke="var(--sa-cloud)" strokeWidth="4" strokeLinecap="round" />
        <path
          d="M78 116L108 98L122 104L158 80L178 94L192 89L226 106L248 112Z"
          fill="var(--sa-far)"
        />
        <path
          d="M296 118L330 94L344 101L380 74L398 90L412 84L452 58L478 84L492 79L528 100L548 95L604 120Z"
          fill="var(--sa-far)"
        />
        <path d={SNOW} fill="var(--sa-snow)" />
        <path
          d="M300 119Q326 106 352 109Q380 100 410 107Q446 96 482 105Q520 98 552 108Q580 112 606 121Z"
          fill="var(--sa-mid)"
        />
        <path d="M0 117H620V188H0Z" fill="var(--sa-sea-1)" />
        <path
          d="M0 127C80 123 160 130 250 126S420 123 500 127S600 129 620 126V188H0Z"
          fill="var(--sa-sea-2)"
        />
        <path
          d="M0 140C90 136 180 144 280 139S450 135 530 140S610 142 620 139V188H0Z"
          fill="var(--sa-sea-3)"
        />
        <path
          d="M0 157C100 153 200 161 300 156S470 152 560 157S615 159 620 156V188H0Z"
          fill="var(--sa-sea-4)"
        />
        <path d={GLINT} stroke="var(--sa-glint)" strokeWidth="2.2" strokeLinecap="round" />
        <path
          d={WAVES}
          stroke="var(--sa-foam)"
          strokeWidth="1.8"
          strokeLinecap="round"
          opacity=".75"
        />
        <path
          d="M8 153V126L60 119L100 115L140 111L180 107.5L228 104L240 103.4L232 124L222 146.5Q200 146 182 144Q160 143.4 140 145.6Q120 147.6 100 147Q60 146 8 153Z"
          fill="var(--sa-slope)"
        />
        <path
          d="M8 153V137Q40 131 80 131Q110 131 130 127Q160 122 196 125Q214 126.6 228 131L222 146.5Q200 146 182 144Q160 143.4 140 145.6Q120 147.6 100 147Q60 146 8 153Z"
          fill="var(--sa-trees)"
        />
        <path
          d="M226 104L252 103.1L281 101.9L306.6 100.6L316 106L325 121L334 146H212L219 124Z"
          fill="var(--sa-rock-shade)"
        />
        <path
          d="M226 104L252 103.1L240 121L219 124ZM281 101.9L306.6 100.6L290 119L264 116ZM290 119L311 125L304 146H274L284 136Z"
          fill="var(--sa-rock-mid)"
        />
        <path
          d="M240 121L264 116L256 133L242 146ZM264 116L290 119L284 136L256 133Z"
          fill="var(--sa-rock-low)"
        />
        <path
          d="M252 103.1L281 101.9L264 116L240 121ZM306.6 100.6L316 106L325 121L311 125L290 119ZM311 125L325 121L334 146H304Z"
          fill="var(--sa-rock)"
        />
        <path
          d="M252 103.1L240 121L219 124M240 121L242 146M281 101.9L264 116L240 121M264 116L256 133L242 146M306.6 100.6L290 119L264 116M290 119L284 136L256 133M284 136L274 146M290 119L311 125L325 121M311 125L304 146"
          stroke="var(--sa-rock-shade)"
          strokeWidth="1.1"
          strokeLinejoin="round"
        />
        <path
          d="M226 104.6L306 100.6L307.4 105L226 109Z"
          fill="var(--sa-rock-shade)"
          opacity=".5"
        />
        <path
          d="M342 146L344.6 130L349 121.6L355.6 118.6L362.4 122L365.4 132L368.6 146Z"
          fill="var(--sa-rock-shade)"
        />
        <path
          d="M342.8 146L345.4 130.2L349.6 122.2L355.4 119.6L354.4 131.4L350.4 146Z"
          fill="var(--sa-rock-mid)"
        />
        <path
          d="M356.6 119.4L361.8 122.4L364.6 132.2L367.6 146H360L358 131.4Z"
          fill="var(--sa-rock)"
        />
        <path
          d="M370 146.4Q372.4 140 377.6 140.8Q381.2 141.6 382 146.4Z"
          fill="var(--sa-rock-mid)"
        />
        <path d="M377.6 140.8Q381.2 141.6 382 146.4H378.6Z" fill="var(--sa-rock)" />
        <path
          d="M347.4 124Q352.4 116.6 361 120L360.2 122.6Q353.8 120.4 349.4 126Z"
          fill="var(--sa-grass)"
        />
        <path
          d="M8 125Q34 120.5 60 116.5Q80 113.5 100 112Q120 110 140 108.5L176 105L232 100.5L306 96.6Q309 97 311 99L309 102.6L232 106.5L176 111Q156 113.5 140 114.5Q120 116 100 118Q80 120 60 122.5Q34 126 8 131Z"
          fill="var(--sa-grass)"
        />
        <path
          d="M140 114.5Q156 113.5 176 111L232 106.5L309 102.6"
          stroke="var(--sa-slope)"
          strokeWidth="1.2"
        />
        <Trees list={BACK} id={id} />
        <path
          d="M214 146.6Q217 141 222.4 143Q224.8 139.6 228.8 142.4Q231.4 144.2 231.4 146.6ZM294 146.4Q296.6 142 301 143.4Q304 140.8 307 143.8Q308.6 145.2 308.4 146.4Z"
          fill="var(--sa-rock-mid)"
        />
        <path
          d="M120 148Q140 145.4 162 147.2T204 146.6T248 147T292 146.4T336 146.8M340 147.4Q354 144.6 368 147T386 147"
          stroke="var(--sa-foam)"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
        <path
          d="M150 151.4H164M226 152H244M300 151.4H318M352 151.6H364"
          stroke="var(--sa-foam)"
          strokeWidth="1.3"
          strokeLinecap="round"
          opacity=".7"
        />
      </g>
      <circle className="signal-art-night" cx="241" cy="97" r="22" fill={u("glow")} />
      <path
        d="M247.2 79Q245 76.6 247.6 74.4Q250 72.4 248 69.6"
        stroke="var(--sa-cloud)"
        strokeWidth="1.3"
        strokeLinecap="round"
        opacity=".75"
      />
      <path d="M235.4 93.4H252.6V104.6H235.4Z" fill="var(--sa-wall)" />
      <path d="M220 104.6V93.4L228 85.4L236 93.4V104.6Z" fill="var(--sa-wall-shade)" />
      <path d="M228 84.4H249.6L255.4 93.8H235.6Z" fill="var(--sa-roof)" />
      <path
        d="M218.6 94.4L228 84.4L237.4 94.4"
        stroke="var(--sa-roof)"
        strokeWidth="1.8"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <path d="M245.4 80.4h3.6V87h-3.6Z" fill="var(--sa-roof)" />
      <path
        d="M239 96.4h4.2v4.2H239ZM246 96.4h4.2v4.2H246ZM226.6 90.6h2.8v2.8h-2.8Z"
        fill="var(--sa-window)"
      />
      <path d="M225.8 97.6h4.4v7h-4.4Z" fill="var(--sa-door)" />
      <path d={"M" + (TX - 14) + " 100.4h28v2.8h-28Z"} fill="var(--sa-stone)" />
      <path d={TOWER} fill="var(--sa-red)" />
      <path d={BANDS} fill="var(--sa-white)" />
      <path d={SHADE} fill="var(--sa-steel)" opacity=".2" />
      <path d={BRACES} stroke="var(--sa-steel)" strokeWidth=".8" opacity=".38" />
      <path d={LEGS} stroke="var(--sa-steel)" strokeWidth="1.3" strokeLinecap="round" />
      <path d={"M" + (TX - 8) + " 37.6h16v3h-16Z"} fill="var(--sa-steel)" />
      <path
        d={"M" + TX + " 38V26.4M" + (TX - 3.6) + " 32h7.2"}
        stroke="var(--sa-steel)"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
      <path
        d="M277.4 58H281M286 58L290.4 56.4"
        stroke="var(--sa-steel)"
        strokeWidth="1.1"
        strokeLinecap="round"
      />
      <path d="M285 51.5Q277 57 284.4 64.6Q286.6 58 285 51.5Z" fill="var(--sa-white)" />
      <g transform={"translate(" + TX + " " + TY + ")"}>
        <circle className="signal-art-halo" r="13" fill={u("glow")} />
        <path
          className="signal-art-ghost"
          d={GHOST}
          stroke="var(--sa-ghost)"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeDasharray=".1 4.4"
        />
        <g className="signal-art-arcs" stroke="var(--sa-gold)" strokeLinecap="round">
          {ARCS.map(({ d, w, o }, i) => (
            <path
              key={d}
              className={i > 2 ? "signal-art-arc signal-art-far" : "signal-art-arc"}
              style={{ "--sa-i": i } as CSSProperties}
              d={d}
              strokeWidth={w}
              strokeOpacity={o}
            />
          ))}
        </g>
        <circle className="signal-art-lamp" r="2.9" />
      </g>
      <path
        d="M6 128Q36 126 64 134Q96 143 126 146Q142 147.6 156 150Q120 157 84 151Q40 144 6 128Z"
        fill="var(--sa-pine)"
      />
      <path
        d="M542 135L548 121.6L562 115.6L588 113.4L606 119.4L611 135Z"
        fill="var(--sa-rock-mid)"
      />
      <path d="M542 135L548 121.6L562 115.6L568.6 119.6L562.4 135Z" fill="var(--sa-rock)" />
      <path d="M588 113.4L606 119.4L611 135H598.6L596 120.6Z" fill="var(--sa-rock-shade)" />
      <path
        d="M547.4 122.4Q566 111.4 606.6 118.4L605.4 121.8Q578 116.6 553.4 124Z"
        fill="var(--sa-grass)"
      />
      <Trees list={FRONT} id={id} />
      <path
        d="M536 136.4Q556 133.4 576 136T616 135.4"
        stroke="var(--sa-foam)"
        strokeWidth="1.6"
        strokeLinecap="round"
        opacity=".85"
      />
      <path
        d="M428 155.6H466M438 159.2H460"
        stroke="var(--sa-foam)"
        strokeWidth="1.5"
        strokeLinecap="round"
        opacity=".85"
      />
      <path d="M474 150.6V122.4" stroke="var(--sa-steel)" strokeWidth="1.5" />
      <path d="M472.4 124.6Q463 136 458.4 148.6H472.4Z" fill="var(--sa-white)" />
      <path d="M462.5 139.2H472.4V142.6H460.9Z" fill="var(--sa-red)" />
      <path d="M475.8 126.4L489 148.6H475.8Z" fill="var(--sa-sail)" />
      <path d="M474 121.6l5.6 1.8-5.6 1.8Z" fill="var(--sa-red)" />
      <path d="M459.6 150H491L484.6 156.6H465.4Z" fill="var(--sa-steel)" />
      <path d="M462.6 152.6H487.8" stroke="var(--sa-white)" strokeWidth=".9" opacity=".8" />
      <path
        className="signal-art-day"
        d={BIRDS}
        stroke="var(--sa-wing)"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </>
  );
});

export const SignalArt = memo(function SignalArt({
  busy = false,
  pulse = 0,
  online = true,
}: {
  busy?: boolean;
  pulse?: number;
  online?: boolean;
}) {
  const id = "sa" + useId().replace(/[^\w-]/g, "");
  const [start] = useState(pulse);
  const state = !online ? "offline" : busy ? "busy" : "idle";
  return (
    <svg
      className="signal-art"
      viewBox="0 0 620 188"
      fill="none"
      aria-hidden="true"
      data-state={state}
    >
      <Scene id={id} />
      {online && pulse !== start && (
        <g key={pulse} transform={"translate(" + TX + " " + TY + ")"}>
          <circle className="signal-art-flare" r="8" fill={"url(#" + id + "glow)"} />
          <path
            className="signal-art-wave"
            d={WAVE}
            stroke="var(--sa-gold)"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </g>
      )}
    </svg>
  );
});
