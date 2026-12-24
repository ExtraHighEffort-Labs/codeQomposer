/* oxlint-disable shadcn/no-unknown-classes -- Scoped styling lives in MachineArt.css. */
import type { MachineArtKind } from "./types";
import desktopArt from "./art/desktop.svg";
import desktopInviteArt from "./art/desktop-invite.svg";
import ipadArt from "./art/ipad.svg";
import laptopArt from "./art/laptop.svg";
import serverArt from "./art/server.svg";
import studioArt from "./art/studio.svg";
import ticketArt from "./art/ticket.svg";
import wslArt from "./art/wsl.svg";
import "./MachineArt.css";

export type MachineArtTone = "active" | "invite" | "offline" | "ssh";

export interface MachineArtProps {
  readonly kind: MachineArtKind;
  readonly tone?: MachineArtTone;
  readonly className?: string;
}

interface MachineArtEntry {
  readonly src: string;
  readonly inviteSrc?: string;
  readonly viewBox: string;
  readonly rimPath: string | null;
}

const MACHINE_ART: Record<MachineArtKind, MachineArtEntry> = {
  laptop: {
    src: laptopArt,
    viewBox: "0 0 219.6 216.2",
    rimPath: "M1.6 135.5 L126.5 207.6 L218 154.7",
  },
  desktop: {
    src: desktopArt,
    inviteSrc: desktopInviteArt,
    viewBox: "0 0 297.8 272",
    rimPath: "M1.6 150.1 L199.6 264.4 L296.2 208.6",
  },
  server: {
    src: serverArt,
    viewBox: "0 0 205.1 181.5",
    rimPath: "M1.6 108.6 L115.1 174.1 L203.5 123.1",
  },
  studio: {
    src: studioArt,
    viewBox: "0 0 211.3 192.6",
    rimPath: "M1.6 103.7 L143.9 185.8 L209.7 147.9",
  },
  ipad: {
    src: ipadArt,
    viewBox: "0 0 135.8 184.7",
    rimPath: "M1.6 128.3 L85.1 176.5 L134.2 148.1",
  },
  ticket: {
    src: ticketArt,
    viewBox: "0 0 109.2 67.5",
    rimPath: null,
  },
  wsl: {
    src: wslArt,
    viewBox: "0 0 103 95",
    rimPath: "M1.6 58.6 L51.5 87.4 L101.4 58.6",
  },
};

export function MachineArt({ kind, tone = "active", className }: MachineArtProps) {
  const entry = MACHINE_ART[kind];
  const src = tone === "invite" && entry.inviteSrc ? entry.inviteSrc : entry.src;

  return (
    <span
      className={className ? `mc-art ${className}` : "mc-art"}
      data-mc-art={kind}
      data-tone={tone}
      aria-hidden="true"
    >
      <img className="mc-art-img" src={src} alt="" draggable={false} />
      {entry.rimPath ? (
        <svg className="mc-art-rim" viewBox={entry.viewBox} aria-hidden="true">
          <path d={entry.rimPath} />
        </svg>
      ) : null}
    </span>
  );
}
