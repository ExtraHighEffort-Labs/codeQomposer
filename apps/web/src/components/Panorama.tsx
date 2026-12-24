import type { ProjectArtwork } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { PostcardArt, postcardBackground } from "./sidebar/PostcardArt";
import "./panorama.css";

interface PictureProps {
  projectKey: string;
  artwork?: ProjectArtwork | null | undefined;
}

export function ProjectPicture({ projectKey, artwork }: PictureProps) {
  return (
    <span
      data-panorama-picture=""
      data-postcard={postcardBackground(artwork, projectKey)}
      aria-hidden="true"
    >
      {artwork?.kind === "drawing" && <PostcardArt drawing={artwork.drawing} />}
    </span>
  );
}

export function Panorama({
  picture,
  children,
}: {
  picture?: PictureProps | undefined;
  children: ReactNode;
}) {
  return (
    <header data-panorama={picture ? "project" : "railway"}>
      {picture && <ProjectPicture {...picture} />}
      <div data-panorama-content="">{children}</div>
    </header>
  );
}
