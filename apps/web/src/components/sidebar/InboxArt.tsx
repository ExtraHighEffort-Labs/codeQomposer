import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";

import { useClientSettings } from "../../hooks/useSettings";
import { buildSidebarProjectSnapshots } from "../../sidebarProjectGrouping";
import { useProjects } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { mooredBoats, SHORE } from "./InboxArt.logic";
import { groupPostcard } from "./Postcard.logic";
import { PostcardArt, postcardBackground } from "./PostcardArt";
import "./InboxArt.css";

const PINE =
  "M0-50L4-36 2-37 8-26 5-27 11-16 7-17 14-5 2-7 2 0H-2V-7L-14-4-7-17-11-15-5-27-8-25-2-37-4-36Z";

/** A boat waits in the harbor for each request, up to four. */
export function InboxHarbor({ count }: { count: number }) {
  return (
    <div data-fi-harbor="" aria-hidden="true">
      <svg viewBox="0 0 1234 476" fill="none" strokeLinecap="round">
        {mooredBoats(count).map(({ x, y, size }) => (
          <g key={x} transform={`translate(${x} ${y}) scale(${size})`}>
            <path stroke="var(--harbor-wake)" strokeWidth="1.6" d="M-5 9h22M-2 13.5h15" />
            <path fill="var(--harbor-hull)" d="M-19-5H21L14 3H-12Z" />
            <path stroke="var(--harbor-hull)" strokeWidth="1.7" d="M2-5V-41" />
            <path fill="var(--harbor-sail)" d="M0-39V-8H-15Q-5-21 0-39Z" />
            <path fill="var(--harbor-jib)" d="M4-34Q14-21 17-8H4Z" />
            <g data-art-night="">
              <path stroke="var(--harbor-hull)" strokeWidth="1.5" d="M-16-5V-12" />
              <circle cx="-16" cy="-14.5" r="7.5" fill="var(--harbor-glow)" opacity=".22" />
              <circle cx="-16" cy="-14.5" r="3" fill="var(--harbor-lamp)" />
              <path
                stroke="var(--harbor-glow)"
                strokeWidth="1.8"
                opacity=".85"
                d="M-20 9h8M-18.5 13.5h5M-17.5 18h3"
              />
            </g>
          </g>
        ))}
        <path fill="var(--fi-paper)" d={SHORE} />
        <g data-fi-copse="" fill="var(--fi-paper)">
          <path transform="translate(8 456) scale(1.24)" d={PINE} />
          <path transform="translate(27 453.7) scale(.88)" d={PINE} />
          <path transform="translate(45 451.5) scale(.58)" d={PINE} />
        </g>
      </svg>
    </div>
  );
}

/** Grouped from projects alone, so activity in other conversations does not redraw every picture. */
function useProjectArtwork(projectKey: string) {
  const group = buildSidebarProjectSnapshots({
    projects: useProjects(),
    groupScratchProjects: true,
    settings: useClientSettings(selectProjectGroupingSettings),
    primaryEnvironmentId: usePrimaryEnvironmentId(),
    resolveEnvironmentLabel: () => null,
  }).find((candidate) => candidate.projectKey === projectKey);
  return group ? groupPostcard(group) : null;
}

/** The project's own postcard, as a page's banner or as the picture on a card. */
export function InboxScene({ projectKey, kind }: { projectKey: string; kind: "banner" | "tile" }) {
  const artwork = useProjectArtwork(projectKey);
  return (
    <span
      data-fi-scene={kind}
      data-postcard={postcardBackground(artwork, projectKey)}
      aria-hidden="true"
    >
      {artwork?.kind === "drawing" && <PostcardArt drawing={artwork.drawing} />}
    </span>
  );
}
