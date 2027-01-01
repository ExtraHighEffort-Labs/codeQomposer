/** The side panel tabs the Room shows beside its chat. Any other opens in the role's own chat. */
const BESIDE = ["design", "preview", "snapshot", "pull-request"] as const;
export type BesideKind = (typeof BESIDE)[number];

export const isBeside = (kind: string | undefined): kind is BesideKind =>
  BESIDE.some((beside) => beside === kind);
