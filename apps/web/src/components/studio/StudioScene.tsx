import type { ProjectRole } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { BookOpenIcon, CatIcon, CheckIcon, HeartIcon, PinIcon, XIcon } from "lucide-react";
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { RoleAvatar } from "../roles/RoleIdentity";
import { Button } from "../ui/button";
import "./StudioScene.css";

export type StudioDesk = {
  role: ProjectRole;
  status: "working" | "needs-you" | "done" | "failed" | "idle";
  badge?: string | undefined;
};

type StudioSceneProps = {
  roles: readonly StudioDesk[];
  selected: string | null;
  onSelect: (id: string) => void;
  onOpen: (id: string) => void;
  motion: boolean;
  delivery?: { from?: string; to: string; key: string } | undefined;
  restoreDesk?: string | undefined;
  boardLabel?: string | undefined;
  knowledgeLabel?: string | undefined;
  headroomLabel?: string | undefined;
};

/** Pixels in the 824 × 740 art. `hit` is the center and size of the drawn object a pin names. */
type Spot = {
  readonly x: number;
  readonly y: number;
  readonly maxWidth: number;
  readonly hit: readonly [x: number, y: number, width: number, height: number];
};

const ART = { width: 824, height: 740 };

// Any two pins are 12% of the height apart or have maxWidths that cannot meet, and CSS caps a pin
// at 11% of the height. Keep both true when moving one, or long names collide in a narrow room.
const DESKS: readonly Spot[] = [
  { x: 343, y: 263, maxWidth: 360, hit: [372, 373, 130, 180] },
  { x: 206, y: 485, maxWidth: 392, hit: [348, 528, 130, 160] },
  { x: 527, y: 396, maxWidth: 440, hit: [508, 488, 110, 140] },
  { x: 676, y: 303, maxWidth: 286, hit: [625, 423, 124, 170] },
];
const BOARD: Spot = { x: 665, y: 178, maxWidth: 304, hit: [636, 260, 124, 150] };
const SHELF: Spot = { x: 445, y: 89, maxWidth: 480, hit: [474, 245, 130, 260] };
const NORI: Spot = { x: 159, y: 379, maxWidth: 276, hit: [176, 433, 110, 80] };
/** Where a handoff leaves or lands when its role has no desk: the row under the room. */
const DOORWAY = { x: ART.width / 2, y: ART.height };

const DOUBLE_CLICK_WINDOW_MS = 1_000;

function subscribeToVisibility(notify: () => void) {
  document.addEventListener("visibilitychange", notify);
  return () => document.removeEventListener("visibilitychange", notify);
}

function arcPath(from: { x: number; y: number }, to: { x: number; y: number }) {
  const lift = 50 + Math.hypot(to.x - from.x, to.y - from.y) * 0.18;
  const bendY = Math.max(20, Math.min(from.y, to.y) - lift);
  return `M ${from.x} ${from.y} Q ${(from.x + to.x) / 2} ${bendY} ${to.x} ${to.y}`;
}

function spotStyle(spot: Spot) {
  const [x, y, width, height] = spot.hit;
  return {
    left: `${(spot.x / ART.width) * 100}%`,
    top: `${(spot.y / ART.height) * 100}%`,
    "--pin-max": spot.maxWidth / ART.width,
    "--hit-x": (x - spot.x) / ART.width,
    "--hit-y": (y - spot.y) / ART.width,
    "--hit-w": width / ART.width,
    "--hit-h": height / ART.width,
  } as CSSProperties;
}

function useStatusLabel() {
  const gt = useGT();
  return (status: StudioDesk["status"]) => {
    switch (status) {
      case "working":
        return gt({ context: "status of an agent role" })`Working`;
      case "needs-you":
        return gt({ context: "status of an agent role that waits for the person" })`Needs you`;
      case "done":
        return gt({ context: "status of an agent role" })`Done`;
      case "failed":
        return gt({ context: "status of an agent role" })`Failed`;
      case "idle":
        return gt({ context: "status of an agent role" })`Idle`;
    }
  };
}

function StatusMark({ status }: { readonly status: StudioDesk["status"] }) {
  return (
    <span data-studio-status={status} aria-hidden="true">
      {status === "done" ? <CheckIcon /> : null}
      {status === "failed" ? <XIcon /> : null}
      {status === "needs-you" ? "!" : null}
    </span>
  );
}

function ScenePin({
  id,
  spot,
  kind,
  label,
  name,
  detail,
  mark,
  selected,
  onPress,
  children,
}: {
  readonly id: string;
  readonly spot: Spot;
  readonly kind: "desk" | "prop";
  readonly label: string;
  readonly name: string;
  readonly detail: string | undefined;
  readonly mark: ReactNode;
  readonly selected: boolean;
  readonly onPress: (id: string, event: React.MouseEvent) => void;
  readonly children?: ReactNode;
}) {
  return (
    <span data-studio-anchor="" style={spotStyle(spot)}>
      <button
        type="button"
        data-studio-pin={kind}
        data-studio-id={id}
        aria-label={label}
        aria-pressed={selected}
        onClick={(event) => onPress(id, event)}
      >
        <span data-studio-label="">
          {mark}
          <span data-studio-name="" dir="auto">
            {name}
          </span>
          {detail ? (
            <span data-studio-detail="" dir="auto">
              {detail}
            </span>
          ) : null}
        </span>
        {children}
      </button>
    </span>
  );
}

/** The project's team at their desks. Fills its parent, or sizes itself when the parent has no height. */
export function StudioScene({
  roles,
  selected,
  onSelect,
  onOpen,
  motion,
  delivery,
  restoreDesk,
  boardLabel,
  knowledgeLabel,
  headroomLabel,
}: StudioSceneProps) {
  const gt = useGT();
  const statusLabel = useStatusLabel();
  const root = useRef<HTMLElement>(null);
  const lastPress = useRef<{ readonly id: string; readonly at: number } | null>(null);
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const visible = useSyncExternalStore(
    subscribeToVisibility,
    () => !document.hidden,
    () => false,
  );
  const canMove = motion && !reducedMotion && visible;

  const targetShown =
    delivery !== undefined &&
    (delivery.to.startsWith(":") || roles.some((desk) => desk.role.id === delivery.to));

  // A delivery plays only if it arrives while the room can move. One that was already there on
  // mount, or came while paused or hidden, is never replayed later.
  const [arrival, setArrival] = useState({ key: delivery?.key, playing: false });
  if (delivery && delivery.key !== arrival.key) {
    setArrival({ key: delivery.key, playing: canMove && targetShown });
  } else if (arrival.playing && !canMove) {
    setArrival({ key: arrival.key, playing: false });
  }
  const [pets, setPets] = useState(0);
  if (pets > 0 && !canMove) setPets(0);

  const seated = roles.slice(0, DESKS.length);
  const standing = roles.slice(DESKS.length);

  const placeOf = (id: string | undefined) => {
    if (id === ":swarm") return BOARD;
    if (id === ":knowledge") return SHELF;
    if (id === ":cat") return NORI;
    return DESKS[seated.findIndex((desk) => desk.role.id === id)] ?? DOORWAY;
  };
  const receives = (id: string) => arrival.playing && delivery?.to === id;
  const arc =
    arrival.playing && delivery && delivery.from !== delivery.to
      ? arcPath(placeOf(delivery.from), placeOf(delivery.to))
      : null;

  const pulse = (id: string) =>
    receives(id) ? (
      <span
        key={arrival.key}
        data-studio-pulse=""
        aria-hidden="true"
        onAnimationEnd={() => setArrival({ key: arrival.key, playing: false })}
      />
    ) : null;

  const press = (id: string, event: React.MouseEvent) => {
    if (event.detail > 1) return;
    lastPress.current = { id, at: event.timeStamp };
    if (id === ":cat" && canMove) setPets((count) => count + 1);
    onSelect(id);
  };

  const canRestore =
    restoreDesk !== undefined &&
    (restoreDesk.startsWith(":") || roles.some((desk) => desk.role.id === restoreDesk));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves keyboard focus back to the desk the person left, once its role has loaded
  useEffect(() => {
    if (!canRestore || !root.current) return;
    const focused = root.current.ownerDocument.activeElement;
    if (focused?.matches("input, textarea, [contenteditable]")) return;
    const pins = root.current.querySelectorAll<HTMLElement>("[data-studio-id]");
    for (const pin of pins) {
      if (pin.dataset.studioId === restoreDesk) pin.focus({ preventScroll: true });
    }
  }, [canRestore, restoreDesk]);

  const swarmName = gt({ context: "corkboard in the studio room, opens the task board" })`Swarm`;
  const knowledgeName = gt({
    context: "bookshelf in the studio room, opens project notes",
  })`Knowledge`;
  const props = [
    { id: ":swarm", spot: BOARD, name: swarmName, detail: boardLabel, icon: <PinIcon /> },
    {
      id: ":knowledge",
      spot: SHELF,
      name: knowledgeName,
      detail: knowledgeLabel,
      icon: <BookOpenIcon />,
    },
    { id: ":cat", spot: NORI, name: "Nori", detail: headroomLabel, icon: <CatIcon /> },
  ];

  return (
    <section
      ref={root}
      data-studio-scene=""
      data-studio-motion={canMove ? "on" : "off"}
      aria-label={gt({ context: "picture of the project's agents at their desks" })`Studio room`}
      onDoubleClick={(event) => {
        // The first click can open a card that moves the room, so the pin may no longer be under the pointer.
        const pressed = lastPress.current;
        lastPress.current = null;
        if (pressed && event.timeStamp - pressed.at < DOUBLE_CLICK_WINDOW_MS) onOpen(pressed.id);
      }}
    >
      <div data-studio-frame="">
        <div data-studio-stage="">
          <div data-studio-art="" aria-hidden="true" />
          {arc ? (
            <svg
              key={arrival.key}
              data-studio-arc=""
              viewBox={`0 0 ${ART.width} ${ART.height}`}
              aria-hidden="true"
            >
              <path d={arc} pathLength={100} />
            </svg>
          ) : null}
          {seated.map(({ role, status, badge }, index) => {
            const spot = DESKS[index];
            if (!spot) return null;
            const state = statusLabel(status);
            return (
              <ScenePin
                key={role.id}
                id={role.id}
                spot={spot}
                kind="desk"
                label={[role.name, state, badge].filter(Boolean).join(", ")}
                name={role.name}
                detail={badge ?? state}
                mark={<StatusMark status={status} />}
                selected={selected === role.id}
                onPress={press}
              >
                {pulse(role.id)}
              </ScenePin>
            );
          })}
          {props.map(({ id, spot, name, detail, icon }) => (
            <ScenePin
              key={id}
              id={id}
              spot={spot}
              kind="prop"
              label={[name, detail].filter(Boolean).join(", ")}
              name={name}
              detail={detail}
              mark={icon}
              selected={selected === id}
              onPress={press}
            >
              {pulse(id)}
              {id === ":cat" && pets > 0 ? (
                <span
                  key={pets}
                  data-studio-heart=""
                  aria-hidden="true"
                  onAnimationEnd={() => setPets(0)}
                >
                  <HeartIcon />
                </span>
              ) : null}
            </ScenePin>
          ))}
        </div>
      </div>
      {standing.length > 0 ? (
        <ul
          data-studio-standing=""
          aria-label={gt({ context: "agent roles without a desk in the studio room" })`More roles`}
        >
          {standing.map(({ role, status, badge }) => {
            const state = statusLabel(status);
            const active = selected === role.id;
            return (
              <li key={role.id}>
                <Button
                  variant="outline"
                  size="sm-pill"
                  data-studio-id={role.id}
                  data-pressed={active ? "" : undefined}
                  aria-pressed={active}
                  aria-label={[role.name, state, badge].filter(Boolean).join(", ")}
                  onClick={(event) => press(role.id, event)}
                >
                  <RoleAvatar role={role} size="xs" />
                  <span data-studio-name="" dir="auto">
                    {role.name}
                  </span>
                  <StatusMark status={status} />
                </Button>
                {pulse(role.id)}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
