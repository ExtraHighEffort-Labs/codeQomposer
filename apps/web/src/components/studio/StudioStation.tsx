import { roleAvatar } from "@t3tools/client-runtime/state/role-cards";
import type { ProjectRole } from "@t3tools/contracts";
import type { CSSProperties } from "react";

import { RoleAvatarArt } from "../roles/RoleAvatarArt";
import { INITIALS_BODY, STUDIO_CAST } from "./studioCast";

export type StationStatus = "working" | "needs-you" | "done" | "failed" | "idle";

const VIEW = "0 0 150 136";
const DESK_STYLES = ["oak", "walnut", "honey", "cream"] as const;

function Chair() {
  return (
    <>
      <ellipse cx="75" cy="122" rx="68" ry="8" fill="var(--room-shade)" />
      <path fill="var(--room-iron)" d="M63 84h7v26h-7z" />
      <path fill="var(--station-chair-low)" d="M37 48q0-14 14-14h32q14 0 14 14v38H37z" />
      <path fill="var(--station-chair)" d="M37 46q0-14 14-14h32q14 0 14 14v36H37z" />
      <path
        fill="none"
        stroke="var(--art-light)"
        strokeWidth="1.2"
        opacity=".2"
        d="M41 78V47q0-11 11-11h30q11 0 11 11"
      />
    </>
  );
}

function Torso({ sweater }: { readonly sweater: string }) {
  return (
    <>
      <path fill={sweater} d="M41 88c-1-24 7-39 26-39s27 15 26 39z" />
      <path fill="var(--art-ink)" opacity=".16" d="M80 52c9 6 14 18 13 36H82c2-14 2-26-2-36z" />
      <g
        fill="none"
        stroke="var(--art-light)"
        strokeWidth="1.3"
        strokeDasharray="2.4 2"
        opacity=".38"
      >
        <path d="M46 66c13 4 29 4 42 0M44.5 72c14 4 31 4 45 0" />
      </g>
    </>
  );
}

function Collar({ sweater }: { readonly sweater: string }) {
  return (
    <>
      <path fill={sweater} d="M51 50c0-4 32-4 32 0v3c0 5.5-32 5.5-32 0z" />
      <path fill="var(--art-light)" opacity=".24" d="M51 50c0-4 32-4 32 0 0 4-32 4-32 0z" />
    </>
  );
}

function Sleeves({ color, raised }: { readonly color: string; readonly raised: boolean }) {
  return (
    <g fill="none" stroke={color} strokeWidth="10" strokeLinecap="round">
      <path d={raised ? "M47 64c-9 0-14-6-15-18" : "M46 63c-4 5-3 9 3 12"} />
      <path d="M88 63c4 5 3 9-3 12" />
    </g>
  );
}

function Desk() {
  return (
    <>
      <path fill="var(--station-desk-deep)" d="M22 88h106v27H22z" />
      <path fill="var(--room-shade)" d="M22 88h106v5H22z" />
      <path fill="var(--station-desk-low)" d="M14 88h7v34h-7zM129 88h7v34h-7z" />
      <path fill="var(--station-desk)" d="M14 88h2v34h-2zM129 88h2v34h-2z" />
      <path fill="var(--station-desk)" d="M20 70h110l9 14H11z" />
      <path
        fill="none"
        stroke="var(--station-desk-low)"
        strokeWidth=".7"
        opacity=".55"
        d="M18 75c18-2 34 2 52 0s40-2 62 0M15 80c22-2 38 1.5 60 0s38-1 61 .5"
      />
      <path fill="var(--station-desk-high)" d="M20 70h110l.6 1.2H19.2z" />
      <path fill="var(--station-desk-low)" d="M11 84h128v6H11z" />
      <path fill="var(--station-desk-high)" d="M11 84h128v1.4H11z" />
    </>
  );
}

function Mug({ x, y }: { readonly x: number; readonly y: number }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <path fill="none" stroke="var(--art-cream-low)" strokeWidth="1.6" d="M8 3c4-1 4 5 0 4" />
      <path fill="var(--art-cream)" d="M0 0h8.5v8q0 2-2 2H2q-2 0-2-2z" />
      <path fill="var(--art-clay)" d="M0 4h8.5v2H0z" />
      <ellipse cx="4.25" cy=".4" rx="4.25" ry="1.3" fill="var(--art-coffee)" />
    </g>
  );
}

/** What each desk keeps on its left side. */
function Keepsake({ style }: { readonly style: (typeof DESK_STYLES)[number] }) {
  switch (style) {
    case "oak":
      return (
        <>
          <ellipse
            cx="29"
            cy="74"
            rx="17"
            ry="4.5"
            fill="var(--room-bulb)"
            opacity="var(--room-lamp)"
          />
          <path fill="var(--room-brass)" d="M14 73h13q0-3.5-6.5-3.5T14 73z" />
          <path
            fill="none"
            stroke="var(--room-brass)"
            strokeWidth="2"
            strokeLinejoin="round"
            d="M20 70 14 54l9-12"
          />
          <path fill="var(--room-brass)" d="m20 37 10 4 1 11-15-6z" />
          <path fill="var(--room-bulb)" d="m16 46 15 6-1 2.5-14-6z" />
          <Mug x={29} y={71} />
        </>
      );
    case "walnut":
      return (
        <>
          <path fill="var(--room-shade)" d="M16 74h26l2 4H15z" />
          <g strokeWidth="2" strokeLinecap="round">
            <path stroke="var(--art-brick)" d="m22 63-3-14" />
            <path stroke="var(--art-honey)" d="m25 63 .5-17" />
            <path stroke="var(--art-sea)" d="m28 63 4-13" />
          </g>
          <path fill="var(--room-blue)" d="M18 60h14l-1.5 14h-11z" />
          <path fill="var(--art-light)" opacity=".22" d="M18 60h4l-.5 14h-2z" />
          <path fill="var(--art-cream)" d="m33 78 9-3 3 4-9 3z" />
          <path fill="var(--art-clay)" d="m34 77.3 2.6-.9 2.8 4-2.7.9z" />
          <path fill="var(--art-honey)" d="m37 76.3 2.6-.9 2.8 4-2.7.9z" />
        </>
      );
    case "honey":
      return (
        <>
          <path fill="var(--room-shade)" d="M13 77h30v3H13z" />
          <path fill="var(--room-blue)" d="M14 72h26v5.5H14z" />
          <path fill="var(--art-cream)" d="M37 73h3v3.5h-3z" />
          <path fill="var(--room-rug)" d="M17 67h24v5H17z" />
          <path fill="var(--room-mustard)" d="M15 62.5h22V67H15z" />
          <path fill="var(--room-pot)" d="M20 53h13l-2 9.5h-9z" />
          <path
            fill="var(--room-leaf)"
            d="M26 54c-7-2-10-8-9-14 6 2 9 7 9 14zM27 54c0-7 3-12 9-14 1 7-3 12-9 14z"
          />
          <path fill="var(--room-leaf-high)" d="M26.5 54c-4-6-4-12 0-17 4 5 4 11 0 17z" />
        </>
      );
    case "cream":
      return (
        <>
          <path fill="var(--room-shade)" d="M15 77h15v2.5H15z" />
          <path fill="var(--room-pot)" d="M16 66h14l-2 12H18z" />
          <path fill="var(--room-pot-low)" d="M15 65h16v3.5H15z" />
          <path fill="var(--room-leaf)" d="M18.5 65V52q0-5 4.5-5t4.5 5v13z" />
          <path
            fill="var(--room-leaf)"
            d="M27 60h3.5v-6h3v7.5q0 2-2 2H27zM19 57h-3v-4h-2.6v5.5q0 1.8 1.8 1.8H19z"
          />
          <path stroke="var(--art-light)" strokeWidth=".8" opacity=".5" d="M21 50v13M24.5 50v13" />
          <circle cx="23" cy="46.5" r="2.4" fill="var(--room-rose)" />
          <Mug x={33} y={72} />
        </>
      );
  }
}

/** The screen stands on the right and leans toward the animal, so its face shows what goes on. */
function Screen({ status }: { readonly status: StationStatus | null }) {
  const lit = status !== null && status !== "idle";
  return (
    <>
      <path fill="var(--room-shade)" d="M103 76h33l3 3h-37z" />
      <path fill="var(--station-screen-edge)" d="M116 64h8v10h-8zM107 73h26v3h-26z" />
      <path
        fill="var(--station-screen-edge)"
        d="m96 33 47-4q2 0 2 2v35q0 2-2 2l-47-2q-2 0-2-2V35q0-2 2-2z"
      />
      <path fill="var(--station-screen-rim)" d="m96 33 47-4q2 0 2 2l-51 4q0-2 2-2z" />
      <path
        fill={lit ? "var(--room-screen)" : "var(--room-screen-off)"}
        d="m97.5 36.5 44-3.7v31.7l-44-1.8z"
      />
      <path fill="var(--art-light)" opacity=".07" d="m97.5 36.5 22-1.9-14 28.4-8-.3z" />
      {status === "done" ? (
        <path
          fill="none"
          stroke="var(--art-screen-good)"
          strokeWidth="4"
          strokeLinecap="round"
          strokeLinejoin="round"
          d="m111 49.5 6 6 11-13"
        />
      ) : null}
      {status === "failed" ? (
        <path
          fill="none"
          stroke="var(--art-screen-bad)"
          strokeWidth="4"
          strokeLinecap="round"
          d="m113 43 12 12M125 42l-12 14"
        />
      ) : null}
      {status === "needs-you" ? (
        <path
          fill="none"
          stroke="var(--art-screen-ask)"
          strokeWidth="4.4"
          strokeLinecap="round"
          d="M119.5 41v9.5M119.5 57v.2"
        />
      ) : null}
      {status === null || status === "idle" ? (
        <circle cx="138" cy="61.5" r="1" fill="var(--art-screen-rest)" />
      ) : null}
    </>
  );
}

function CodeLines({ part }: { readonly part: "first" | "second" }) {
  return (
    <svg viewBox={VIEW} focusable="false" data-studio-code={part}>
      <g transform="translate(100 39.5) skewY(-3.5)" strokeWidth="2.4" strokeLinecap="round">
        {part === "first" ? (
          <path stroke="var(--art-code-mint)" d="M2 2h12M6 11h19M6 20h9" />
        ) : (
          <>
            <path stroke="var(--art-screen-ask)" d="M18 2h10M29 11h6" />
            <path stroke="var(--art-code-coral)" d="M6 6.5h14M19 20h13" />
            <path stroke="var(--art-code-sky)" d="M24 6.5h9M10 15.5h20" />
          </>
        )}
      </g>
    </svg>
  );
}

/** One desk with its animal, or a tidy empty desk when `role` is null. */
export function StudioStation({
  role,
  status,
  seat,
}: {
  readonly role: Pick<ProjectRole, "slug" | "avatar" | "shortLabel"> | null;
  readonly status: StationStatus | null;
  readonly seat: number;
}) {
  const style = DESK_STYLES[seat % DESK_STYLES.length] ?? "oak";
  const picture = role && roleAvatar(role);
  const body = picture ? STUDIO_CAST[picture] : INITIALS_BODY;
  const dressed = role !== null && !body.whole;
  const raised = status === "needs-you";
  return (
    <span data-studio-station={style} data-status={status ?? "empty"} aria-hidden="true">
      {raised ? <span data-studio-halo="" /> : null}
      <svg viewBox={VIEW} focusable="false">
        <Chair />
        {dressed ? <Torso sweater={body.sweater} /> : null}
      </svg>
      {role ? (
        <span data-studio-head={body.whole ? "whole" : ""}>
          {picture ? (
            <RoleAvatarArt id={picture} bare />
          ) : (
            <span
              data-studio-initials=""
              dir="auto"
              style={{ "--letters": Math.max(2, role.shortLabel.length) } as CSSProperties}
            >
              {role.shortLabel}
            </span>
          )}
        </span>
      ) : null}
      <svg viewBox={VIEW} focusable="false">
        {dressed ? <Collar sweater={body.sweater} /> : null}
        <Desk />
        <Keepsake style={style} />
        <Screen status={status} />
        <path fill="var(--room-shade)" d="M44 76h47l3 6H41z" />
        <path fill="var(--station-keys)" d="M46 74h43l3 6.5H43z" />
        <path
          stroke="var(--art-light)"
          strokeWidth=".8"
          strokeDasharray="2.6 1.2"
          opacity=".35"
          d="M48 76h39M46.5 78.3h42"
        />
        {role ? <Sleeves color={body.whole ? body.paw : body.sweater} raised={raised} /> : null}
      </svg>
      {status === "working" ? (
        <>
          <CodeLines part="first" />
          <CodeLines part="second" />
        </>
      ) : null}
      {role ? (
        <>
          <span
            data-studio-paw={raised ? "raised" : "left"}
            style={{ backgroundColor: body.paw }}
          />
          <span data-studio-paw="right" style={{ backgroundColor: body.paw }} />
        </>
      ) : null}
    </span>
  );
}
