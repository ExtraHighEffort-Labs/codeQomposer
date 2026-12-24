import { useId, memo } from "react";
const trees: Array<[number, number, number]> = [
  [42, 124, 0.43],
  [63, 117, 0.62],
  [78, 131, 0.92],
  [94, 132, 0.6],
  [109, 124, 0.32],
  [124, 131, 0.64],
  [156, 132, 0.48],
  [173, 130, 0.28],
  [188, 146, 0.72],
  [207, 144, 0.38],
  [222, 147, 0.6],
  [245, 151, 0.29],
  [268, 147, 0.21],
  [387, 142, 0.42],
  [401, 136, 0.7],
  [423, 141, 1.03],
  [438, 132, 0.58],
  [456, 126, 0.86],
  [474, 121, 0.43],
  [503, 114, 0.32],
  [519, 120, 0.5],
];
const stars: Array<[number, number, number]> = [
  [119, 64, 2],
  [183, 35, 3],
  [208, 26, 1.6],
  [263, 54, 1.6],
  [296, 23, 2.5],
  [328, 30, 1.8],
  [362, 18, 2.3],
  [388, 48, 1.9],
  [418, 51, 3.4],
  [450, 37, 1.6],
  [158, 62, 2.6],
  [493, 69, 2.6],
];
function Star({ x, y, s = 5 }: { x: number; y: number; s?: number }) {
  return (
    <path
      transform={"translate(" + x + " " + y + ") scale(" + s / 7 + ")"}
      d="M0-8Q.6-.9 7 0 .6.8 0 8-.8.7-7 0-.8-.7 0-8Z"
    />
  );
}
export const Observatory = memo(function Observatory({
  focus,
  total,
  reviewed,
  complete,
}: {
  focus: number;
  total: number;
  reviewed: number;
  complete: boolean;
}) {
  const id = useId().replaceAll(":", ""),
    url = (k: string) => "url(#" + id + k + ")";
  const index = focus / Math.max(total - 1, 1);
  const angle = complete ? -8 : -31 + 24 * index;
  const lit = complete || reviewed > 0;
  return (
    <svg className="cr-outlook" viewBox="0 0 590 174" fill="none" aria-hidden>
      <defs>
        <linearGradient x1="0" y1="0" x2="0" y2="1" id={id + "sky"}>
          <stop stopColor="var(--cv-sky)" />
          <stop offset=".87" stopColor="var(--cv-haze)" />
        </linearGradient>
        <linearGradient id={id + "wind"}>
          <stop stopColor="var(--cv-wind)" stopOpacity="0" />
          <stop offset=".19" stopColor="var(--cv-wind)" />
          <stop offset=".81" stopColor="var(--cv-wind)" />
          <stop offset="1" stopColor="var(--cv-wind)" stopOpacity="0" />
        </linearGradient>
        <linearGradient x2=".15" y2="1" id={id + "top"}>
          <stop stopColor="var(--cv-linen)" />
          <stop offset="1" stopColor="var(--cv-sand)" />
        </linearGradient>
        <linearGradient id={id + "beam"}>
          <stop stopColor="var(--cv-ray)" stopOpacity=".98" />
          <stop offset="1" stopColor="var(--cv-ray)" stopOpacity=".04" />
        </linearGradient>
        <mask id={id + "moon"}>
          <rect width="590" height="174" fill="var(--color-white)" />
          <circle className="cr-night-sky" cx="202" cy="61" r="37" fill="var(--color-black)" />
        </mask>
      </defs>
      <g stroke={url("wind")} strokeWidth=".75" opacity=".68">
        {Array.from({ length: 8 }, (_, i) => (
          <path
            key={i}
            transform={"translate(0 " + i * 5.3 + ")"}
            d="M0 76Q55 82 112 49T217 39Q283 60 356 43C446 18 468 86 594 28"
          />
        ))}
      </g>
      <path
        fill={url("sky")}
        d="M37 115C130 118 137 49 213 57C262 63 286 8 349 15C429 21 443 102 549 108C500 170 149 184 37 115"
      />
      <circle cx="217" cy="74" r="43" fill="var(--cv-sun)" mask={url("moon")} />
      <g stroke="var(--cv-ice)" strokeLinecap="round" strokeWidth="3.8">
        <path d="M128 74h75m-32-8h20m48-13h71m-38 6h18m115 16h54m-33 7h32" />
      </g>
      <g stroke="var(--cv-wing)" strokeWidth="1.7" strokeLinecap="round">
        <path d="M119 57q6-2 10 3 3-7 10-6m7-11q6-2 10 3 2-6 10-6m100-6q5-2 8 2 2-5 8-5" />
      </g>
      <g className="cr-night-sky" fill="var(--cv-glow)">
        {stars.map(([x, y, s]) => (
          <Star key={x} x={x} y={y} s={s} />
        ))}
      </g>
      <path
        fill="var(--cv-ice)"
        d="m88 114 67-41 17 13 57-24 48 38 25-21 26 15 66-44 53 35 21-5 39 33-58 25-305-1Z"
      />
      <path
        fill="var(--cv-far)"
        d="m82 114 68-38 5-3-8 16 11-3 7 4 7-4 57-24-16 26 11-6 3 5 14-7 36 20 25-21 3 16 19 4 70-49-24 37 13-5 3 6 11-15 21 17 11-7 18 2 22-5 41 34-59 20-294-3Z"
      />
      <path
        fill="var(--cv-mid)"
        d="m49 118 53-18 51 4 50-17-7 16 32-8 1-33 7 28 13-5 40 24 32 2 73-61-4 43 29-3 17 6 18-4 12 8 57 14-105 27-290 4Z"
      />
      <path
        fill="var(--cv-fog)"
        d="M53 114Q123 93 158 110Q192 118 221 110Q316 75 375 108Q406 118 440 106Q472 96 522 113Q420 161 200 156Z"
      />
      <path fill="var(--cv-lake)" d="m76 117 127-8 90 5 90-4 75 8-101 32-169-3Z" />
      <path
        fill="var(--cv-ice)"
        opacity=".8"
        d="M122 118h70l-11 2h-45Zm84 6h39l-20 2h-44Zm-36 8h33l-11 2h-36Zm61-14h36l-4 1h-40Z"
      />
      <path
        fill="var(--cv-trees)"
        d="M35 116Q88 91 131 110L192 119L141 123L219 131L244 152Q115 145 35 116ZM549 110L475 102L412 124L353 117L240 150Q460 154 549 110Z"
      />
      <path fill="var(--cv-pine)" d="M237 128L279 107L312 97L393 116L429 130L386 147L246 155Z" />
      <path
        fill="var(--cv-slope)"
        d="M136 134Q211 145 263 118Q297 103 375 113Q417 118 513 116Q444 154 321 160Q210 163 136 134Z"
      />
      <path fill="var(--cv-grass)" d="m201 143 94-27 55 2-41 6 81 6 14 12-71 18-120-11Z" />
      <path
        fill="var(--cv-path)"
        d="M328 116q-93 3-42 16 37 9 20 13l-67 11 41 5q99-11 28-26t20-19Z"
      />
      <g transform="translate(251 100)">
        <path d="M-13 17V4H13V17" fill="var(--cv-plaster)" />
        <path d="M-14 5a14 14 0 0 1 28 0Z" fill="var(--cv-dome)" />
        <path d="M0-9q9 5 8 14h6A14 14 0 0 0 0-9Z" fill="var(--cv-shade)" />
        <path d="M-15 4H15V7H-15ZM-7 10H-3V17H-7ZM7 9H10V13H7Z" fill="var(--cv-rim)" />
      </g>
      <g transform="translate(328 72)">
        <path fill="var(--cv-base)" d="M-46 45v-35h92v35l-10 3h-61Z" />
        <path fill="var(--cv-sunlit)" d="M-42 42V15h84v29l-31 2-34-1Z" />
        <path fill="var(--cv-shadow)" d="m9 18 33-3v29l-13 1-20 1Z" />
        <path fill="var(--cv-wall)" d="M30 16h12v28l-12 2Z" />
        <path fill="var(--cv-entrance)" d="M-42 19h84v4h-84ZM-8 46V32a8 8 0 0 1 16 0v14Z" />
        <path fill="var(--cv-door)" d="M-6 46V33a6 6 0 0 1 12 0v13Z" />
        {[-34, -22, 15, 28].map((x, i) => (
          <g key={x}>
            <path fill="var(--cv-sill)" d={"M" + x + " 39v-11h7v11Z"} />
            <rect
              x={x + 1.5}
              y={29.5}
              width="4"
              height="6.5"
              fill={lit || i === 0 ? "var(--cv-lamp)" : "var(--cv-pane)"}
            />
          </g>
        ))}
        <g stroke="var(--cv-rail)" strokeWidth="1.5">
          <path d="M-50 15V8H50V15" />
          {Array.from({ length: 11 }, (_, i) => (
            <path d={"M" + (10 * i - 50) + " 7v9"} key={i} />
          ))}
        </g>
        <path fill="var(--cv-deck)" d="M-52 14H52v6H-52Z" />
        <path fill="var(--cv-brass)" d="M-49 15h98v2h-98Z" />
        <path d="M-44 10a44 44 0 0 1 88 0Z" fill={url("top")} />
        <path fill="var(--cv-roof)" d="M0-34Q23-28 25 10H44A44 44 0 0 0 0-34" />
        <path fill="var(--cv-east)" d="M2-34Q31-27 34 10H44A44 44 0 0 0 2-34" />
        <path d="M-29 9Q-27-31-3-34M-11 9Q-11-24 1-34" stroke="var(--cv-seam)" strokeWidth="1.2" />
        <path d="M2-34Q22-30 28 10H7Q7-18 2-34Z" fill="var(--cv-slot)" />
        <path d="M-44 10H44" stroke="var(--cv-lip)" strokeWidth="3" />
        <g transform="translate(16 0)">
          <g className="cr-telescope" style={{ transform: "rotate(" + angle + "deg)" }}>
            <path d="m67-6 67-9V15L67 6Z" fill={url("beam")} />
            <path d="M-5-6H26V6H-5Z" fill="var(--cv-mount)" />
            <path d="M11-10H64V10H11Z" fill="var(--cv-tube)" />
            <path d="M16-7H57V4H16Z" fill="var(--cv-lens)" />
            <path d="M15 4h42v3H15Z" fill="var(--cv-reflection)" />
            <path fill="var(--cv-cap)" d="M8-11h6V11H8ZM55-12H68V12H55ZM28-10H33V10H28Z" />
            <path d="M59-11H63V11H59ZM25-9H28V9H25Z" fill="var(--cv-band)" />
            <path d="M8-4H1v8h7ZM68-8h3V8H68Z" fill="var(--cv-glass)" />
            <circle r="8" fill="var(--cv-pivot)" />
            <circle r="4" fill="var(--cv-hub)" />
            <g className="cr-aim" fill="var(--cv-star)">
              <Star x={104} y={0} s={8} />
              <Star x={117} y={-7} s={3.1} />
              <Star x={113} y={8} s={2.5} />
            </g>
          </g>
        </g>
      </g>
      <path
        fill="var(--cv-pine)"
        d="M34 116q86 0 142 19l-22 1 78 19Q83 148 34 116Zm518-6-73 2-80 16 25 3-80 28q150-10 208-49Z"
      />
      {trees.map(([x, y, k], i) => (
        <g
          key={x}
          transform={"translate(" + x + " " + y + ") scale(" + k + ")"}
          fill={i % 4 === 0 ? "var(--cv-trees)" : "var(--cv-pine)"}
        >
          <path d="M-1 4v-8H-13l7-14h-5l8-15h-4l7-17 7 17H3l8 15H6l7 14H1v8Z" />
        </g>
      ))}
      <g fill="var(--cv-trees)">
        <path d="m363 124 9-14 7 12 11-6 21 12-31 7zM217 136l12-16 8 9 5-4 15 10z" />
      </g>
      {complete && (
        <g fill="var(--cv-spark)" className="cr-constellation">
          {(
            [
              [152, 55, 6],
              [262, 50, 4],
              [295, 25, 7],
              [344, 13, 3],
              [440, 30, 6],
              [472, 64, 5],
            ] as const
          ).map(([x, y, s]) => (
            <Star key={x} x={x} y={y} s={s} />
          ))}
        </g>
      )}
    </svg>
  );
});
