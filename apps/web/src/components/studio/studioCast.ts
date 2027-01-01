import type { RoleAvatarId } from "@t3tools/client-runtime/state/role-cards";

export type StudioBody = {
  readonly sweater: string;
  readonly paw: string;
  /** The picture already shows the whole animal, so it sits at the desk without a sweater. */
  readonly whole?: true;
};

/** What each role picture wears below the head. Sweaters repeat the color of the picture's tile. */
export const STUDIO_CAST: Record<RoleAvatarId, StudioBody> = {
  fox: { sweater: "#2f5a5c", paw: "#7c3a22" },
  rabbit: { sweater: "#c98a7a", paw: "#fbf0dd" },
  parrot: { sweater: "#edd3ae", paw: "#2f7d74" },
  owl: { sweater: "#574766", paw: "#a9764f" },
  bear: { sweater: "#d9b98c", paw: "#7a4e34" },
  cat: { sweater: "#a9524a", paw: "#4a4450" },
  frog: { sweater: "#e6c7b4", paw: "#6d8f4e" },
  whale: { sweater: "#ecd9ba", paw: "#3f6480", whole: true },
  penguin: { sweater: "#7fa3a0", paw: "#2e3444" },
  hedgehog: { sweater: "#8f9f70", paw: "#edd3ae" },
  octopus: { sweater: "#3a4a66", paw: "#cf7f72", whole: true },
  turtle: { sweater: "#c9a15c", paw: "#8fa866", whole: true },
};

export const INITIALS_BODY: StudioBody = { sweater: "#e0a94f", paw: "#f3dcc0" };
