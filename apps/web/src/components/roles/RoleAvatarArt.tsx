import type { RoleAvatarId } from "@t3tools/client-runtime/state/role-cards";
import type { ReactNode } from "react";

/** The pictures' own paint. It stays the same in every theme, as a photo would. */
const PAINT = {
  ink: "#2b211d",
  cream: "#fbf0dd",
  rust: "#d8703c",
  umber: "#7c3a22",
  blush: "#dd9c8c",
  teal: "#2f7d74",
  brick: "#b8483a",
  amber: "#d9953a",
  tan: "#a9764f",
  wheat: "#e7c9a0",
  walnut: "#7a4e34",
  sand: "#edd3ae",
  slate: "#4a4450",
  rose: "#c98a7a",
  honey: "#e9bf62",
  leaf: "#6d8f4e",
  forest: "#34492a",
  sea: "#3f6480",
  night: "#2e3444",
  bark: "#5e4031",
  coral: "#cf7f72",
  wine: "#7a3b38",
  moss: "#8fa866",
  fern: "#4c5f3c",
  lime: "#b9c98a",
  pine: "#2f5a5c",
  plum: "#574766",
  oat: "#d9b98c",
  clay: "#a9524a",
  shell: "#e6c7b4",
  linen: "#ecd9ba",
  mist: "#7fa3a0",
  sage: "#8f9f70",
  dusk: "#3a4a66",
  straw: "#c9a15c",
} as const;

/** Drawn on a 24-unit tile to read at 20px: one silhouette, two or three flat shapes, no outlines. */
const ART: Record<RoleAvatarId, { readonly tile: string; readonly drawing: ReactNode }> = {
  fox: {
    tile: PAINT.pine,
    drawing: (
      <>
        <path
          fill={PAINT.rust}
          d="M3.6 3.2 9.2 7h5.6l5.6-3.8.4 9.2c-1.2 4.2-4.6 7-8.8 9.4-4.2-2.4-7.6-5.2-8.8-9.4z"
        />
        <path fill={PAINT.umber} d="M5 5.6 7.9 7.7 5.3 10zM19 5.6l-2.9 2.1L18.7 10z" />
        <path
          fill={PAINT.cream}
          d="M3.2 12.6c4-.6 7 1.4 8.8 5.2 1.8-3.8 4.8-5.8 8.8-5.2-1.2 4.1-4.6 6.8-8.8 9.2-4.2-2.4-7.6-5.1-8.8-9.2z"
        />
        <g fill={PAINT.ink}>
          <circle cx="8.3" cy="12" r="1.2" />
          <circle cx="15.7" cy="12" r="1.2" />
          <ellipse cx="12" cy="20.2" rx="1.7" ry="1.3" />
        </g>
      </>
    ),
  },
  rabbit: {
    tile: PAINT.rose,
    drawing: (
      <>
        <g fill={PAINT.cream}>
          <ellipse cx="8.3" cy="6.6" rx="2.5" ry="5.6" transform="rotate(-8 8.3 6.6)" />
          <ellipse cx="15.7" cy="6.6" rx="2.5" ry="5.6" transform="rotate(8 15.7 6.6)" />
          <ellipse cx="12" cy="16.4" rx="7.4" ry="6.4" />
        </g>
        <g fill={PAINT.blush}>
          <ellipse cx="8.4" cy="6.8" rx="1" ry="3.6" transform="rotate(-8 8.4 6.8)" />
          <ellipse cx="15.6" cy="6.8" rx="1" ry="3.6" transform="rotate(8 15.6 6.8)" />
          <circle cx="6.8" cy="18" r="1.4" />
          <circle cx="17.2" cy="18" r="1.4" />
        </g>
        <g fill={PAINT.ink}>
          <circle cx="9" cy="15.2" r="1.2" />
          <circle cx="15" cy="15.2" r="1.2" />
          <path d="M10.6 17.6h2.8L12 19.2z" />
        </g>
      </>
    ),
  },
  parrot: {
    tile: PAINT.sand,
    drawing: (
      <>
        <path fill={PAINT.teal} d="M4 24V12.4C4 7 7.2 3.4 12 3.4S20 7 20 12.4V24z" />
        <path
          fill={PAINT.brick}
          d="M12 3.6c-.6-1.6.2-2.8 2.4-3-.4 1-.2 1.6.4 2.2 1-.6 2-.6 3 .2-1.8.2-2.8 1-3.4 2z"
        />
        <g fill={PAINT.cream}>
          <circle cx="7.9" cy="11.2" r="3" />
          <circle cx="16.1" cy="11.2" r="3" />
        </g>
        <g fill={PAINT.ink}>
          <circle cx="8.3" cy="11.2" r="1.3" />
          <circle cx="15.7" cy="11.2" r="1.3" />
        </g>
        <path
          fill={PAINT.amber}
          d="M9.2 13.2c0-1.8 1.2-2.8 2.8-2.8s2.8 1 2.8 2.8c0 2.6-1.2 4.4-2.8 5.8-1.6-1.4-2.8-3.2-2.8-5.8z"
        />
        <path
          fill={PAINT.brick}
          d="M4 24v-6.4c2.6.6 4.2 3 4.4 6.4zM20 24v-6.4c-2.6.6-4.2 3-4.4 6.4z"
        />
      </>
    ),
  },
  owl: {
    tile: PAINT.plum,
    drawing: (
      <>
        <path
          fill={PAINT.tan}
          d="M4.2 3.4c2 .2 3.6.9 4.8 2h6c1.2-1.1 2.8-1.8 4.8-2-.2 1.6-.2 3 .2 4.6V24H4V8c.4-1.6.4-3 .2-4.6z"
        />
        <path fill={PAINT.wheat} d="M7 24c0-4.4 2-7 5-7s5 2.6 5 7z" />
        <g fill={PAINT.cream}>
          <circle cx="8.2" cy="11.4" r="3.9" />
          <circle cx="15.8" cy="11.4" r="3.9" />
        </g>
        <g fill={PAINT.ink}>
          <circle cx="8.7" cy="11.4" r="1.9" />
          <circle cx="15.3" cy="11.4" r="1.9" />
        </g>
        <path fill={PAINT.amber} d="M10.5 13.2h3L12 16.6z" />
      </>
    ),
  },
  bear: {
    tile: PAINT.oat,
    drawing: (
      <>
        <g fill={PAINT.walnut}>
          <circle cx="5.8" cy="6.8" r="3.2" />
          <circle cx="18.2" cy="6.8" r="3.2" />
          <ellipse cx="12" cy="13.8" rx="8.6" ry="8" />
        </g>
        <g fill={PAINT.tan}>
          <circle cx="5.8" cy="6.8" r="1.4" />
          <circle cx="18.2" cy="6.8" r="1.4" />
        </g>
        <ellipse cx="12" cy="17" rx="4.4" ry="3.5" fill={PAINT.sand} />
        <g fill={PAINT.ink}>
          <circle cx="8" cy="12.2" r="1.2" />
          <circle cx="16" cy="12.2" r="1.2" />
          <ellipse cx="12" cy="15.8" rx="1.8" ry="1.3" />
        </g>
      </>
    ),
  },
  cat: {
    tile: PAINT.clay,
    drawing: (
      <>
        <path
          fill={PAINT.slate}
          d="M4 3.2 9 6.6h6l5-3.4.4 10.2c0 4.8-3.6 8-8.4 8s-8.4-3.2-8.4-8z"
        />
        <path fill={PAINT.rose} d="M5.4 5.6 7.9 7.4 5.5 9.4zM18.6 5.6l-2.5 1.8 2.4 2z" />
        <g fill={PAINT.honey}>
          <ellipse cx="8.2" cy="12.8" rx="2.1" ry="1.9" />
          <ellipse cx="15.8" cy="12.8" rx="2.1" ry="1.9" />
        </g>
        <g fill={PAINT.ink}>
          <ellipse cx="8.2" cy="12.8" rx=".7" ry="1.7" />
          <ellipse cx="15.8" cy="12.8" rx=".7" ry="1.7" />
        </g>
        <path fill={PAINT.blush} d="M10.5 16h3L12 17.7z" />
      </>
    ),
  },
  frog: {
    tile: PAINT.shell,
    drawing: (
      <>
        <g fill={PAINT.leaf}>
          <circle cx="6.8" cy="7.6" r="3.9" />
          <circle cx="17.2" cy="7.6" r="3.9" />
          <ellipse cx="12" cy="15" rx="9.4" ry="7" />
        </g>
        <g fill={PAINT.cream}>
          <circle cx="6.8" cy="7.4" r="2.5" />
          <circle cx="17.2" cy="7.4" r="2.5" />
        </g>
        <g fill={PAINT.ink}>
          <circle cx="7.2" cy="7.6" r="1.3" />
          <circle cx="16.8" cy="7.6" r="1.3" />
        </g>
        <path
          fill="none"
          stroke={PAINT.forest}
          strokeWidth="1.4"
          strokeLinecap="round"
          d="M6.6 15.4c3 2.8 7.8 2.8 10.8 0"
        />
      </>
    ),
  },
  whale: {
    tile: PAINT.linen,
    drawing: (
      <>
        <path
          fill={PAINT.sea}
          d="M2 14.6C2 10.4 5.6 8 10 8c4 0 6.6 2 7.6 4.6.8-1 1.2-2.2 1.2-3.6-1.6-.2-2.8-1.2-3.2-3 1.8-.2 3.2.2 4.2 1.2.8-1.2 2-1.8 3.6-1.8 0 2-1 3.4-2.6 4 .4 6-3.2 10.2-9.6 10.2C5.6 19.6 2 18 2 14.6z"
        />
        <path
          fill={PAINT.cream}
          d="M2.2 15.8c3.4 1.4 7.6 1.2 11.2-.6-.6 2.8-1.8 4-3.8 4.4C5.4 19.4 2.6 18.2 2.2 15.8z"
        />
        <circle cx="6.2" cy="12.6" r="1.9" fill={PAINT.cream} />
        <circle cx="6" cy="12.7" r="1.1" fill={PAINT.ink} />
        <path
          fill="none"
          stroke={PAINT.rust}
          strokeWidth="1.4"
          strokeLinecap="round"
          d="M9.4 6V4.2M9.4 4.2C9 2.8 7.8 2.4 6.6 3M9.4 4.2c.4-1.4 1.6-1.8 2.8-1.2"
        />
      </>
    ),
  },
  penguin: {
    tile: PAINT.mist,
    drawing: (
      <>
        <path fill={PAINT.night} d="M3.6 24V12.2C3.6 6.8 7 3 12 3s8.4 3.8 8.4 9.2V24z" />
        <path
          fill={PAINT.cream}
          d="M12 9.2c1-1.6 2.4-2.2 3.8-1.8 1.8.4 2.6 2 2.4 4.2-.2 1.8-.8 3-.8 5V24H6.6v-7.4c0-2-.6-3.2-.8-5-.2-2.2.6-3.8 2.4-4.2 1.4-.4 2.8.2 3.8 1.8z"
        />
        <g fill={PAINT.ink}>
          <circle cx="8.7" cy="11.6" r="1.2" />
          <circle cx="15.3" cy="11.6" r="1.2" />
        </g>
        <path fill={PAINT.amber} d="M9.6 13.6h4.8L12 16.8z" />
      </>
    ),
  },
  hedgehog: {
    tile: PAINT.sage,
    drawing: (
      <>
        <path
          fill={PAINT.bark}
          d="m12 1.8 2 2.4 2.8-1.4.8 3 3.2-.2-.6 3.2 2.8 1.4-1.8 2.6 1.8 2.6-2.8 1.4.6 3.2H3.2l.6-3.2L1 15.4l1.8-2.6L1 10.2l2.8-1.4-.6-3.2 3.2.2.8-3L10 4.2z"
        />
        <path
          fill={PAINT.sand}
          d="M12 10.2c1.2-1.8 3-2.2 4.4-1.4 1.8 1 2.4 3 2.2 5.2-.4 4.4-3 7.6-6.6 7.6s-6.2-3.2-6.6-7.6c-.2-2.2.4-4.2 2.2-5.2 1.4-.8 3.2-.4 4.4 1.4z"
        />
        <g fill={PAINT.ink}>
          <circle cx="8.7" cy="13.8" r="1.2" />
          <circle cx="15.3" cy="13.8" r="1.2" />
          <ellipse cx="12" cy="17.4" rx="1.8" ry="1.4" />
        </g>
      </>
    ),
  },
  octopus: {
    tile: PAINT.dusk,
    drawing: (
      <>
        <path
          fill={PAINT.coral}
          d="M12 3c-4.6 0-7.6 3.2-7.6 7.4 0 2.2.6 3.6.6 5.2 0 1.4-.8 2-2.4 2 .2 2 1.4 3 3 3 1 0 1.8-.4 2.4-1 .4 1.4 1.2 2.2 2.2 2.2.8 0 1.4-.4 1.8-1.2.4.8 1 1.2 1.8 1.2 1 0 1.8-.8 2.2-2.2.6.6 1.4 1 2.4 1 1.6 0 2.8-1 3-3-1.6 0-2.4-.6-2.4-2 0-1.6.6-3 .6-5.2C19.6 6.2 16.6 3 12 3z"
        />
        <g fill={PAINT.cream}>
          <circle cx="8.9" cy="11.4" r="2.3" />
          <circle cx="15.1" cy="11.4" r="2.3" />
        </g>
        <g fill={PAINT.ink}>
          <circle cx="9.3" cy="11.6" r="1.2" />
          <circle cx="14.7" cy="11.6" r="1.2" />
        </g>
        <path
          fill="none"
          stroke={PAINT.wine}
          strokeWidth="1.2"
          strokeLinecap="round"
          d="M10.6 15.2c.9.7 1.9.7 2.8 0"
        />
      </>
    ),
  },
  turtle: {
    tile: PAINT.straw,
    drawing: (
      <>
        <g fill={PAINT.moss}>
          <path d="M14.8 14.8c1-3.8 2.4-5.6 4.8-5.6 2 0 3.2 1.4 3.2 3.2 0 2.4-2 3.4-4 3.8z" />
          <path d="M3.8 16.6h4.6v2.6c0 1-.8 1.8-2.3 1.8s-2.3-.8-2.3-1.8zM12 16.6h4.6v2.6c0 1-.8 1.8-2.3 1.8s-2.3-.8-2.3-1.8z" />
        </g>
        <path
          fill={PAINT.fern}
          d="M1.6 17.2C1.6 10.8 5 6.6 9.8 6.6s8.2 4.2 8.2 10.6c0 .6-.4 1-1 1H2.6c-.6 0-1-.4-1-1z"
        />
        <path fill={PAINT.lime} d="m9.8 9 3 2.2-1.2 3.6H8L6.8 11.2z" />
        <circle cx="19.9" cy="11.8" r="1.1" fill={PAINT.ink} />
      </>
    ),
  },
};

export function RoleAvatarArt({
  id,
  bare = false,
}: {
  readonly id: RoleAvatarId;
  /** Leaves out the tile, for an animal that stands in a scene. */
  readonly bare?: boolean;
}) {
  const { tile, drawing } = ART[id];
  return (
    // A button or toggle around it sizes and pulls in its icons, which would crop the drawing.
    <svg viewBox="0 0 24 24" focusable="false" className="mx-0! size-full opacity-100">
      {bare ? null : <path fill={tile} d="M0 0h24v24H0z" />}
      {drawing}
    </svg>
  );
}
