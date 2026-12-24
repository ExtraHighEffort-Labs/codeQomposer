import {
  DndContext,
  type DragEndEvent,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { T, useGT } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, GripVerticalIcon, XIcon } from "lucide-react";

import { type BrowserMicrophone, updateMicrophoneOrder } from "../../speech/browserMicrophones";
import {
  type MicrophoneEntry,
  forgetMicrophone,
  microphoneEntryKey,
  moveMicrophone,
  preferredMicrophone,
} from "../../speech/microphoneOrder";
import { Button } from "../ui/button";

/** The saved microphone order. Keyboard users reorder with the step buttons. */
export function MicrophoneOrderList(props: {
  readonly order: ReadonlyArray<MicrophoneEntry>;
  readonly devices: ReadonlyArray<BrowserMicrophone>;
}) {
  const gt = useGT();
  const { order, devices } = props;
  const keys = order.map(microphoneEntryKey);
  const inUse = microphoneEntryKey(preferredMicrophone(order, devices));
  // Device ids stay hidden until microphone permission, so connection is unknown before it.
  const devicesKnown = devices.some((device) => device.deviceId);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const move = (key: string, steps: number) =>
    updateMicrophoneOrder((current) => moveMicrophone(current, key, steps));
  const handleDragEnd = (event: DragEndEvent) => {
    if (event.over === null || event.active.id === event.over.id) return;
    const from = keys.indexOf(String(event.active.id));
    const to = keys.indexOf(String(event.over.id));
    if (from !== -1 && to !== -1) move(String(event.active.id), to - from);
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[restrictToVerticalAxis, restrictToParentElement]}
      onDragEnd={handleDragEnd}
    >
      <SortableContext items={keys} strategy={verticalListSortingStrategy}>
        <ol aria-label={gt`Microphones, preferred first`} className="mh-set-voice-mics">
          {order.map((entry, index) => {
            const key = microphoneEntryKey(entry);
            const device =
              entry.kind === "device"
                ? devices.find((candidate) => candidate.deviceId === entry.deviceId)
                : undefined;
            return (
              <MicrophoneRow
                key={key}
                id={key}
                name={
                  entry.kind === "default"
                    ? gt`System default`
                    : entry.label || device?.label || gt`Saved microphone`
                }
                position={index + 1}
                count={order.length}
                inUse={key === inUse}
                notConnected={entry.kind === "device" && devicesKnown && !device}
                onMove={(steps) => move(key, steps)}
                onForget={
                  entry.kind === "device"
                    ? () => updateMicrophoneOrder((current) => forgetMicrophone(current, key))
                    : undefined
                }
              />
            );
          })}
        </ol>
      </SortableContext>
      {devicesKnown ? null : (
        <p className="mh-set-hint">
          <T>
            The browser names microphones only after you allow one. Test the microphone to allow it.
          </T>
        </p>
      )}
    </DndContext>
  );
}

function MicrophoneRow(props: {
  readonly id: string;
  readonly name: string;
  readonly position: number;
  readonly count: number;
  readonly inUse: boolean;
  readonly notConnected: boolean;
  readonly onMove: (steps: number) => void;
  readonly onForget: (() => void) | undefined;
}) {
  const gt = useGT();
  const { name } = props;
  const { listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: props.id });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className="mh-set-item mh-set-voice-mic"
      data-dragging={isDragging ? "" : undefined}
    >
      <span className="mh-set-voice-place">{props.position}</span>
      <span className="mh-set-item-body">
        <span className="mh-set-item-title">{name}</span>
        {props.inUse ? (
          <span className="mh-set-item-note">
            <T>In use</T>
          </span>
        ) : props.notConnected ? (
          <span className="mh-set-item-note">
            <T>Not connected</T>
          </span>
        ) : null}
      </span>
      {/* One microphone has nowhere to move. */}
      {props.count > 1 ? (
        <span ref={setActivatorNodeRef} {...listeners} aria-hidden className="mh-set-voice-grip">
          <GripVerticalIcon />
        </span>
      ) : null}
      <span className="mh-set-voice-mic-end">
        {props.count > 1 ? (
          <>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost-muted"
              disabled={props.position === 1}
              aria-label={gt`Move ${{ name }} up`}
              onClick={() => props.onMove(-1)}
            >
              <ArrowUpIcon />
            </Button>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost-muted"
              disabled={props.position === props.count}
              aria-label={gt`Move ${{ name }} down`}
              onClick={() => props.onMove(1)}
            >
              <ArrowDownIcon />
            </Button>
          </>
        ) : null}
        {props.onForget ? (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Forget ${{ name }}`}
            onClick={props.onForget}
          >
            <XIcon />
          </Button>
        ) : props.count > 1 ? (
          <span aria-hidden className="mh-set-voice-no-action" />
        ) : null}
      </span>
    </li>
  );
}
