import { memo, useId } from "react";
const trees = [
  [74, 120, 0.42],
  [86, 124, 0.8],
  [101, 123, 1],
  [120, 130, 0.71],
  [136, 131, 0.34],
  [162, 136, 0.55],
  [181, 143, 0.37],
  [133, 143, 0.61],
  [147, 149, 0.96],
  [457, 146, 0.77],
  [439, 151, 0.48],
  [481, 139, 0.94],
  [495, 131, 0.65],
  [512, 127, 0.98],
  [532, 128, 0.68],
  [548, 114, 0.5],
  [464, 151, 1.14],
  [479, 149, 0.58],
  [501, 139, 0.94],
  [516, 137, 0.5],
] as const;
const glints = [
  [136, 59, 1.7],
  [199, 27, 2.1],
  [256, 22, 3.5],
  [302, 45, 2.8],
  [330, 25, 1.8],
  [358, 10, 2.4],
  [393, 38, 2.5],
  [441, 28, 3],
  [478, 55, 2],
] as const;
const cable = (x: number) =>
  x < 214
    ? 92 - 48 * Math.pow((x - 94) / 120, 1.45)
    : x > 412
      ? 92 - 48 * Math.pow((524 - x) / 112, 1.45)
      : 44 + 36 * (1 - Math.pow((x - 313) / 99, 2));
export const PullRequestBridge = memo(function PullRequestBridge({
  stage,
  progress = 0,
}: {
  stage?: string | undefined;
  progress?: number;
}) {
  const id = useId().replaceAll(":", ""),
    fill = (n: string) => "url(#" + id + n + ")";
  const merged = stage === "merged",
    p = Math.min(1, Math.max(0, progress));
  return (
    <svg viewBox="0 0 620 188" className="pr-bridge" fill="none" aria-hidden data-stage={stage}>
      <defs>
        <linearGradient id={id + "sky"} x2="0" y2="1">
          <stop stopColor="var(--cv-sky)" />
          <stop offset="1" stopColor="var(--cv-haze)" />
        </linearGradient>
        <linearGradient id={id + "water"} x2="0" y2="1">
          <stop stopColor="var(--br-deep)" />
          <stop offset="1" stopColor="var(--cv-lake)" />
        </linearGradient>
        <linearGradient id={id + "rays"}>
          <stop stopColor="var(--cv-wind)" stopOpacity="0" />
          <stop offset=".25" stopColor="var(--cv-wind)" />
          <stop offset=".7" stopColor="var(--cv-wind)" />
          <stop offset="1" stopColor="var(--cv-wind)" stopOpacity="0" />
        </linearGradient>
        <clipPath id={id + "cut"}>
          <path d="M24 110C96 112 114 89 159 76Q215 67 242 54C298 27 344 -16 420 31C485 70 502 105 596 110Q527 177 308 183Q99 177 24 110Z" />
        </clipPath>
        <path id={id + "tree"} d="M0 0L-7 17H-4L-12 32H-7L-17 49H-3V58H3V49H16L7 32H11L4 17H7Z" />
        <path id={id + "star"} d="M0-8Q1-1 7 0Q1 1 0 8Q-1 1 -7 0Q-1-1 0-8Z" />
      </defs>
      <g stroke={fill("rays")} strokeWidth=".82" opacity=".66">
        {[0, 1, 2, 3, 4, 5, 6].map((i) => (
          <path
            key={i}
            d={
              "M5 " +
              (52 + 8 * i) +
              "C124 " +
              (128 + 7 * i) +
              " 138 " +
              (4 + 6 * i) +
              " 223 " +
              (41 + 7 * i) +
              "S380 " +
              (107 - 3 * i) +
              " 461 " +
              (69 + 4 * i) +
              "S559 " +
              (47 + 10 * i) +
              " 618 " +
              (17 + 10 * i)
            }
          />
        ))}
      </g>
      <g clipPath={"url(#" + id + "cut)"}>
        <path d="M0 0H620V189H0Z" fill={fill("sky")} />
        <g className="pr-bstars">
          {glints.map(([x, y, r]) => (
            <use
              key={x}
              href={"#" + id + "star"}
              transform={"translate(" + x + " " + y + ") scale(" + r / 6 + ")"}
              fill="var(--br-starlight)"
            />
          ))}
        </g>
        <circle cx="349" cy="64" r="44" fill="var(--cv-sun)" />
        <circle cx="364" cy="52" r="37" className="pr-bstars" fill="var(--br-moon)" />
        <path
          d="M248 61H314M274 69H298M369 50H435M387 57H452M126 77H177"
          stroke="var(--cv-ice)"
          strokeWidth="3.5"
          strokeLinecap="round"
        />
        <path
          d="M44 108L156 60L179 67L242 31L304 85L321 74L352 99L428 48L454 62L471 51L564 106V135H43Z"
          fill="var(--cv-far)"
        />
        <path
          d="M171 83L242 31L295 79L251 56L238 66L228 52L206 75L209 63ZM382 79L428 48L454 62L471 51L524 90L468 65L457 74L424 58L426 70L405 66Z"
          fill="var(--cv-ice)"
        />
        <path
          d="M48 115L148 71L171 98L246 72L288 110L336 81L357 92L405 69L477 98L532 82L597 120Z"
          fill="var(--cv-mid)"
        />
        <path
          d="M28 103L82 87L153 112L178 99L256 115L302 109L370 118L432 99L464 103L560 78L594 130H28Z"
          fill="var(--cv-trees)"
        />
        <path d="M0 116H615V190H0Z" fill={fill("water")} />
        <path
          d="M181 117L291 120L253 124L307 127L245 128L140 119M560 120L360 124L401 126L353 133L487 130"
          fill="var(--cv-fog)"
        />
        <path
          d="M315 116L389 116L347 121L370 124L319 126L353 130L332 133L362 135L320 139L337 142L303 145L347 147L325 151L337 154L276 160L320 153L291 148L312 144L298 139L329 135L307 131L339 124Z"
          fill="var(--br-light)"
          opacity=".7"
        />
        <path
          d="M233 132H260M263 137H284M226 152H251M275 160H295M309 168H349M364 152H381M373 145H405M350 133H382M294 127H317M197 125H238"
          stroke="var(--cv-ice)"
          strokeWidth="2"
          strokeLinecap="round"
          opacity=".82"
        />
        <path
          d="M0 98L76 95Q145 139 181 136L211 149L179 154L268 188H0ZM620 94Q532 98 476 135L458 133L401 158L438 157L355 185H620Z"
          fill="var(--cv-grass)"
        />
      </g>
      <g fill="var(--cv-trees)">
        {trees
          .slice(0, 7)
          .concat(trees.slice(12, 17))
          .map(([x, y, s]) => (
            <use
              key={x}
              href={"#" + id + "tree"}
              transform={"translate(" + x + " " + (y - 53 * s) + ") scale(" + s + ")"}
            />
          ))}
      </g>
      <g>
        <path d="M127 107H509V114H127Z" fill="var(--br-shadow)" />
        {[142, 182, 443, 480].map((x) => (
          <path key={x} fill="var(--br-shadow)" d={"M" + x + " 111h5v19h-5z"} />
        ))}
        {[214, 412].map((x) => (
          <g key={x} transform={"translate(" + x + " 0)"}>
            <path d="M-16 134L-14 124H12L18 134Z" fill="var(--br-shadow)" />
            <path d="M-16 133L-13 123H5L9 133Z" fill="var(--br-concrete)" />
            <path d="M-8 125L-5 38H6L10 125Z" fill="var(--br-shade)" />
            <path d="M-9 125L-6 38H2L4 125Z" fill="var(--br-fill)" />
            <path d="M-9 122L-6 38H-3L-6 122Z" fill="var(--br-rim)" />
            <path d="M-8 38V33H7V38M-10 46H9V50H-10Z" fill="var(--br-shadow)" />
            <path d="M-8 34H2V38H-8M-10 46H2V50H-10" fill="var(--br-gold)" />
            <path d="M-2 54V100" stroke="var(--br-shade)" strokeWidth="2.2" strokeDasharray="9 4" />
          </g>
        ))}
        <g stroke="var(--br-fill)" strokeWidth="1.5">
          {Array.from({ length: 36 }, (_, i) => 110 + i * 11.6).map((x) => (
            <path key={x} d={"M" + x + " " + cable(x) + "V104"} />
          ))}
          <path d="M94 92Q166 87 214 44Q313 116 412 44Q468 88 528 92" strokeWidth="3" />
        </g>
        <path d="M92 101H528V109H92Z" fill="var(--br-fill)" />
        <path d="M96 101H526" stroke="var(--br-deck)" strokeWidth="2" />
        <path d="M109 106H510" stroke="var(--br-shade)" strokeWidth="2.6" strokeDasharray="5 3" />
        <path
          d="M157 105H473"
          className="pr-br-glow"
          stroke="var(--br-lights)"
          strokeWidth="2.8"
          strokeDasharray="2 7"
        />
        <path d="M252 101L255 94H267L271 101Z" fill="var(--br-car)" />
        <path d="M252 98H272V101H252Z" fill="var(--br-window)" />
      </g>
      <path
        fill="var(--cv-pine)"
        d="M38 112L85 102L107 109L152 119L165 127L195 132L145 135L181 140L142 145L239 168Q127 161 38 112M584 115L547 104L524 110L489 112L477 127L444 137L485 139L428 156L394 170Q517 160 584 115"
      />
      <g fill="var(--cv-pine)">
        {trees
          .slice(7, 12)
          .concat(trees.slice(17))
          .map(([x, y, s]) => (
            <use
              key={x}
              href={"#" + id + "tree"}
              transform={"translate(" + x + " " + (y - 54 * s) + ") scale(" + s + ")"}
            />
          ))}
      </g>
      <g className="pr-sailing" style={{ transform: "translate(" + (226 + 161 * p) + "px,154px)" }}>
        <path d="M-40 5H14L-4 8Z" fill="var(--cv-ice)" opacity=".77" />
        <path d="M0-31V-2" stroke="var(--br-shadow)" strokeWidth="1.6" />
        <path d="M-2 -30Q-11-12 -22-4H-2Z" fill="var(--br-sail)" />
        <path d="M2-25L16-4H2Z" fill="var(--br-flag)" />
        <path d="M-20-2H21L12 4H-14Z" fill="var(--br-shadow)" />
      </g>
      <path
        d="M119 44q8-1 11 5q1-7 10-8M154 33q8-1 12 6q2-7 10-8M443 21q7 0 9 5q2-6 9-6"
        stroke="var(--cv-wing)"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      {merged &&
        [
          [176, 59],
          [441, 30],
          [429, 69],
          [371, 15],
        ].map(([x, y], i) => (
          <use
            className="pr-ribbon-spark"
            key={x}
            style={{ animationDelay: i * 60 + "ms" }}
            href={"#" + id + "star"}
            x={x}
            y={y}
            fill="var(--br-spark)"
          />
        ))}
    </svg>
  );
});
