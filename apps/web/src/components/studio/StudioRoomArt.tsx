import { useId } from "react";

/** Units of the drawn room: the wall meets the floor at 118 and the front edge is at 200. */
export const ROOM_HEIGHT = 200;
const ROOM_WIDTH = 2000;

const range = (count: number) => Array.from({ length: count }, (_, index) => index);

const SWAG = 125;
const BULBS = range(ROOM_WIDTH / 25).map((index) => {
  const x = 12.5 + index * 25;
  const along = (x % SWAG) / SWAG;
  return { x, y: 11 + 4 * 15 * along * (1 - along) };
});
const GARLAND = range(ROOM_WIDTH / SWAG)
  .map((index) => `Q${index * SWAG + SWAG / 2} 41 ${(index + 1) * SWAG} 11`)
  .join("");

/** Boards widen toward the viewer, and each row starts its joints somewhere else. */
const BOARD_ROWS = [
  { y: 118, height: 9, length: 130, shift: 20 },
  { y: 127, height: 12, length: 160, shift: 95 },
  { y: 139, height: 15, length: 190, shift: 40 },
  { y: 154, height: 18, length: 220, shift: 130 },
  { y: 172, height: 22, length: 250, shift: 60 },
];
const BOARDS = BOARD_ROWS.flatMap(({ y, height, length, shift }, row) =>
  range(Math.ceil(ROOM_WIDTH / length) + 1).map((index) => ({
    x: index * length - shift,
    y,
    height,
    length,
    tone: (index * 7 + row * 3) % 5,
  })),
);

const BOARD_PATHS = [0, 1, 2].map((shade) =>
  BOARDS.filter(({ tone }) => tone % 3 === shade)
    .map(
      ({ x, y, height, length }) => `M${x} ${y}h${length - 0.8}v${height - 0.8}h${0.8 - length}z`,
    )
    .join(""),
);
const GRAIN = BOARDS.filter(({ tone }) => tone > 1)
  .map(
    ({ x, y, height, length }) =>
      `M${x + 12} ${y + height * 0.55}q${length * 0.2}-2.4 ${length * 0.42} 0t${length * 0.36}-.6`,
  )
  .join("");

const zigzag = (left: number, right: number, y: number, step: number, rise: number) =>
  range(Math.round((right - left) / step) + 1)
    .map((index) => `${index ? "L" : "M"}${left + index * step} ${index % 2 ? y - rise : y}`)
    .join("");

/** The wall, garland, floor and rug. Wider than any window, so a narrow room shows its middle. */
export function RoomShell() {
  const id = useId();
  return (
    <svg viewBox={`0 0 ${ROOM_WIDTH} ${ROOM_HEIGHT}`} focusable="false">
      <defs>
        <radialGradient id={`${id}pool`}>
          <stop offset="0" stopColor="var(--art-glow)" stopOpacity=".75" />
          <stop offset=".55" stopColor="var(--art-glow-edge)" stopOpacity=".24" />
          <stop offset="1" stopColor="var(--art-glow-edge)" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={`${id}fall`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="var(--art-gloom)" stopOpacity=".34" />
          <stop offset=".3" stopColor="var(--art-gloom)" stopOpacity=".06" />
          <stop offset="1" stopColor="var(--art-gloom)" stopOpacity=".2" />
        </linearGradient>
        <pattern id={`${id}plank`} width="25" height="118" patternUnits="userSpaceOnUse">
          <path fill="var(--room-wall-low)" d="M0 0h1v118H0z" />
          <path fill="var(--room-wall-high)" d="M1 0h.8v118H1z" />
        </pattern>
        <pattern id={`${id}panel`} width="100" height="26" y="88" patternUnits="userSpaceOnUse">
          <path fill="var(--room-panel)" d="M0 0h100v26H0z" />
          <path fill="var(--room-wall-low)" d="M7 6h86v15H7z" />
          <path fill="var(--room-panel-high)" d="M7 21h86v1.2H7zM92 6h1.2v16H92z" />
          <path fill="var(--room-panel)" d="M10 9h80v10H10z" />
        </pattern>
      </defs>

      <path fill="var(--room-wall)" d="M0 0h2000v118H0z" />
      <path fill={`url(#${id}plank)`} d="M0 0h2000v90H0z" />
      <path fill={`url(#${id}panel)`} d="M0 88h2000v26H0z" />
      <path fill="var(--room-panel-high)" d="M0 86h2000v2.6H0z" />
      <path fill="var(--room-wall-low)" d="M0 88.6h2000v1.4H0z" />
      <path fill={`url(#${id}fall)`} d="M0 0h2000v118H0z" />
      {range(8).map((index) => (
        <ellipse
          key={index}
          cx={125 + index * 250}
          cy="34"
          rx="150"
          ry="66"
          fill={`url(#${id}pool)`}
          opacity="var(--room-glow)"
        />
      ))}

      <path fill="var(--room-oak)" d="M0 0h2000v6H0z" />
      <path fill="var(--room-oak-high)" d="M0 0h2000v1.6H0z" />
      <path fill="var(--room-oak-low)" d="M0 6h2000v2H0z" />

      <path fill="var(--room-floor-line)" d="M0 118h2000v76H0z" />
      {[0, 1, 2].map((tone) => (
        <path key={tone} fill={`var(--room-floor-${tone})`} d={BOARD_PATHS[tone]} />
      ))}
      <path fill="none" stroke="var(--room-floor-line)" strokeWidth=".6" opacity=".45" d={GRAIN} />
      <path fill="var(--room-shade)" d="M0 118h2000v5H0z" />
      <path fill="var(--room-panel-high)" d="M0 112h2000v6.4H0z" />
      <path fill="var(--room-wall-low)" d="M0 117.4h2000v1.2H0z" />

      <path fill="var(--room-shade)" d="M536 150h928l84 42H452z" />
      <path fill="var(--room-rug-low)" d="M540 147h920l82 42H458z" />
      <path fill="var(--room-rug)" d="M548 149.5h904l70 36.5H478z" />
      <path
        fill="none"
        stroke="var(--room-rug-cream)"
        strokeWidth="1.5"
        d="M554 152h892l60 31.5H494z"
      />
      <g fill="none" strokeLinejoin="round">
        <path stroke="var(--room-rug-teal)" strokeWidth="2.4" d={zigzag(548, 1452, 160, 11.3, 4)} />
        <path
          stroke="var(--room-rug-cream)"
          strokeWidth="1.5"
          d={zigzag(526, 1474, 169.5, 15.8, 5.5)}
        />
        <path
          stroke="var(--room-rug-low)"
          strokeWidth="2.2"
          d={zigzag(516, 1484, 178.5, 13.83, 4.5)}
        />
      </g>
      <path
        stroke="var(--room-rug-cream)"
        strokeWidth="1.3"
        strokeLinecap="round"
        d={range(10)
          .map((index) => {
            const y = 149 + index * 4.2;
            const inset = 540 - (y - 147) * 1.95;
            return `M${inset} ${y}h-7M${ROOM_WIDTH - inset} ${y}h7`;
          })
          .join("")}
      />

      {range(8).map((index) => (
        <ellipse
          key={index}
          cx={125 + index * 250}
          cy="160"
          rx="130"
          ry="34"
          fill={`url(#${id}pool)`}
          opacity="var(--room-pool)"
        />
      ))}

      <path fill="var(--room-oak)" d="M0 194h2000v6H0z" />
      <path fill="var(--room-oak-high)" d="M0 194h2000v1.4H0z" />

      <path fill="none" stroke="var(--room-cord)" strokeWidth="1" d={`M0 11${GARLAND}`} />
      <path
        fill="none"
        stroke="var(--room-bulb)"
        strokeWidth="13"
        strokeLinecap="round"
        opacity="var(--room-halo)"
        d={BULBS.map(({ x, y }) => `M${x} ${y + 3.4}v.1`).join("")}
      />
      <path
        fill="none"
        stroke="var(--room-cord)"
        strokeWidth="2"
        d={BULBS.map(({ x, y }) => `M${x} ${y}v2`).join("")}
      />
      <path
        fill="none"
        stroke="var(--room-bulb)"
        strokeWidth="3.8"
        strokeLinecap="round"
        d={BULBS.map(({ x, y }) => `M${x} ${y + 3.4}v1`).join("")}
      />
    </svg>
  );
}

const pine = (x: number, y: number, size: number) =>
  `M${x} ${y - size * 2.6}l${size * 0.55} ${size}h${-size * 0.22}l${size * 0.45} ${size * 0.85}h${-size * 0.25}l${size * 0.45} ${size * 0.95}h${-size * 1.96}l${size * 0.45} ${-size * 0.95}h${-size * 0.25}l${size * 0.45} ${-size * 0.85}h${-size * 0.22}z`;

/** A window onto the mountains, by day or under the moon. */
export function RoomWindow() {
  const id = useId();
  return (
    <svg viewBox="0 0 210 104" focusable="false">
      <defs>
        <linearGradient id={`${id}sky`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="var(--room-sky)" />
          <stop offset="1" stopColor="var(--room-horizon)" />
        </linearGradient>
        <clipPath id={`${id}glass`}>
          <path d="M9 6h192v80H9z" />
        </clipPath>
      </defs>
      <path fill="var(--room-shade)" d="M3 5h210v92H3z" />
      <path fill="var(--room-oak)" d="M2 0h206v92H2z" />
      <path fill="var(--room-oak-high)" d="M2 0h206v2.2H2z" />
      <path fill="var(--room-oak-low)" d="M7 4h196v84H7z" />
      <g clipPath={`url(#${id}glass)`}>
        <path fill={`url(#${id}sky)`} d="M9 6h192v80H9z" />
        <g fill="var(--art-star)" opacity="var(--room-stars)">
          {[
            [24, 15, 0.9],
            [41, 26, 0.6],
            [58, 13, 0.7],
            [88, 20, 0.9],
            [104, 11, 0.6],
            [126, 24, 0.7],
            [171, 14, 0.8],
            [188, 27, 0.6],
          ].map(([x, y, r]) => (
            <circle key={x} cx={x} cy={y} r={r} />
          ))}
        </g>
        <circle cx="150" cy="25" r="16" fill="var(--room-orb)" opacity=".22" />
        <circle cx="150" cy="25" r="9" fill="var(--room-orb)" />
        <circle cx="154" cy="22.5" r="8" fill="var(--room-sky)" opacity="var(--room-stars)" />
        <g fill="var(--art-cloud)" opacity="var(--room-clouds)">
          <path d="M28 27c0-4 5-5.5 8-3 2-5 10-4.5 11 .5 5-1 7 5 2 5.5H31c-2 0-3-1-3-3z" />
          <path d="M96 18c0-3 4-4 6-2 2-3.5 8-3 8.5.6 4-.5 5 4 1.5 4H98c-1.5 0-2-1-2-2.6z" />
        </g>
        <path
          fill="var(--room-far)"
          d="M9 62 31 41l10 9 17-22 19 23 12-10 23 21 20-25 15 15 14-9 31 22v24H9z"
        />
        <path
          fill="var(--room-snow)"
          d="m58 28 7.5 9-4 1.5-3.5-3-4 4-3.2-1.7zM132 37l5.5 5.5-3 1.5-2.7-2.3-3.3 2.3-2-.8z"
        />
        <path
          fill="var(--room-mid)"
          d="M9 70c18-12 34-13 52-3s31 4 47-4 34-9 51 1 29 6 42-1v23H9z"
        />
        <path
          fill="var(--room-mist)"
          d="M9 71c26 6 44-3 70 1s44 7 68 0 38-3 54 1v5c-20-3-38 3-62 4s-40-6-66-5-44 5-64 1z"
        />
        <path fill="var(--room-near)" d="M9 80c30-8 60-5 92-2s66-6 100-2v10H9z" />
        <path
          fill="var(--room-pine)"
          d={[
            pine(17, 86, 11),
            pine(31, 86, 8),
            pine(82, 86, 7),
            pine(92, 86, 9.5),
            pine(119, 86, 7),
            pine(176, 86, 8.5),
            pine(191, 86, 12),
          ].join("")}
        />
        <path
          fill="var(--art-light)"
          opacity=".1"
          d="m24 86 38-80h16L40 86zM112 86l38-80h7l-38 80z"
        />
      </g>
      <path fill="var(--room-oak)" d="M70 4h5v84h-5zM135 4h5v84h-5z" />
      <path fill="var(--room-oak-high)" d="M70 4h1.3v84H70zM135 4h1.3v84H135z" />
      <path fill="var(--room-shade)" d="M9 6h192v2.5H9z" />
      <path fill="var(--room-oak-high)" d="M-1 90h212v4H-1z" />
      <path fill="var(--room-oak-low)" d="M-1 94h212v3H-1z" />
      <g>
        <path fill="var(--room-pot)" d="M94 79h17l-2 11H96z" />
        <path fill="var(--room-pot-low)" d="M93 78h19v3H93z" />
        <path
          fill="var(--room-leaf)"
          d="M102 79c-9-1-13-8-12-15 7 1 12 7 12 15zM103 79c0-9 4-15 11-17 2 8-3 15-11 17z"
        />
        <path fill="var(--room-leaf-high)" d="M102 79c-5-6-5-14 0-20 6 6 6 14 0 20z" />
      </g>
    </svg>
  );
}

const SPINES = [
  "var(--room-rug)",
  "var(--room-mustard)",
  "var(--room-leaf-low)",
  "var(--room-paper)",
  "var(--room-blue)",
  "var(--room-rose)",
  "var(--room-rug-teal)",
];

function Books({ x, y, widths }: { x: number; y: number; widths: readonly number[] }) {
  return widths.map((width, index) => {
    const left = x + widths.slice(0, index).reduce((sum, each) => sum + each, 0);
    const height = 15 + ((index * 5 + widths.length) % 4) * 1.6;
    const top = y - height;
    return (
      <g key={left}>
        <path
          fill={SPINES[(index * 3 + widths.length) % SPINES.length]}
          d={`M${left} ${top}h${width - 0.6}v${height}h${0.6 - width}z`}
        />
        <path fill="var(--art-light)" opacity=".16" d={`M${left} ${top}h1v${height}h-1z`} />
        <path
          fill="var(--art-ink)"
          opacity=".28"
          d={`M${left} ${top + 3}h${width - 0.6}v1h${0.6 - width}zM${left} ${y - 4}h${width - 0.6}v1h${0.6 - width}z`}
        />
      </g>
    );
  });
}

export function RoomShelf() {
  return (
    <svg viewBox="0 0 100 116" focusable="false">
      <path fill="var(--room-shade)" d="M5 111h96l4 5H1zM96 14h7v98h-7z" />
      <path fill="var(--room-oak-low)" d="M2 12h96v101H2z" />
      <path fill="var(--room-oak)" d="M2 12h4.5v101H2zM93.5 12H98v101h-4.5z" />
      <path fill="var(--room-oak-high)" d="M0 9h100v4.5H0zM2 13.5h1.2V113H2z" />
      <path
        fill="var(--room-oak-deep)"
        d="M6.5 13.5h87V37h-87zM6.5 40.5h87v24h-87zM6.5 68h87v17h-87z"
      />
      <path fill="var(--room-shade)" d="M6.5 13.5h87v3h-87zM6.5 40.5h87v3h-87zM6.5 68h87v3h-87z" />
      <Books x={9} y={37} widths={[5, 6, 4.5, 7, 5, 6]} />
      <path fill="var(--room-rose)" d="m43.5 37 5-18.5 5.2 1.4L48.8 37z" />
      <Books x={9} y={64.5} widths={[7, 5, 6, 5]} />
      <Books x={64} y={64.5} widths={[5, 7, 5, 6, 4.5]} />
      <g>
        <path fill="var(--room-walnut)" d="M58 21.5h31q2 0 2 2V37H56V23.5q0-2 2-2z" />
        <path fill="var(--room-paper)" d="M60 25h14v8.5H60z" />
        <path
          stroke="var(--room-walnut)"
          strokeWidth=".9"
          d="M62 25v8.5M64.5 25v8.5M67 25v8.5M69.5 25v8.5M72 25v8.5"
        />
        <circle cx="82" cy="27.5" r="3.4" fill="var(--room-mustard)" />
        <path stroke="var(--room-walnut)" strokeWidth=".9" d="m82 27.5 1.8-2" />
        <path fill="var(--room-paper)" d="M78 33h8v1.4h-8z" />
        <path stroke="var(--room-iron)" strokeWidth=".8" d="m85 21.5 5-9" />
      </g>
      <Books x={9} y={85} widths={[6, 5, 4]} />
      <path fill="var(--room-paper)" d="M30 80h21v5H30z" />
      <path fill="var(--room-rug)" d="M32 75.5h20V80H32z" />
      <circle cx="64" cy="77" r="6.5" fill="var(--room-blue)" />
      <path
        fill="var(--room-leaf)"
        d="M60 74c3-3 5-1 5 1s-4 2-4 4-2-3-1-5zM66.5 78c2-1 3 0 3 1s-2 3-3 2z"
      />
      <path fill="var(--room-mustard)" d="M61 83.5h6V85h-6z" />
      <Books x={75} y={85} widths={[6, 5, 5]} />
      <path fill="var(--room-oak)" d="M6.5 87h43v23h-43zM50.5 87h43v23h-43z" />
      <path
        fill="none"
        stroke="var(--room-oak-low)"
        strokeWidth="1.2"
        d="M10 90.5h36v16H10zM54 90.5h36v16H54z"
      />
      <circle cx="46.8" cy="98" r="1.3" fill="var(--room-mustard)" />
      <circle cx="53.2" cy="98" r="1.3" fill="var(--room-mustard)" />
      <g>
        <path fill="var(--room-paper)" d="M72 1h15l-2 8.5H74z" />
        <path
          fill="none"
          stroke="var(--room-leaf-low)"
          strokeWidth="1.2"
          d="M84 2c9 2 12 11 10 21 0 9 4 13 2 23M75 2c-9 0-11 6-11 11"
        />
        <g fill="var(--room-leaf)">
          <ellipse cx="76" cy="-1" rx="6" ry="3.5" transform="rotate(-24 76 -1)" />
          <ellipse cx="85" cy="-1.5" rx="6" ry="3.5" transform="rotate(22 85 -1.5)" />
          <ellipse cx="94" cy="13" rx="4.2" ry="2.6" transform="rotate(48 94 13)" />
          <ellipse cx="91" cy="26" rx="4.2" ry="2.6" transform="rotate(-34 91 26)" />
          <ellipse cx="96" cy="45" rx="4.2" ry="2.6" transform="rotate(70 96 45)" />
          <ellipse cx="64" cy="13" rx="3.8" ry="2.4" transform="rotate(60 64 13)" />
        </g>
        <g fill="var(--room-leaf-high)">
          <ellipse cx="80" cy="-3" rx="5.5" ry="3.4" />
          <ellipse cx="97" cy="20" rx="4" ry="2.5" transform="rotate(30 97 20)" />
          <ellipse cx="97.5" cy="35" rx="4" ry="2.5" transform="rotate(-30 97.5 35)" />
          <ellipse cx="68" cy="5" rx="4" ry="2.5" transform="rotate(-20 68 5)" />
        </g>
      </g>
    </svg>
  );
}

const NOTES = [
  {
    x: 9,
    y: 9,
    width: 20,
    height: 17,
    turn: -4,
    paper: "var(--room-paper)",
    pin: "var(--art-brick)",
  },
  {
    x: 35,
    y: 8,
    width: 19,
    height: 19,
    turn: 3,
    paper: "var(--room-note)",
    pin: "var(--art-teal)",
  },
  {
    x: 61,
    y: 9,
    width: 22,
    height: 16,
    turn: -2,
    paper: "var(--room-mint)",
    pin: "var(--art-amber)",
  },
  {
    x: 89,
    y: 8,
    width: 18,
    height: 19,
    turn: 5,
    paper: "var(--room-paper)",
    pin: "var(--art-sea)",
  },
  {
    x: 12,
    y: 34,
    width: 19,
    height: 18,
    turn: 4,
    paper: "var(--room-mint)",
    pin: "var(--art-teal)",
  },
  {
    x: 86,
    y: 34,
    width: 20,
    height: 17,
    turn: -5,
    paper: "var(--room-note)",
    pin: "var(--art-brick)",
  },
];

export function RoomBoard() {
  return (
    <svg viewBox="0 0 118 124" focusable="false">
      <path fill="var(--room-shade)" d="M4 5h118v60H4z" />
      <path fill="var(--room-oak)" d="M0 0h118v62H0z" />
      <path fill="var(--room-oak-high)" d="M0 0h118v1.6H0z" />
      <path fill="var(--room-oak-low)" d="M4 4h110v54H4z" />
      <path fill="var(--room-cork)" d="M5 5.5h108V57H5z" />
      <g fill="var(--room-cork-low)">
        {range(34).map((index) => (
          <circle
            key={index}
            cx={8 + ((index * 37) % 102)}
            cy={8 + ((index * 23) % 46)}
            r={0.5 + (index % 3) * 0.25}
          />
        ))}
      </g>
      <path
        fill="none"
        stroke="var(--art-brick)"
        strokeWidth=".7"
        d="M19 11 45 10l27 1 26-1M19 11l3 25M98 10l-2 26"
      />
      {NOTES.map(({ x, y, width, height, turn, paper, pin }) => (
        <g key={`${x}:${y}`} transform={`rotate(${turn} ${x + width / 2} ${y})`}>
          <path fill="var(--room-shade)" d={`M${x + 1} ${y + 1.4}h${width}v${height}h${-width}z`} />
          <path fill={paper} d={`M${x} ${y}h${width}v${height}h${-width}z`} />
          <path
            stroke="var(--art-pencil)"
            strokeWidth="1"
            strokeLinecap="round"
            opacity=".5"
            d={`M${x + 3} ${y + 6}h${width - 6}M${x + 3} ${y + 9.5}h${width - 9}M${x + 3} ${y + 13}h${width - 7}`}
          />
          <circle cx={x + width / 2} cy={y + 1.6} r="1.7" fill={pin} />
        </g>
      ))}
      <g>
        <path fill="var(--room-shade)" d="M24 119h72l4 5H20z" />
        <path fill="var(--room-steel)" d="M28 83h62v38H28z" />
        <path fill="var(--room-steel-high)" d="M26 80h66v4H26zM28 84h1.2v37H28z" />
        <path
          fill="none"
          stroke="var(--room-steel-low)"
          strokeWidth="1"
          d="M32 87.5h25v14H32zM61 87.5h25v14H61zM32 104.5h25v13H32zM61 104.5h25v13H61z"
        />
        <path
          stroke="var(--room-iron)"
          strokeWidth="1.6"
          strokeLinecap="round"
          d="M41 92h7M70 92h7M41 109h7M70 109h7"
        />
        <path fill="var(--room-pot)" d="M70 70h16l-2 10H72z" />
        <path fill="var(--room-pot-low)" d="M69 69h18v3H69z" />
        <path
          fill="var(--room-leaf)"
          d="M78 70c-8-1-12-5-12-11 7 0 11 4 12 11zM78 70c1-7 5-11 12-11 0 7-5 11-12 11z"
        />
        <path fill="var(--room-leaf-high)" d="M78 70c-4-5-4-10 0-15 4 5 4 10 0 15z" />
        <path fill="var(--room-rug)" d="M33 76h20v4H33z" />
        <path fill="var(--room-paper)" d="M35 72.5h18V76H35z" />
      </g>
    </svg>
  );
}

/** A clock and a plant shelf, for the wall before the sofa. */
export function RoomClock() {
  return (
    <svg viewBox="0 0 70 92" focusable="false">
      <circle cx="37" cy="22" r="18" fill="var(--room-shade)" />
      <circle cx="35" cy="20" r="18" fill="var(--room-oak)" />
      <circle cx="35" cy="20" r="14.5" fill="var(--room-oak-low)" />
      <circle cx="35" cy="20" r="13.5" fill="var(--room-paper)" />
      <g stroke="var(--art-ink)" strokeWidth="1.3" strokeLinecap="round">
        <path d="M35 9v2M35 29v2M24 20h2M44 20h2" />
        <path strokeWidth="1.8" d="m35 20-6-4M35 20l5-7.5" />
      </g>
      <circle cx="35" cy="20" r="1.7" fill="var(--art-brick)" />
      <path fill="var(--room-shade)" d="M5 86h64v4H5z" />
      <path fill="var(--room-oak)" d="M2 82h66v4H2z" />
      <path fill="var(--room-oak-high)" d="M2 82h66v1.2H2z" />
      <Books x={6} y={82} widths={[5, 4.5, 6]} />
      <path fill="var(--room-paper)" d="M27 73h12l-1.5 9h-9z" />
      <path
        fill="var(--room-leaf-high)"
        d="M33 74c-6-3-7-9-5-13 5 2 7 7 5 13zM33 74c-1-7 3-11 8-12 1 6-2 11-8 12z"
      />
      <path fill="var(--room-pot)" d="M48 72h14l-2 10H50z" />
      <path
        fill="none"
        stroke="var(--room-leaf)"
        strokeWidth="1.3"
        d="M50 73c-4 3-5 9-4 15M60 73c5 2 6 6 5 12"
      />
      <g fill="var(--room-leaf)">
        <ellipse cx="55" cy="69" rx="8" ry="4.5" />
        <ellipse cx="46" cy="81" rx="3.2" ry="2" transform="rotate(60 46 81)" />
        <ellipse cx="46.5" cy="89" rx="3" ry="1.9" transform="rotate(100 46.5 89)" />
        <ellipse cx="65" cy="79" rx="3.2" ry="2" transform="rotate(-50 65 79)" />
        <ellipse cx="65" cy="86" rx="3" ry="1.9" transform="rotate(80 65 86)" />
      </g>
    </svg>
  );
}

const LEAF =
  "M0 0C-9-5-13-15-9-26c3 2 5 5 6 8 0-4 1-8 3-11 2 3 3 7 3 11 1-3 3-6 6-8 4 11 0 21-9 26z";

/** A monstera in a clay pot, standing on the floor. */
export function RoomPlant() {
  return (
    <svg viewBox="0 0 64 104" focusable="false">
      <ellipse cx="32" cy="98" rx="24" ry="5" fill="var(--room-shade)" />
      <g fill="none" stroke="var(--room-leaf-low)" strokeWidth="1.8">
        <path d="M32 74c-2-18-9-26-17-32M32 74c0-24 2-34 4-46M32 74c3-16 10-22 18-26M32 74c-6-9-13-12-20-12M32 74c6-8 12-10 19-9" />
      </g>
      <g fill="var(--room-leaf-low)">
        <path d={LEAF} transform="translate(17 45) rotate(-34) scale(.95)" />
        <path d={LEAF} transform="translate(50 50) rotate(38) scale(.9)" />
      </g>
      <g fill="var(--room-leaf)">
        <path d={LEAF} transform="translate(36 33) rotate(6) scale(1.08)" />
        <path d={LEAF} transform="translate(13 65) rotate(-68) scale(.8)" />
        <path d={LEAF} transform="translate(51 68) rotate(70) scale(.78)" />
      </g>
      <g fill="var(--room-leaf-high)">
        <path d={LEAF} transform="translate(25 60) rotate(-16) scale(.8)" />
        <path d={LEAF} transform="translate(40 63) rotate(20) scale(.76)" />
      </g>
      <path fill="var(--room-pot)" d="M16 74h32l-4 24H20z" />
      <path fill="var(--room-pot-low)" d="M14 71h36v6H14zM38 77h9.5L44 98h-7z" />
    </svg>
  );
}

/** The sofa corner that Nori sleeps in. */
export function RoomLounge() {
  const id = useId();
  return (
    <svg viewBox="0 0 140 178" focusable="false">
      <defs>
        <radialGradient id={`${id}lamp`}>
          <stop offset="0" stopColor="var(--art-glow)" stopOpacity=".9" />
          <stop offset="1" stopColor="var(--art-glow-edge)" stopOpacity="0" />
        </radialGradient>
      </defs>
      <g data-studio-tall="" transform="translate(6 10)">
        <path fill="var(--room-shade)" d="M39 3h64v40H39z" />
        <path fill="var(--room-oak)" d="M36 0h64v40H36z" />
        <path fill="var(--room-paper)" d="M39 3h58v34H39z" />
        <path fill="var(--room-print-sky)" d="M44 7h48v26H44z" />
        <circle cx="80" cy="14.5" r="4" fill="var(--room-mustard)" />
        <path fill="var(--room-rose)" d="m44 28 12-13 9 9 8-7 19 12v4H44z" />
        <path fill="var(--room-rug)" d="M44 30c14-6 30-5 48-1v4H44z" />
      </g>
      <path fill="var(--room-shade)" d="M6 146h128l6 8H0z" />
      <g data-studio-tall="">
        <circle cx="9.5" cy="48" r="34" fill={`url(#${id}lamp)`} opacity="var(--room-lamp)" />
        <path fill="var(--room-iron)" d="M8.5 52h2.4v92H8.5zM1 143h17v3H1z" />
        <path fill="var(--room-shade-lit)" d="M3 34h13.5l5.5 20H-2.5z" />
        <path fill="var(--art-light)" opacity=".2" d="M3 34h4L3 54h-5.5z" />
      </g>
      <path fill="var(--room-sofa-low)" d="M22 146h5v7h-5zM116 146h5v7h-5z" />
      <path fill="var(--room-sofa)" d="M26 78q0-10 10-10h72q10 0 10 10v44H26z" />
      <path fill="var(--room-sofa-high)" d="M30 78q0-7 7-7h33v38H30z" />
      <path fill="var(--room-sofa-high)" d="M73 71h34q7 0 7 7v31H73z" opacity=".8" />
      <path fill="var(--room-sofa-low)" d="M70 71h3v38h-3z" />
      <path fill="var(--room-mustard)" d="m88 88 23-7 7 22-23 7z" />
      <path
        fill="none"
        stroke="var(--art-light)"
        strokeWidth="1"
        opacity=".34"
        d="m91 91 20-6 5 17-20 6zM95 95l12-3.5 3 9-12 3.5z"
      />
      <path fill="var(--room-sofa-high)" d="M27 110h90v14H27z" />
      <path fill="var(--room-sofa)" d="M27 122h90v24H27z" />
      <path fill="var(--room-sofa-low)" d="M27 122h90v2.5H27zM27 142h90v4H27z" />
      <path fill="var(--room-sofa)" d="M14 103q0-9 9-9t9 9v43H14zM112 103q0-9 9-9t9 9v43h-18z" />
      <path fill="var(--room-sofa-high)" d="M16 103q0-7 7-7t7 7v4H16zM114 103q0-7 7-7t7 7v4h-14z" />
    </svg>
  );
}

export function NoriBody({ awake }: { readonly awake: boolean }) {
  return (
    <svg viewBox="0 0 64 34" focusable="false">
      <path fill="var(--room-blue)" d="M2 27.5h30v4H2z" />
      <path fill="var(--room-paper)" d="M3 25h28v2.5H3z" />
      <ellipse cx="38" cy="21" rx="21" ry="11.5" fill="var(--art-cat)" />
      <path
        fill="var(--art-cat-belly)"
        d="M20 27c10 6 28 6 38-1 1 4-4 6.5-20 6.5-12 0-17-2-18-5.5z"
      />
      <path
        fill="none"
        stroke="var(--art-cat-stripe)"
        strokeWidth="2"
        strokeLinecap="round"
        d="M33 10.5c2 3 2 5 1 8M40 10c2 3 2 5 1 8.5M47 11.5c2 3 1.5 5 .5 8"
      />
      <path fill="var(--art-cat)" d="m7 11 1.5-8.5 6 4h5l5.5-4L27 11z" />
      <path fill="var(--art-blush)" d="m9.5 8.5.6-3 3 2zM24.5 8.5l-.6-3-3 2z" />
      <ellipse cx="17" cy="15.5" rx="11.5" ry="9.5" fill="var(--art-cat-high)" />
      <path
        fill="none"
        stroke="var(--art-cat-stripe)"
        strokeWidth="1.5"
        strokeLinecap="round"
        d="M17 6.5v4M13.5 7l.6 2.8M20.5 7l-.6 2.8"
      />
      <ellipse cx="17" cy="19" rx="6" ry="4.2" fill="var(--art-cream)" />
      <path fill="var(--art-brick)" d="M15.6 16.8h2.8L17 18.5z" />
      <g fill="none" stroke="var(--art-ink)" strokeWidth="1.3" strokeLinecap="round">
        <path d="M14.8 20.3c.8.9 1.8.9 2.2 0 .4.9 1.4.9 2.2 0" strokeWidth="1" />
        {awake ? (
          <path d="M9.8 15.5c.8-1.9 2.8-1.9 3.6 0M20.6 15.5c.8-1.9 2.8-1.9 3.6 0" />
        ) : (
          <path d="M9.8 14c.8 1.7 2.8 1.7 3.6 0M20.6 14c.8 1.7 2.8 1.7 3.6 0" />
        )}
      </g>
      <ellipse cx="24" cy="29" rx="6" ry="3.2" fill="var(--art-cream)" />
    </svg>
  );
}

/** Curled forward at rest. It turns around its root, at the right of the body. */
export function NoriTail() {
  return (
    <svg viewBox="0 0 30 30" focusable="false">
      <path
        fill="none"
        stroke="var(--art-cat-tail)"
        strokeWidth="6"
        strokeLinecap="round"
        d="M5 24c9 3 17-2 17-10 0-5-4-7-7-5"
      />
      <path
        fill="none"
        stroke="var(--art-cream)"
        strokeWidth="6"
        strokeLinecap="round"
        d="M17.5 8.6c-.8-.2-1.7 0-2.5.4"
      />
    </svg>
  );
}
