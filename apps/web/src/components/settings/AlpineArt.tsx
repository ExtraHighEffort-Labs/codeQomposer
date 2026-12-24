import "./AlpineArt.css";

/** The light a scene is drawn in. */
export type AlpineScene = "morning" | "gold" | "dusk" | "night";

/**
 * Settings scenery: the page header's ridge, a theme choice's picture, or the fern at the foot of
 * the index. It fills its parent, which needs a definite size, and says nothing to assistive
 * technology. Without a scene it follows the app: morning, or night when dark. A gold header
 * also turns to night when dark.
 */
export function AlpineArt({
  kind,
  scene,
}: {
  kind: "header" | "theme" | "fern";
  scene?: AlpineScene | undefined;
}) {
  return <span data-alpine-art={kind} data-alpine-scene={scene} aria-hidden="true" />;
}
