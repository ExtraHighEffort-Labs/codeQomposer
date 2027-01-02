/** The narrowest Team chat and side panel that stand beside each other. StudioPanel.css has both. */
const BESIDE_REM = 22 + 24;
/** A narrow Room lower than this, as above a phone's keyboard, has no height to give a picture. */
const PICTURE_REM = 26;

export type StudioFit = "wide" | "narrow" | "low";

/** What the Room's pane has space for. Goes by the pane, since a sidebar can narrow a wide window. */
export function studioFit({
  width,
  height,
  rem,
}: {
  readonly width: number;
  readonly height: number;
  readonly rem: number;
}): StudioFit {
  if (width >= BESIDE_REM * rem) return "wide";
  return height >= PICTURE_REM * rem ? "narrow" : "low";
}

export interface StudioLayout {
  /** The desks as a picture of the room. */
  readonly picture: boolean;
  /** The desks as one line. A narrow Room keeps it above the picture, so its button stays put. */
  readonly strip: boolean;
  /** Whether choosing the other look would change anything. */
  readonly canToggle: boolean;
  /** A design, page or pull request takes the whole Room instead of standing beside the chat. */
  readonly covers: boolean;
}

export function studioLayout({
  fit,
  keyboardOpen,
  compact,
  expanded,
  beside,
}: {
  readonly fit: StudioFit;
  /** Some phones lay their keyboard over the page, which then measures as tall as before. */
  readonly keyboardOpen: boolean;
  /** The lasting choice for a wide Room, which shows the picture until someone compacts it. */
  readonly compact: boolean;
  /** The passing choice for a narrow Room, which shows the strip until someone expands it. */
  readonly expanded: boolean;
  /** A design, page or pull request is open. */
  readonly beside: boolean;
}): StudioLayout {
  if (fit === "wide") {
    const picture = !compact && !beside;
    return { picture, strip: !picture, canToggle: true, covers: false };
  }
  const canToggle = fit === "narrow" && !keyboardOpen;
  return { picture: canToggle && expanded, strip: true, canToggle, covers: beside };
}
