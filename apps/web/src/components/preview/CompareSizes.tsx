import type { PreviewVersion, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  AnchorIcon,
  ChevronDownIcon,
  CircleCheckIcon,
  ImageOffIcon,
  Link2Icon,
  MonitorIcon,
  RotateCcwIcon,
  SmartphoneIcon,
  SquareSplitHorizontalIcon,
  TabletIcon,
} from "lucide-react";
import { useId, useState, type CSSProperties, type ReactNode } from "react";

import { CompareSwipe } from "./CompareSwipe";
import { COMPARE_DEVICES, sizeColumn, type SizeColumn } from "./CompareSizes.logic";
import type { CompareDevice, CompareRegion } from "./compareTypes";
import { useVersionNames } from "./versionNames";
import { usePreviewVersionImage } from "./usePreviewVersions";
import "./CompareSizes.css";

type Translate = ReturnType<typeof useGT>;

const REGIONS = ["current", "top", "footer"] as const satisfies readonly CompareRegion[];
const DEVICE_ICONS = { desktop: MonitorIcon, tablet: TabletIcon, phone: SmartphoneIcon };

function deviceName(gt: Translate, device: CompareDevice) {
  if (device === "desktop") return gt({ context: "device size to compare" })`Desktop`;
  return device === "tablet"
    ? gt({ context: "device size to compare" })`Tablet`
    : gt({ context: "device size to compare" })`Phone`;
}

function noteText(gt: Translate, column: SizeColumn) {
  if (column.issue === "before") return gt`After only`;
  if (column.issue === "after") return gt`Before only`;
  return column.issue === "both" ? gt`No capture` : null;
}

// Swipe explains a column without a divider itself; this names what a divider lines up.
function alignedText(gt: Translate, region: CompareRegion) {
  if (region === "footer") return gt`Sizes match, footers aligned`;
  return region === "top" ? gt`Sizes match, tops aligned` : gt`Same size and scroll`;
}

// Swipe sets its notice under a lone or mismatched still, so that column keeps room below it;
// with no still at all the notice takes the still's place.
const noteRoom = (column: SizeColumn) => (column.issue === null || column.issue === "both" ? 0 : 1);

/**
 * Desktop, tablet and phone side by side, each with its own Before and After stills on one shared
 * divider, lined up on a real region of the page. Opening a device shows it in Swipe. Fills its
 * nearest positioned ancestor.
 */
export function CompareSizes({
  threadRef,
  before,
  after,
  device,
  onDevice,
  region,
  onRegion,
  position,
  onPosition,
  matching,
  canMatch,
  onMatch,
}: {
  threadRef: ScopedThreadRef;
  before: PreviewVersion;
  after: PreviewVersion;
  device: CompareDevice;
  onDevice: (device: CompareDevice) => void;
  region: CompareRegion;
  onRegion: (region: CompareRegion) => void;
  position: number;
  onPosition: (value: number) => void;
  matching: CompareDevice | null;
  canMatch: (device: CompareDevice, region: CompareRegion) => boolean;
  onMatch: (device: CompareDevice, region: CompareRegion) => void;
}) {
  const gt = useGT();
  const alignedToId = useId();
  const [focusedDevice, setFocusedDevice] = useState<CompareDevice | null>(null);
  const columns = COMPARE_DEVICES.map((entry) => sizeColumn(before, after, entry, region));
  const scale = Object.fromEntries([
    ["--cs-sum", columns.reduce((sum, column) => sum + column.width, 0)],
    ...columns.flatMap((column, index) => [
      [`--cs-h${index + 1}`, column.height],
      [`--cs-n${index + 1}`, noteRoom(column)],
    ]),
  ]) as CSSProperties;
  return (
    <section
      data-compare-sizes=""
      aria-label={gt({ context: "compare mode with every device size" })`Sizes`}
      style={scale}
    >
      <div data-cs="bar">
        <label data-cs="region">
          <AnchorIcon aria-hidden />
          <span id={alignedToId}>{gt`Aligned to`}</span>
          <select
            data-cs="region-pick"
            aria-labelledby={alignedToId}
            value={region}
            onChange={(event) => {
              const next = REGIONS.find((entry) => entry === event.currentTarget.value);
              if (next) onRegion(next);
            }}
          >
            <option value="current">{gt({ context: "page region" })`Saved view`}</option>
            <option value="top">{gt({ context: "page region" })`Top`}</option>
            <option value="footer">{gt({ context: "page region" })`Footer`}</option>
          </select>
          <ChevronDownIcon aria-hidden data-cs="chevron" />
        </label>
        <p data-cs="sync">
          <Link2Icon aria-hidden />
          <span data-cs="sync-label">{gt`Divider synced`}</span>
          <span data-cs="percent">{gt`${{ percent: String(Math.round(position)) }}%`}</span>
        </p>
      </div>
      <div
        data-cs="stage"
        // On a narrow screen one device shows at a time: start at the one Swipe last showed.
        ref={(stage) => {
          if (!stage || stage.scrollWidth <= stage.clientWidth) return;
          const shown = stage.querySelector<HTMLElement>(`[data-device="${device}"]`);
          if (shown) {
            stage.scrollLeft = shown.offsetLeft + shown.offsetWidth / 2 - stage.clientWidth / 2;
          }
        }}
      >
        <div data-cs="row">
          {columns.map((column) => (
            <DeviceColumn
              key={column.device}
              threadRef={threadRef}
              column={column}
              region={region}
              versions={{ before, after }}
              selected={column.device === device}
              restoreFocus={focusedDevice === column.device}
              onFocus={() => setFocusedDevice(column.device)}
              position={position}
              onPosition={onPosition}
              matching={matching === column.device}
              onMatch={
                column.matchable && canMatch(column.device, region)
                  ? () => onMatch(column.device, region)
                  : undefined
              }
              onOpen={() => onDevice(column.device)}
            />
          ))}
        </div>
      </div>
    </section>
  );
}

function DeviceColumn({
  threadRef,
  column,
  region,
  versions,
  selected,
  restoreFocus,
  onFocus,
  position,
  onPosition,
  matching,
  onMatch,
  onOpen,
}: {
  threadRef: ScopedThreadRef;
  column: SizeColumn;
  region: CompareRegion;
  versions: Readonly<
    Record<"before" | "after", Pick<PreviewVersion, "version" | "source" | "runId">>
  >;
  selected: boolean;
  restoreFocus: boolean;
  onFocus: () => void;
  position: number;
  onPosition: (value: number) => void;
  matching: boolean;
  onMatch: (() => void) | undefined;
  onOpen: () => void;
}) {
  const gt = useGT();
  const names = useVersionNames();
  const nameId = useId();
  const statusId = useId();
  const problemId = useId();
  const beforeImage = usePreviewVersionImage(threadRef, column.before?.id ?? null);
  const afterImage = usePreviewVersionImage(threadRef, column.after?.id ?? null);
  const name = deviceName(gt, column.device);
  const note = noteText(gt, column);
  const Icon = DEVICE_ICONS[column.device];
  const sides = [
    { frame: column.before, image: beforeImage, version: versions.before },
    { frame: column.after, image: afterImage, version: versions.after },
  ];
  const [failed, alsoFailed] = sides.filter(
    ({ frame, image }) => frame !== null && image.src === null && image.error !== null,
  );
  const waiting = sides.some(
    ({ frame, image }) => frame !== null && image.src === null && image.error === null,
  );

  let content: ReactNode;
  if (failed) {
    content = (
      <div data-cs="problem">
        <ImageOffIcon aria-hidden />
        <p>
          {names.special(failed.version) || (alsoFailed && names.special(alsoFailed.version))
            ? alsoFailed
              ? gt`Couldn't show ${{ before: names.name(failed.version) }} or ${{ after: names.name(alsoFailed.version) }}`
              : gt`Couldn't show ${{ version: names.name(failed.version) }}`
            : alsoFailed
              ? gt`Couldn't show Version ${{ before: String(failed.version.version) }} or Version ${{ after: String(alsoFailed.version.version) }}`
              : gt`Couldn't show Version ${{ number: String(failed.version.version) }}`}
        </p>
        <span id={problemId} hidden>
          {failed.image.error}
        </span>
        <button
          type="button"
          data-cs="retry"
          aria-describedby={problemId}
          onClick={() => {
            failed.image.retry();
            alsoFailed?.image.retry();
          }}
        >
          <RotateCcwIcon aria-hidden />
          {gt`Retry`}
        </button>
      </div>
    );
  } else if (waiting) {
    content = <p data-cs="wait">{gt`Loading…`}</p>;
  } else {
    content = (
      <CompareSwipe
        before={
          column.before && beforeImage.src ? { ...column.before, src: beforeImage.src } : null
        }
        after={column.after && afterImage.src ? { ...column.after, src: afterImage.src } : null}
        beforeVersion={versions.before.version}
        afterVersion={versions.after.version}
        beforeName={names.special(versions.before) ? names.tag(versions.before) : undefined}
        afterName={names.special(versions.after) ? names.tag(versions.after) : undefined}
        position={position}
        onPosition={onPosition}
        aligned={column.aligned}
        focus={restoreFocus}
        compact
        onMatch={onMatch}
        matching={matching}
      />
    );
  }

  return (
    <div
      data-cs="column"
      data-device={column.device}
      role="group"
      onFocusCapture={onFocus}
      aria-labelledby={nameId}
      style={
        {
          "--cs-w": column.width,
          "--cs-h": column.height,
          "--cs-n": noteRoom(column),
        } as CSSProperties
      }
    >
      <button
        type="button"
        data-cs="open"
        aria-current={selected ? "true" : undefined}
        aria-label={gt`Open ${{ device: name }} in Swipe`}
        aria-describedby={column.aligned ? statusId : undefined}
        onClick={onOpen}
      >
        <Icon aria-hidden data-cs="device" />
        <span id={nameId}>{name}</span>
        <span data-cs="px">{column.width}</span>
        {note && <span data-cs="note">{note}</span>}
        <SquareSplitHorizontalIcon aria-hidden data-cs="go" />
      </button>
      <div data-cs="frame" aria-busy={waiting || undefined}>
        {content}
      </div>
      {column.aligned && (
        <p data-cs="status" id={statusId}>
          <CircleCheckIcon aria-hidden />
          <span>{alignedText(gt, region)}</span>
        </p>
      )}
    </div>
  );
}
