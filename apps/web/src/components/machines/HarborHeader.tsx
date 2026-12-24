import type { AuthSessionId, MachineHandoff } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  ArrowLeft,
  ArrowUpRight,
  Cable,
  ChevronDown,
  CircleCheck,
  Ellipsis,
  GitBranch,
  History,
  Laptop,
  Monitor,
  RefreshCw,
  WifiOff,
  X,
} from "lucide-react";
import { useRef } from "react";
import { PostcardArt, postcardBackground } from "../sidebar/PostcardArt";
import { HarborInbox } from "./HarborInbox";
import type { HarborProps } from "./HarborTypes";

export function HarborHeader({
  props,
  targets,
  pickerOpen,
  onClosePicker,
  onPick,
  onReceive,
}: {
  props: HarborProps;
  targets: readonly { id: AuthSessionId; label: string }[];
  pickerOpen: boolean;
  onClosePicker: () => void;
  onPick: (target: AuthSessionId) => void;
  onReceive: (item: MachineHandoff) => void;
}) {
  const gt = useGT();
  const menu = useRef<HTMLDialogElement>(null);
  const { project, thread, machine, viewer, screen, connection, onScreen, onView, onChooseViewer } =
    props;
  const artwork = project.illustration?.artwork;
  const onHost = () =>
    machine.connected ? onView("routes") : onScreen(screen === "routes" ? "offline" : "routes");
  const switching = screen === "routes";
  const status = machine.connected
    ? connection.activeLatencyMs === null
      ? machine.route
      : gt`${{ route: machine.route }} · ${{ ms: connection.activeLatencyMs }} ms`
    : switching
      ? connection.attempt
        ? gt`Reconnecting · ${{ attempt: connection.attempt }}`
        : gt`Routes`
      : gt`Offline · saved view`;
  const StatusIcon = machine.connected ? CircleCheck : switching ? RefreshCw : WifiOff;
  return (
    <header data-harbor-header="">
      <button
        type="button"
        data-harbor-project=""
        onClick={() => onView("map")}
        aria-label={gt`Back to machines from ${{ project: project.title }}`}
      >
        <span
          data-harbor-stamp=""
          data-postcard={postcardBackground(artwork, project.id)}
          aria-hidden="true"
        >
          {artwork?.kind === "drawing" && <PostcardArt drawing={artwork.drawing} />}
        </span>
        <span>{project.title}</span>
      </button>
      <span data-harbor-slash="" aria-hidden="true">
        /
      </span>
      <button type="button" data-harbor-thread="" onClick={() => props.onChat()}>
        {thread.title}
      </button>
      {screen === "catchup" && (
        <>
          <span data-harbor-slash="" aria-hidden="true">
            /
          </span>
          <button
            type="button"
            data-harbor-back=""
            onClick={() => onScreen("host")}
            aria-label={gt`Back to workspace`}
          >
            <ArrowLeft size={13} aria-hidden />
            {gt`Catch up`}
          </button>
        </>
      )}
      {thread.branch && (
        <span data-harbor-branch="">
          <GitBranch size={13} aria-hidden />
          <span>{thread.branch}</span>
        </span>
      )}
      <button
        type="button"
        data-harbor-host=""
        onClick={onHost}
        aria-label={gt`Routes to ${{ host: machine.label }} · ${{ status }}`}
      >
        <Monitor size={14} aria-hidden />
        <span>{gt`Host`}</span>
        <strong>{machine.label}</strong>
        <span data-harbor-status={machine.connected ? "online" : switching ? "retry" : "offline"}>
          <StatusIcon size={13} aria-hidden />
          {status}
        </span>
      </button>
      <button type="button" data-harbor-viewer="" onClick={onChooseViewer} aria-haspopup="dialog">
        <Laptop size={15} aria-hidden />
        <span>{gt`Viewing from`}</span>
        <strong>{viewer}</strong>
        {viewer !== gt`This device` && <small>{gt`This device`}</small>}
        <ChevronDown size={13} aria-hidden />
      </button>
      <button
        type="button"
        data-harbor-more=""
        aria-label={gt`Workspace options`}
        aria-haspopup="dialog"
        onClick={() => menu.current?.showModal()}
      >
        <Ellipsis size={17} aria-hidden />
      </button>
      <dialog ref={menu} data-harbor-dialog="" aria-label={gt`Workspace options`}>
        <header>
          <h2>{gt`Workspace options`}</h2>
          <button type="button" aria-label={gt`Close`} onClick={() => menu.current?.close()}>
            <X size={18} aria-hidden />
          </button>
        </header>
        <div data-harbor-choices="">
          <button type="button" onClick={() => onView("map")}>
            <ArrowLeft size={16} aria-hidden />
            {gt`Back to machines`}
          </button>
          <button type="button" onClick={() => props.onChat()}>
            <ArrowUpRight size={16} aria-hidden />
            {gt`Open conversation`}
          </button>
          <button
            type="button"
            onClick={() => {
              menu.current?.close();
              onHost();
            }}
          >
            <Cable size={16} aria-hidden />
            {gt`Connection routes`}
          </button>
          {machine.connected && (
            <>
              <button
                type="button"
                onClick={() => {
                  menu.current?.close();
                  onScreen(screen === "catchup" ? "host" : "catchup");
                }}
              >
                <History size={16} aria-hidden />
                {screen === "catchup" ? gt`Back to workspace` : gt`Catch up`}
              </button>
              <button
                type="button"
                onClick={() => {
                  menu.current?.close();
                  onChooseViewer();
                }}
              >
                <Laptop size={16} aria-hidden />
                {gt`Continue on another device`}
              </button>
              <HarborInbox
                machine={machine}
                onReceive={(item) => {
                  menu.current?.close();
                  onReceive(item);
                }}
              />
              <button type="button" onClick={() => onView("workspace")}>
                <Monitor size={16} aria-hidden />
                {gt`More workspace tools`}
              </button>
            </>
          )}
        </div>
      </dialog>
      {pickerOpen && (
        <dialog
          data-harbor-dialog=""
          aria-label={gt`Continue on another device`}
          ref={(node) => {
            if (node && !node.open) node.showModal();
          }}
          onClose={onClosePicker}
        >
          <header>
            <h2>{gt`Continue on another device`}</h2>
            <button type="button" onClick={onClosePicker} aria-label={gt`Close`}>
              <X size={18} aria-hidden />
            </button>
          </header>
          <p>
            {gt`Choose a device paired with ${{ host: machine.label }}. You’ll review what to send first.`}
          </p>
          <div data-harbor-choices="">
            {targets.map((target) => (
              <button
                key={target.id}
                type="button"
                onClick={() => onPick(target.id)}
                disabled={!machine.connected}
              >
                <Laptop size={18} aria-hidden />
                {target.label}
                <ArrowUpRight size={14} aria-hidden />
              </button>
            ))}
          </div>
          {!machine.connected ? (
            <p>{gt`Reconnect to see paired devices.`}</p>
          ) : !targets.length ? (
            <p>
              {gt`No other eligible devices are available. Check your access or pair another device.`}
            </p>
          ) : null}
          <div data-harbor-actions="">
            <button type="button" onClick={onClosePicker}>
              {gt`Cancel`}
            </button>
            <button type="button" onClick={() => onView("access")}>
              {gt`Manage access`}
            </button>
          </div>
        </dialog>
      )}
    </header>
  );
}
