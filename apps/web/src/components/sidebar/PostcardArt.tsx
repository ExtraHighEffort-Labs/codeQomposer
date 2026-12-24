import type { PostcardDrawing, ProjectArtwork } from "@t3tools/contracts";
import { postcardScene } from "./Postcard.logic";
import "./Postcard.css";

export function postcardBackground(artwork: ProjectArtwork | null | undefined, projectKey: string) {
  return artwork?.kind === "drawing"
    ? artwork.drawing.palette
    : (artwork?.scene ?? postcardScene(projectKey));
}

export function PostcardArt({ drawing }: { drawing: PostcardDrawing }) {
  return (
    <svg viewBox="0 0 160 84" aria-hidden="true" data-postcard-art="">
      <path fill="var(--art-sky)" d="M0 0H160V84H0Z" />
      <circle cx="125" cy="20" r="12" fill="var(--art-sun)" />
      <path
        data-art-night=""
        fill="var(--art-sky)"
        d="M121 8Q111 19 120 27Q128 34 136 24Q124 30 121 8Z"
      />
      <path
        data-art-night=""
        fill="var(--art-paper)"
        d="M75 8l1 3 3 1-3 1-1 3-1-3-3-1 3-1z M148 18l1 2 2 1-2 1-1 2-1-2-2-1 2-1z M49 22h2v2h-2z M100 6h2v2h-2z M135 34h2v2h-2z"
      />
      <path
        fill="var(--art-paper)"
        opacity=".6"
        d="M23 27Q26 24 34 24Q44 13 51 22Q60 19 65 25L79 27Z M126 30L134 28Q142 19 151 27L160 29V30Z"
      />
      <path fill="var(--art-mist)" d="M0 69Q38 48 57 53L89 32L108 47L139 35L161 46V84H0Z" />
      <path fill="var(--art-water)" opacity=".57" d="M4 71Q43 43 71 49T126 50L160 41V84H4Z" />
      <path fill="var(--art-leaf)" d="M7 69L36 63Q54 50 77 58T126 63Q150 55 160 54V84H7Z" />
      <path fill="var(--art-shade)" d="M37 72Q67 60 105 65L160 61V84H37Z" />
      <path fill="var(--art-paper)" opacity=".8" d="M37 69Q81 67 126 69L160 68V72Q89 70 37 73Z" />
      <path fill="var(--art-ink)" opacity=".6" d="M59 72Q92 67 150 71Q122 75 59 72Z" />
      {drawing.paths.map(({ ink, d }, i) => (
        // oxlint-disable-next-line react/no-array-index-key -- Paint order identifies a layer, including identical paths painted twice.
        <path key={i} fill={`var(--art-${ink})`} d={d} />
      ))}
      <path
        fill="var(--art-ink)"
        d="M17 84Q48 77 59 78L54 71L61 76L62 68L65 76L69 72L68 78L113 84Z M120 84L144 78L140 71L147 75L150 66L151 74L160 64V84Z"
      />
      <path
        fill="var(--art-sun)"
        d="M50 77l2-2 3 1-1 3-3 1Z M70 79l2-2 2 1-1 2Z M152 78l1-2 2 1-1 2Z"
      />
    </svg>
  );
}

export function PostcardPreview({
  artwork,
  projectKey,
  name,
}: {
  artwork: ProjectArtwork | null;
  projectKey: string;
  name: string;
}) {
  return (
    <div
      data-postcard={postcardBackground(artwork, projectKey)}
      data-art-preview=""
      aria-hidden="true"
    >
      {artwork?.kind === "drawing" && <PostcardArt drawing={artwork.drawing} />}
      <span data-postcard-line="name">
        <span className="truncate">{name}</span>
      </span>
    </div>
  );
}
