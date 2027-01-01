import type { ProjectRole } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  BookOpenIcon,
  CatIcon,
  CheckIcon,
  HeartIcon,
  MailIcon,
  PinIcon,
  XIcon,
} from "lucide-react";
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import {
  NoriBody,
  NoriTail,
  ROOM_HEIGHT,
  RoomBoard,
  RoomClock,
  RoomLounge,
  RoomPlant,
  RoomShell,
  RoomShelf,
  RoomWindow,
} from "./StudioRoomArt";
import { StudioStation } from "./StudioStation";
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

/** Empty desks keep a small team from rattling around in a wide room. */
const DESKS = 4;
/** Width of the sofa corner, where a desk is 1. */
const LOUNGE = 0.9;
/** How far down the picture a note lands on a desk. */
const DESK_HEIGHT = 112;
/** A phone stacks the room in two storeys that show this much less wall. */
const STOREY_HEIGHT = 142;

/** Where something stands, counted in desk widths and drawing units, in each arrangement. */
type Place = {
  readonly wide: readonly [column: number, height: number];
  readonly stacked: readonly [column: number, height: number];
};

/** An odd team leaves the last place in the lower storey free, so the sofa stands there. */
function stackedRoom(seats: number) {
  const half = Math.ceil(seats / 2);
  const shared = seats % 2 === 1;
  return { half, shared, width: shared ? half : half + LOUNGE };
}

function placeOf(id: string, desk: number, seats: number): Place {
  const { half, shared, width } = stackedRoom(seats);
  const cut = ROOM_HEIGHT - STOREY_HEIGHT;
  if (id === ":swarm") {
    return { wide: [3, 70], stacked: shared ? [2, 70 - cut] : [width - LOUNGE / 2, 60] };
  }
  if (id === ":knowledge") return { wide: [2, 70], stacked: [1, 70 - cut] };
  if (id === ":cat") {
    return {
      wide: [seats + LOUNGE / 2, 130],
      stacked: [width - (shared ? 0.5 : LOUNGE / 2), STOREY_HEIGHT + 130 - cut],
    };
  }
  const row = desk < half ? 0 : 1;
  return {
    wide: [desk + 0.5, DESK_HEIGHT],
    stacked: [desk - row * half + 0.5, row * STOREY_HEIGHT + DESK_HEIGHT - cut],
  };
}

function flightStyle(from: Place | null, to: Place, seats: number) {
  const width = seats + LOUNGE;
  const stackedWidth = stackedRoom(seats).width;
  // Without a sender the message comes from the person, up from the chat below the room.
  const wide: Place["wide"] = from?.wide ?? [to.wide[0], ROOM_HEIGHT + 20];
  const stacked: Place["stacked"] = from?.stacked ?? [to.stacked[0], STOREY_HEIGHT * 2 + 20];
  return {
    "--wide-from-x": wide[0] / width,
    "--wide-from-y": wide[1],
    "--wide-to-x": to.wide[0] / width,
    "--wide-to-y": to.wide[1],
    "--stacked-from-x": stacked[0] / stackedWidth,
    "--stacked-from-y": stacked[1],
    "--stacked-to-x": to.stacked[0] / stackedWidth,
    "--stacked-to-y": to.stacked[1],
    "--lift": from ? 58 : 14,
  } as CSSProperties;
}

function seatStyle(seat: number, seats: number) {
  const half = Math.ceil(seats / 2);
  return {
    "--column": seat + 1,
    "--stacked-column": (seat % half) + 1,
    "--stacked-row": seat < half ? 1 : 2,
  } as CSSProperties;
}

const DOUBLE_CLICK_WINDOW_MS = 1_000;

function subscribeToVisibility(notify: () => void) {
  document.addEventListener("visibilitychange", notify);
  return () => document.removeEventListener("visibilitychange", notify);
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

function Nameplate({
  mark,
  name,
  detail,
}: {
  readonly mark: ReactNode;
  readonly name: string;
  readonly detail: string | undefined;
}) {
  return (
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
  );
}

/** The project's team at their desks, in one wide room or, on a phone, two storeys. */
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

  const seats = Math.max(DESKS, roles.length);
  const stacked = stackedRoom(seats);
  const place = (id: string) => {
    const desk = roles.findIndex(({ role }) => role.id === id);
    return desk >= 0 || id.startsWith(":") ? placeOf(id, desk, seats) : null;
  };
  const target = arrival.playing && delivery ? place(delivery.to) : null;
  const flight =
    target && delivery && delivery.from !== delivery.to
      ? flightStyle(delivery.from ? place(delivery.from) : null, target, seats)
      : null;

  const pulse = (id: string) =>
    arrival.playing && delivery?.to === id ? (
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

  const props = [
    {
      id: ":knowledge",
      prop: "shelf",
      name: gt({ context: "bookshelf in the studio room, opens project notes" })`Knowledge`,
      detail: knowledgeLabel,
      icon: <BookOpenIcon />,
    },
    {
      id: ":swarm",
      prop: "board",
      name: gt({ context: "corkboard in the studio room, opens the task board" })`Swarm`,
      detail: boardLabel,
      icon: <PinIcon />,
    },
    { id: ":cat", prop: "lounge", name: "Nori", detail: headroomLabel, icon: <CatIcon /> },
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
      {/* The picture is not mirrored in right-to-left languages. Its names follow their own text. */}
      <div
        data-studio-stage=""
        dir="ltr"
        data-sofa={stacked.shared ? "shared" : undefined}
        style={
          {
            "--desks": seats,
            "--stacked-desks": stacked.half,
            "--stacked-width": stacked.width,
          } as CSSProperties
        }
      >
        <div data-studio-storey="upper" aria-hidden="true">
          <RoomShell />
        </div>
        <div data-studio-storey="lower" aria-hidden="true">
          <RoomShell />
        </div>
        <div data-studio-decor="window" aria-hidden="true">
          <RoomWindow />
        </div>
        <div data-studio-decor="clock" aria-hidden="true">
          <RoomClock />
        </div>
        <div data-studio-decor="shelf" aria-hidden="true">
          <RoomShelf />
        </div>
        <div data-studio-decor="board" aria-hidden="true">
          <RoomBoard />
        </div>
        <div data-studio-decor="plant" aria-hidden="true">
          <RoomPlant />
        </div>
        {roles.map(({ role, status, badge }, seat) => {
          const state = statusLabel(status);
          return (
            <button
              key={role.id}
              type="button"
              data-studio-pin="desk"
              data-studio-id={role.id}
              aria-label={[role.name, state, badge].filter(Boolean).join(", ")}
              aria-pressed={selected === role.id}
              style={seatStyle(seat, seats)}
              onClick={(event) => press(role.id, event)}
            >
              <StudioStation role={role} status={status} seat={seat} />
              <Nameplate
                mark={<StatusMark status={status} />}
                name={role.name}
                detail={badge ?? state}
              />
              {pulse(role.id)}
            </button>
          );
        })}
        {Array.from({ length: seats - roles.length }, (_, index) => {
          const seat = roles.length + index;
          return (
            <div key={seat} data-studio-pin="empty" style={seatStyle(seat, seats)}>
              <StudioStation role={null} status={null} seat={seat} />
            </div>
          );
        })}
        {props.map(({ id, prop, name, detail, icon }) => (
          <button
            key={id}
            type="button"
            data-studio-pin={prop}
            data-studio-id={id}
            aria-label={[name, detail].filter(Boolean).join(", ")}
            aria-pressed={selected === id}
            onClick={(event) => press(id, event)}
          >
            {id === ":cat" ? <Lounge pets={pets} onPetted={() => setPets(0)} /> : null}
            <Nameplate mark={icon} name={name} detail={detail} />
            {pulse(id)}
          </button>
        ))}
        {flight ? (
          <div key={arrival.key} data-studio-flight="" style={flight} aria-hidden="true">
            {FLIGHT.map((part) => (
              <span key={part} data-studio-flyer={part === 0 ? "note" : "spark"}>
                <span>{part === 0 ? <MailIcon /> : null}</span>
              </span>
            ))}
          </div>
        ) : null}
      </div>
    </section>
  );
}

/** The note, then the sparks that trace its arc. */
const FLIGHT = [0, 1, 2, 3, 4, 5];

function Lounge({ pets, onPetted }: { readonly pets: number; readonly onPetted: () => void }) {
  const petted = pets > 0;
  return (
    <span data-studio-lounge="" data-petted={petted || undefined} aria-hidden="true">
      <RoomLounge />
      <span data-studio-tail="" key={`tail-${pets}`}>
        <NoriTail />
      </span>
      <span data-studio-nori="">
        <NoriBody awake={petted} />
      </span>
      {petted ? (
        <span key={pets} data-studio-hearts="">
          <HeartIcon />
          <HeartIcon />
          {/* The last heart ends after the tail, so its end is the end of the moment. */}
          <HeartIcon
            onAnimationEnd={(event) => {
              event.stopPropagation();
              onPetted();
            }}
          />
        </span>
      ) : null}
    </span>
  );
}
