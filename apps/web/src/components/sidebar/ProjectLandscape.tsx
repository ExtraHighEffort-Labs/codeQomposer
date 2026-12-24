import { memo, useId } from "react";
import { landscapeGeometry } from "./landscapeGeometry";

function landscape(key: string) {
  const { hue, sun, next, ridge } = landscapeGeometry(key);
  const peak = () => 75 + Math.round(next() * 50);
  const far = ridge([111, 119, peak(), 132, 113, peak(), 118, 97, 114, peak(), 102], 1.6);
  const hills = ridge([118, peak() + 25, 124, 147, 152, 131, 122, 108], 1);
  const left = ridge([115, 137, 147, 168, 174, 182, 196, 208], 0.8, 7);
  const right = ridge([360, 328, 299, 263, 230, 196, 171, 140], 0.75, 9);
  const island = ridge([197, 205, 224, 248, 268, 288, 310, 323], 0.8, 11);
  const shine = Array.from({ length: 78 }, () => {
    const y = 177 + Math.floor(next() * 110);
    const x = Math.round(sun + (next() - 0.5) * (y - 145) * 1.9);
    return "M" + x + " " + y + "h" + Math.round(2 + next() * 18);
  }).join("");
  const foreground = ridge([315, 308, 288, 281, 271, 252, 238, 217, 199], 0.7, 16);
  return { hue, sun, far, hills, left, right, island, shine, foreground };
}

export const ProjectLandscape = memo(function ProjectLandscape({
  project,
  panorama = false,
}: {
  project: string;
  panorama?: boolean;
}) {
  const id = useId();
  const { hue, sun, far, hills, left, right, island, shine, foreground } = landscape(project);
  const width = panorama ? 600 : 300;
  const scale = panorama ? "scale(2 1)" : undefined;
  const ink = (lightness: number) =>
    `color-mix(in oklab, hsl(${hue} 27% ${lightness}%) var(--landscape-ink), var(--index-shadow))`;
  return (
    <svg
      viewBox={panorama ? "0 0 600 248" : "0 0 300 300"}
      preserveAspectRatio={panorama ? "xMaxYMax slice" : "xMidYMid slice"}
      className={panorama ? undefined : "cq-landscape"}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        {panorama && (
          <linearGradient id={id + "beam"}>
            <stop stopColor="var(--index-sun)" stopOpacity="0" />
            <stop offset="1" stopColor="var(--index-sun)" stopOpacity=".33" />
          </linearGradient>
        )}
        <linearGradient id={id + "sky"} x2="0" y2="1">
          <stop stopColor="var(--index-paper)" />
          <stop offset=".42" stopColor="var(--index-horizon)" />
          <stop offset="1" stopColor={ink(54)} />
        </linearGradient>
        <linearGradient id={id + "lake"} x2=".3" y2="1">
          <stop stopColor="var(--index-horizon)" />
          <stop offset="1" stopColor={ink(59)} />
        </linearGradient>
        <path
          id={id + "fir"}
          d="M0 0L-3 12-1 11-6 21-3 20-9 32-4 30-12 43-6 41-15 55-9 52-17 68-8 65-19 81-3 77-2 95H2L3 77 19 81 8 65 17 68 9 52 15 55 6 41 12 43 4 30 9 32 3 20 6 21 1 11 3 12Z"
        />
      </defs>
      <rect width={width} height="300" fill={`url(#${id}sky)`} />
      <path
        transform={scale}
        className="cq-stars"
        stroke="var(--index-sun)"
        strokeWidth="1.7"
        strokeLinecap="round"
        d="M19 48h.1M41 93h.1M52 35h.1M139 68h.1M216 27h.1M228 95h.1M247 57h.1M263 38h.1M281 74h.1M122 28h.1M167 35h.1M132 38h.1"
      />
      <circle
        cx={panorama ? 268 + sun * 0.68 : sun}
        cy="80"
        r={panorama ? 34 : 27}
        fill="var(--index-sun)"
      />
      <path
        transform={scale}
        d="M0 68Q25 61 42 70L98 73H0ZM128 97L178 94Q198 87 211 93L271 97Z"
        fill="var(--index-cloud)"
        opacity=".75"
      />
      <g
        transform={panorama ? "translate(158 -6) scale(1.15)" : undefined}
        fill="none"
        stroke="var(--foreground)"
        strokeWidth="1.25"
        strokeLinecap="round"
        opacity=".75"
      >
        <path d="M72 52q5 0 8 4 3-6 10-7M98 42q4 0 6 3 3-4 7-5M91 62q3 0 5 2 2-3 5-4" />
      </g>
      <g transform={scale}>
        <path fill={ink(68)} d={far} opacity=".6" />
        <path fill={ink(57)} d={hills} opacity=".8" />
        <path fill={ink(40)} d={left} />
        <rect y="178" width="300" height="122" fill={`url(#${id}lake)`} />
        <path stroke="var(--index-glint)" strokeWidth="1.3" d={shine} opacity=".8" />
        <path fill={ink(30)} d={right} />
        <path fill={ink(22)} d={island} />
      </g>
      <g
        transform={panorama ? "translate(332 210) scale(1.34)" : "translate(150 210)"}
        fill={ink(17)}
      >
        <path d="M-9 0h18l-4 3h-9zM0-21v22" stroke={ink(17)} strokeWidth=".8" />
        <path d="M-1-19v17h-8zM1-13l6 11H1Z" fill="var(--index-glint)" />
      </g>
      <path
        transform={panorama ? "translate(182 0)" : undefined}
        d="M144 216h12m-15 3h13m-8 4h11m-9 5h4"
        stroke={ink(36)}
        opacity=".65"
      />
      <path transform={scale} fill={ink(15)} d={foreground} />
      <g transform={panorama ? "translate(300 0)" : undefined} fill={ink(15)}>
        {[
          [290, 123, 1.32],
          [253, 177, 0.79],
          [228, 209, 0.58],
          [275, 160, 0.87],
          [304, 141, 1.25],
          [202, 230, 0.46],
        ].map(([x, y, s]) => (
          <use key={x} href={`#${id}fir`} transform={`translate(${x} ${y}) scale(${s})`} />
        ))}
      </g>
      {panorama && (
        <g transform="translate(491 87)">
          <path className="cq-stars" d="M0 13L-171 -26V18H0Z" fill={`url(#${id}beam)`} />
          <path fill={ink(23)} d="M-45 114L-30 94-14 85 5 90 28 82 49 97 69 93 88 107V145H-83Z" />
          <path fill="var(--index-glint)" d="M-7 22H7L13 91H-13Z" />
          <path fill="var(--lighthouse-stripe)" d="M-9 41H9L10.5 59H-10.5Z" />
          <path fill={ink(29)} opacity=".38" d="M1 22H7L13 91H3Z" />
          <path
            fill={ink(14)}
            d="M-10 9L0 2 10 9H7V19H11V22H-11V19H-7V9ZM-2 29H1V35H-2ZM-2 66H1V72H-2ZM-3 91V80H3V91Z"
          />
          <path d="M0 -3V4M-11 19V15H11V19" stroke={ink(14)} fill="none" strokeWidth="1.2" />
          <path fill="var(--index-sun)" d="M-5 10H5V17H-5Z" />
          <use href={`#${id}fir`} fill={ink(16)} transform="translate(29 38) scale(.77)" />
          <use href={`#${id}fir`} fill={ink(16)} transform="translate(-25 73) scale(.4)" />
        </g>
      )}
      <g transform={scale} fill={ink(20)}>
        <path d="M0 179Q23 193 56 200L4 206H0Z" />
        <use href={`#${id}fir`} transform="translate(5 138) scale(.68)" />
        <use href={`#${id}fir`} transform="translate(21 166) scale(.4)" />
      </g>
    </svg>
  );
});
