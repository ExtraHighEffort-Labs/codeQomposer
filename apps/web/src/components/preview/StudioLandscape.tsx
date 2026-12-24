import { useId } from "react";

export function StudioLandscape() {
  const sky = useId();
  const hatch = useId();
  return (
    <svg className="cq-studio-art" viewBox="0 0 232 88" fill="none" aria-hidden="true">
      <defs>
        <pattern
          id={hatch}
          width="3.5"
          height="4"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(34)"
        >
          <path d="M1 0v4" stroke="currentColor" strokeWidth=".75" />
        </pattern>
        <linearGradient id={sky} x2="0" y2="1">
          <stop stopColor="var(--you-line)" />
          <stop offset="1" stopColor="var(--you)" />
        </linearGradient>
      </defs>
      <circle cx="68" cy="51" r="25" fill={`url(#${sky})`} />
      <g stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
        <path
          d="M23 38h29m-23-4h6c1-5 5-5 8-3 4-10 14-9 17-1 5-1 8 1 9 4h10M54 38h9m16-4h9m99 11h16m-5-4h11c3-5 6-4 9-2l4 2h7"
          strokeWidth=".85"
          opacity=".65"
        />
        <path
          d="M97 17q5-1 8 4 3-6 9-7m-35 5q4 0 6 3 2-4 6-4m27 10q3 0 5 3 2-4 6-4"
          strokeWidth="1.45"
        />
        <path
          d="M1 79 19 72 28 71 43 58 51 60 70 48 77 56 81 55 97 67 126 76 146 73 167 63 179 66 194 61 211 71 229 77V88H1"
          fill="var(--studio-sky)"
          strokeWidth="1.2"
        />
        <path
          d="m28 71 15-13-6 11-6 1m19-10 20-12-8 13-13 8 5-10m14-2 6 4 3-5 5 5 3-2 9 7m-49-3-4 5m15-3 6-7m5-3-2 4m105 6 8 7 18-9 7 7"
          strokeWidth=".9"
        />
        <path
          d="M4 85 39 70 49 72 70 48 64 64 53 72 99 64 127 76 138 81 185 66 203 73 224 85"
          stroke="none"
          fill={`url(#${hatch})`}
          opacity=".5"
        />
        <path
          d="M7 87Q33 70 69 74L84 79Q108 66 136 65L157 70 181 76 217 87"
          fill="var(--studio-sky)"
          strokeWidth="1.25"
        />
        <path
          d="M78 85q11-11 39-15l-8 5 23-9q23 3 41 10l21 11Z"
          stroke="none"
          fill={`url(#${hatch})`}
        />
        <path
          d="M39 81 50 80m-19 4 23-1m2-3h6m-5 5h9M6 77l-2 10m11-14-1 13m6-10-1 8m188-14 2 16m4-10 2 9m-105-8 10-3m34 0 10 2"
          strokeWidth="1.4"
        />
        <g strokeWidth="1.8">
          <path d="m135 75 15-40 16 40m-16-40-1 42m-7-22 16 2" />
          <g transform="rotate(19 150 30)" fill="var(--studio-paper)">
            <path d="M121 19h6v22h-6zm6 1 40 5v10l-40 5zm40 7h13v6h-13zm13-2h4v10h-4z" />
            <path d="m132 22 1 14 23-3-23-1m-6 5 37-4m-10-9v11m5-10v10m12-7v5" strokeWidth="1.2" />
            <path d="M121 20h6v20h-6zm34 5h4v10h-4z" fill="currentColor" />
          </g>
          <circle cx="150" cy="36" r="4" fill="var(--studio-paper)" />
        </g>
        <path
          d="m126 81 4-2 4 2 1 6m31-4 4-5 10 6m-90 1 7-5 9 3 5-3 5 3"
          fill="var(--studio-sky)"
        />
      </g>
    </svg>
  );
}
