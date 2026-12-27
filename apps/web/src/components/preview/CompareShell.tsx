import type { PreviewVersion, ScopedThreadRef } from "@t3tools/contracts";
import { useGT, plural, part } from "gt-react";
import {
  AppWindowIcon,
  CheckIcon,
  ChevronDownIcon,
  GlobeIcon,
  MapPinPlusIcon,
  MonitorIcon,
  MonitorSmartphoneIcon,
  PanelLeftOpenIcon,
  SmartphoneIcon,
  SquareSplitHorizontalIcon,
  TabletIcon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import {
  createContext,
  Fragment,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
  use,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

import { observeResize } from "~/lib/observeResize";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { hasTurn, pairReveal, railChips, roveIndex, splitAddress } from "./CompareShell.logic";
import { designName } from "./designName";
import { useVersionNames } from "./versionNames";
import type { CompareDevice, CompareMode } from "./compareTypes";
import { usePreviewVersionImage } from "./usePreviewVersions";
import "./CompareShell.css";

const MODES: readonly CompareMode[] = ["swipe", "sizes", "pin"];
const MODE_ICONS = {
  swipe: SquareSplitHorizontalIcon,
  sizes: MonitorSmartphoneIcon,
  pin: MapPinPlusIcon,
} as const;
const DEVICES: readonly CompareDevice[] = ["desktop", "tablet", "phone"];
const DEVICE_ICONS = { desktop: MonitorIcon, tablet: TabletIcon, phone: SmartphoneIcon } as const;

// A modal dialog around the shell leaves the page body inert, so tooltips open inside the shell.
const TipLayer = createContext<RefObject<HTMLDivElement | null> | null>(null);

function Tip({
  label,
  side,
  trigger,
  children,
}: {
  label: ReactNode;
  side: "bottom" | "inline-end";
  trigger: ReactElement;
  children: ReactNode;
}) {
  const layer = use(TipLayer);
  return (
    <Tooltip>
      <TooltipTrigger render={trigger}>{children}</TooltipTrigger>
      <TooltipPopup portalContainer={layer} side={side}>
        {label}
      </TooltipPopup>
    </Tooltip>
  );
}

/**
 * The compare room: the chat folded into a rail of its versions beside a 48px bar, the canvas and
 * the film strip. Fills the modal box its parent supplies. `children` fill the canvas, and the
 * strip takes the height it needs. Registers no keys outside its own controls.
 */
export function CompareShell({
  threadRef,
  projectName,
  threadTitle,
  urlLabel,
  versions,
  before,
  after,
  mode,
  onMode,
  device,
  onDevice,
  pinCount,
  canPin,
  hasLive,
  returnsToLive,
  onBackToChat,
  onClose,
  onJump,
  children,
  filmstrip,
}: {
  threadRef: ScopedThreadRef;
  projectName: string;
  threadTitle: string;
  urlLabel: string;
  versions: readonly PreviewVersion[];
  before: PreviewVersion;
  after: PreviewVersion;
  mode: CompareMode;
  onMode: (mode: CompareMode) => void;
  device: CompareDevice;
  onDevice: (device: CompareDevice) => void;
  pinCount: number;
  canPin: boolean;
  hasLive: boolean;
  /** Closing shows the live page, rather than whatever is open behind. */
  returnsToLive: boolean;
  onBackToChat: () => void;
  onClose: () => void;
  onJump: (version: PreviewVersion) => void;
  children: ReactNode;
  filmstrip: ReactNode;
}) {
  const gt = useGT();
  const tipsRef = useRef<HTMLDivElement>(null);
  const address = splitAddress(urlLabel);
  const exitLabel = returnsToLive ? gt`Back to live` : gt`Close`;
  return (
    <div data-pcs="shell">
      <TipLayer value={tipsRef}>
        <div data-pcs="frame">
          <ChatRail
            versions={versions}
            before={before}
            after={after}
            hasLive={hasLive}
            onBackToChat={onBackToChat}
            onJump={onJump}
          />
          <div data-pcs="room">
            <header data-pcs="top">
              <div data-pcs="lead">
                <SiteStamp threadRef={threadRef} version={after.source ? before : after} />
                {projectName && (
                  <>
                    <span data-pcs="project">{projectName}</span>
                    <span data-pcs="slash" aria-hidden>
                      /
                    </span>
                  </>
                )}
                <h2 data-pcs="title">{threadTitle}</h2>
                {urlLabel && (
                  <span data-pcs="address">
                    <GlobeIcon aria-hidden />
                    <span data-pcs="url" dir="ltr">
                      {address.host}
                      {address.path && <span data-pcs="path">{address.path}</span>}
                    </span>
                  </span>
                )}
              </div>
              <ModeBar mode={mode} onMode={onMode} pinCount={pinCount} canPin={canPin} />
              <div data-pcs="trail">
                <DeviceMenu mode={mode} device={device} onDevice={onDevice} />
                <Tip
                  label={exitLabel}
                  side="bottom"
                  trigger={
                    <button
                      type="button"
                      data-pcs="exit"
                      data-live={returnsToLive ? "" : undefined}
                      aria-keyshortcuts="Escape"
                      onClick={onClose}
                    />
                  }
                >
                  {returnsToLive ? (
                    <>
                      <span data-pcs="dot" aria-hidden />
                      <Undo2Icon aria-hidden data-pcs="narrow" />
                    </>
                  ) : (
                    <XIcon aria-hidden />
                  )}
                  <span data-pcs="text">{exitLabel}</span>
                  <kbd data-pcs="key" aria-hidden>
                    Esc
                  </kbd>
                </Tip>
              </div>
            </header>
            <div data-pcs="stage">
              <span data-pcs="crop" data-corner="start-start" aria-hidden />
              <span data-pcs="crop" data-corner="start-end" aria-hidden />
              <span data-pcs="crop" data-corner="end-start" aria-hidden />
              <span data-pcs="crop" data-corner="end-end" aria-hidden />
              <div data-pcs="canvas">{children}</div>
            </div>
            <div data-pcs="film">{filmstrip}</div>
          </div>
        </div>
      </TipLayer>
      <div ref={tipsRef} data-pcs="tips" />
    </div>
  );
}

/** Arrow keys walk a toolbar's items from wherever focus is; Tab leaves it. */
function roveFocus(event: KeyboardEvent<HTMLElement>, orientation: "horizontal" | "vertical") {
  if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-rove]")];
  const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
  const index = items.findIndex((item) => item === document.activeElement);
  const next = roveIndex(event.key, index, items.length, orientation, rtl);
  if (next === null) return;
  event.preventDefault();
  items[next]?.focus();
}

function ChatRail({
  versions,
  before,
  after,
  hasLive,
  onBackToChat,
  onJump,
}: {
  versions: readonly PreviewVersion[];
  before: PreviewVersion;
  after: PreviewVersion;
  hasLive: boolean;
  onBackToChat: () => void;
  onJump: (version: PreviewVersion) => void;
}) {
  const gt = useGT();
  const names = useVersionNames();
  const beforeId = useId();
  const afterId = useId();
  const liveId = useId();
  const mapRef = useRef<HTMLDivElement>(null);
  const chips = railChips(versions, before.id, after.id, hasLive);
  const stop = chips.find((chip) => chip.side === "after") ?? chips.at(-1);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the rail to the pair once it has a size, which a modal opening after this commit gives it late
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const chip = (id: string) =>
      [...map.querySelectorAll<HTMLElement>('[data-pcs="chip"]')]
        .find((node) => node.dataset.chip === id)
        ?.getBoundingClientRect() ?? null;
    const reveal = () => {
      if (map.clientHeight === 0) return false;
      map.scrollTop += pairReveal(map.getBoundingClientRect(), chip(after.id), chip(before.id));
      return true;
    };
    if (reveal()) return;
    const stopObserving = observeResize(map, () => {
      if (reveal()) stopObserving();
    });
    return stopObserving;
  }, [before.id, after.id]);

  return (
    <aside data-pcs="rail" aria-label={gt`Chat`}>
      <Tip
        label={gt`Back to chat`}
        side="inline-end"
        trigger={
          <button
            type="button"
            data-pcs="back"
            aria-label={gt`Back to chat`}
            onClick={onBackToChat}
          />
        }
      >
        <PanelLeftOpenIcon aria-hidden />
      </Tip>
      <span data-pcs="rule" aria-hidden />
      <div
        ref={mapRef}
        data-pcs="map"
        role="toolbar"
        aria-orientation="vertical"
        aria-label={gt`Versions`}
        onKeyDown={(event) => roveFocus(event, "vertical")}
      >
        <div data-pcs="track">
          {chips.map(({ version, side, live }) => {
            const number = version.version;
            const described = [
              side === "before" ? beforeId : side === "after" ? afterId : null,
              live ? liveId : null,
            ].filter((id) => id !== null);
            const design = version.source && designName(gt, version.source);
            const from = names.designOf(version.runId);
            const jumps = hasTurn(version);
            const label = design
              ? jumps
                ? gt`Jump to turn for design ${{ name: design }}`
                : gt`Design ${{ name: design }}`
              : from === null
                ? gt`Jump to turn for Version ${{ number }}`
                : gt`Jump to turn for ${{ version: names.name(version) }}`;
            return (
              <Fragment key={version.id}>
                <span data-pcs="you" aria-hidden />
                <Tip
                  label={label}
                  side="inline-end"
                  trigger={
                    <button
                      type="button"
                      data-pcs="chip"
                      data-rove=""
                      data-chip={version.id}
                      data-side={side ?? undefined}
                      tabIndex={version.id === stop?.version.id ? 0 : -1}
                      aria-label={label}
                      aria-describedby={described.length > 0 ? described.join(" ") : undefined}
                      aria-disabled={jumps ? undefined : true}
                      onClick={() => {
                        if (jumps) onJump(version);
                      }}
                    />
                  }
                >
                  {design ?? gt`V${{ number }}`}
                  {live && <span data-pcs="live" aria-hidden />}
                </Tip>
              </Fragment>
            );
          })}
        </div>
      </div>
      <span id={beforeId} hidden>
        {gt`Before`}
      </span>
      <span id={afterId} hidden>
        {gt`After`}
      </span>
      <span id={liveId} hidden>
        {gt`Live`}
      </span>
    </aside>
  );
}

function SiteStamp({
  threadRef,
  version,
}: {
  threadRef: ScopedThreadRef;
  version: PreviewVersion;
}) {
  const image = usePreviewVersionImage(threadRef, version.id);
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null);
  const src = image.src !== null && image.src !== brokenSrc ? image.src : null;
  return (
    <span data-pcs="stamp" aria-hidden>
      {src !== null ? (
        <img
          src={src}
          alt=""
          decoding="async"
          draggable={false}
          onError={() => setBrokenSrc(src)}
        />
      ) : (
        <AppWindowIcon />
      )}
    </span>
  );
}

function ModeBar({
  mode,
  onMode,
  pinCount,
  canPin,
}: {
  mode: CompareMode;
  onMode: (mode: CompareMode) => void;
  pinCount: number;
  canPin: boolean;
}) {
  const gt = useGT();
  const countId = useId();
  const reasonId = useId();
  const pinOff = !canPin && mode !== "pin";
  const labels = { swipe: gt`Swipe`, sizes: gt`Sizes`, pin: gt`Pin` };
  const reason = gt`Notes can't be pinned right now`;
  return (
    <div
      data-pcs="modes"
      role="toolbar"
      aria-label={gt`Comparison mode`}
      onKeyDown={(event) => roveFocus(event, "horizontal")}
    >
      {MODES.map((value) => {
        const Icon = MODE_ICONS[value];
        const off = value === "pin" && pinOff;
        const counted = value === "pin" && pinCount > 0;
        const described = [counted ? countId : null, off ? reasonId : null].filter(
          (id) => id !== null,
        );
        return (
          <Tip
            key={value}
            label={off ? reason : labels[value]}
            side="bottom"
            trigger={
              <button
                type="button"
                data-pcs="mode"
                data-rove=""
                aria-pressed={value === mode}
                aria-disabled={off || undefined}
                aria-describedby={described.length > 0 ? described.join(" ") : undefined}
                tabIndex={value === mode ? 0 : -1}
                onClick={() => {
                  if (!off && value !== mode) onMode(value);
                }}
              />
            }
          >
            <Icon aria-hidden />
            <span data-pcs="text">{labels[value]}</span>
            {counted && (
              <span data-pcs="count" aria-hidden>
                {pinCount}
              </span>
            )}
          </Tip>
        );
      })}
      {pinCount > 0 && (
        <span id={countId} hidden>
          {gt`${plural(
            { count: pinCount },
            {
              one: part`${{ count: pinCount }} note on After`,
              other: part`${{ count: pinCount }} notes on After`,
            },
          )}`}
        </span>
      )}
      {pinOff && (
        <span id={reasonId} hidden>
          {reason}
        </span>
      )}
    </div>
  );
}

function popoverOpen(element: HTMLElement | null) {
  try {
    return element?.matches(":popover-open") ?? false;
  } catch {
    return false;
  }
}

/** Without anchor positioning the menu would sit centred in the window, so place it under its button. */
function placeWithoutAnchor(menu: HTMLElement, trigger: HTMLElement) {
  if (typeof CSS === "undefined" || CSS.supports("position-area", "block-end")) return;
  const button = trigger.getBoundingClientRect();
  const box = menu.getBoundingClientRect();
  const below = button.bottom + 6 + box.height <= window.innerHeight;
  menu.style.top = `${below ? button.bottom + 6 : Math.max(8, button.top - 6 - box.height)}px`;
  menu.style.left = `${Math.max(8, Math.min(button.right - box.width, window.innerWidth - box.width - 8))}px`;
}

/**
 * The screen size to compare at. A native popover opens in the top layer, above a modal dialog
 * that would leave a menu portaled to the page body inert.
 */
function DeviceMenu({
  mode,
  device,
  onDevice,
}: {
  mode: CompareMode;
  device: CompareDevice;
  onDevice: (device: CompareDevice) => void;
}) {
  const gt = useGT();
  const id = useId();
  const menuId = `${id}menu`;
  const hintId = `${id}hint`;
  const anchor = `--pcs-device-${id.replace(/[^\w-]/g, "")}`;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const enterOnOpen = useRef(false);
  const [open, setOpen] = useState(false);
  const names = {
    desktop: gt({ context: "screen size a page is shown at" })`Desktop`,
    tablet: gt({ context: "screen size a page is shown at" })`Tablet`,
    phone: gt({ context: "screen size a page is shown at" })`Phone`,
  };
  const hint = gt`Choose a screen size`;
  const sizes = mode === "sizes";
  const Icon = sizes ? MonitorSmartphoneIcon : DEVICE_ICONS[device];

  const items = () => [
    ...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? []),
  ];
  const focusChecked = () => {
    const list = items();
    (list.find((item) => item.getAttribute("aria-checked") === "true") ?? list[0])?.focus();
  };
  const close = () => {
    if (popoverOpen(menuRef.current)) menuRef.current?.hidePopover();
    triggerRef.current?.focus({ preventScroll: true });
  };

  return (
    <>
      <Tip
        label={hint}
        side="bottom"
        trigger={
          <button
            ref={triggerRef}
            type="button"
            data-pcs="device"
            popoverTarget={menuId}
            aria-haspopup="menu"
            aria-expanded={open}
            aria-describedby={hintId}
            style={{ anchorName: anchor }}
            onClick={(event) => {
              // Enter and Space click with no pointer: those opens move focus into the menu.
              enterOnOpen.current = event.detail === 0;
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape" && open) {
                event.preventDefault();
                event.stopPropagation();
                close();
                return;
              }
              if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
              event.preventDefault();
              if (open) {
                focusChecked();
                return;
              }
              enterOnOpen.current = true;
              menuRef.current?.showPopover();
            }}
          />
        }
      >
        <Icon aria-hidden />
        <span data-pcs="text">
          {sizes
            ? gt`${plural(
                { count: DEVICES.length },
                {
                  one: part`${{ count: DEVICES.length }} size`,
                  other: part`${{ count: DEVICES.length }} sizes`,
                },
              )}`
            : names[device]}
        </span>
        <ChevronDownIcon aria-hidden data-pcs="chevron" />
      </Tip>
      <span id={hintId} hidden>
        {hint}
      </span>
      <div
        ref={menuRef}
        id={menuId}
        popover="auto"
        data-pcs="menu"
        style={{ positionAnchor: anchor }}
        onToggle={(event) => {
          const opened = event.newState === "open";
          setOpen(opened);
          const menu = menuRef.current;
          const trigger = triggerRef.current;
          if (opened && menu && trigger) placeWithoutAnchor(menu, trigger);
          if (opened && enterOnOpen.current) focusChecked();
          enterOnOpen.current = false;
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close();
            return;
          }
          // Tab leaves the menu; focus goes back to the button first, so Tab moves on from there.
          if (event.key === "Tab") {
            menuRef.current?.hidePopover();
            return;
          }
          const list = items();
          const next = roveIndex(
            event.key,
            list.findIndex((item) => item === document.activeElement),
            list.length,
            "vertical",
          );
          if (next === null) return;
          event.preventDefault();
          list[next]?.focus();
        }}
      >
        <div role="menu" aria-label={gt`Screen size`} data-pcs="menu-list">
          {DEVICES.map((value) => {
            const ItemIcon = DEVICE_ICONS[value];
            return (
              <button
                key={value}
                type="button"
                role="menuitemradio"
                aria-checked={value === device}
                tabIndex={-1}
                data-pcs="item"
                onPointerMove={(event) => {
                  if (
                    event.pointerType === "mouse" &&
                    document.activeElement !== event.currentTarget
                  )
                    event.currentTarget.focus({ preventScroll: true });
                }}
                onClick={() => {
                  if (value !== device || sizes) onDevice(value);
                  close();
                }}
              >
                <ItemIcon aria-hidden />
                <span>{names[value]}</span>
                <CheckIcon aria-hidden data-pcs="check" />
              </button>
            );
          })}
        </div>
      </div>
    </>
  );
}
