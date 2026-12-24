import { type ThreadId, type PreviewVersion } from "@t3tools/contracts";
import { PREVIEW_VIEWPORT_PRESETS } from "@t3tools/shared/previewViewport";
import { useGT } from "gt-react";
import {
  CheckIcon,
  Columns2Icon,
  SquareIcon,
  GlobeIcon,
  CombineIcon,
  ImageIcon,
  Link2Icon,
  SquareSplitHorizontalIcon,
  ChevronsLeftRightIcon,
  Unlink2Icon,
} from "lucide-react";
import { useRef, useState } from "react";
import type { ServerBrowserHandle } from "~/browser/ServerBrowserSurface";
import { randomUUID } from "~/lib/utils";
import { framesAligned } from "../preview/CompareSizes.logic";
import { usePreviewVersionImage } from "../preview/usePreviewVersions";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { agentBesideModel, resultName } from "./modelComparison.logic";
import { ModelLivePane } from "./ModelLivePreview";
import type { LivePageSize } from "./ModelLivePreview.logic";
import type { ComparisonRow, ComparisonPin } from "./modelComparisonTypes";
import { comparisonPartner, pinMatches, pinPosition } from "./ModelComparisonPreview.logic";
import "./ModelComparisonPreview.css";

interface Props {
  rows: readonly ComparisonRow[];
  active: ThreadId;
  picked: ThreadId | null;
  combining: boolean;
  pins: readonly ComparisonPin[];
  selectedPin: string | null;
  onActive: (id: ThreadId) => void;
  onPick: (id: ThreadId | null) => void;
  onOpen: (id: ThreadId, destination: "chat" | "changes" | "preview") => void;
  onCombine: () => void;
  onPin: (pin: ComparisonPin) => void;
  onSelectPin: (id: string) => void;
}

function dimensions(version: PreviewVersion) {
  return `${version.width} × ${version.height}`;
}

function PinLayer({ version, options }: { version: PreviewVersion; options: Props }) {
  const gt = useGT();
  const [cursor, setCursor] = useState({ x: 0.5, y: 0.5 });
  return (
    <>
      <button
        type="button"
        data-model-place=""
        aria-label={gt`Use arrow keys to move the pin and Enter to place it`}
        onKeyDown={(event) => {
          const step = event.shiftKey ? 0.1 : 0.01;
          const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
          const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
          if (dx || dy) {
            event.preventDefault();
            setCursor(({ x, y }) => ({
              x: Math.min(1, Math.max(0, x + dx)),
              y: Math.min(1, Math.max(0, y + dy)),
            }));
          }
        }}
        onClick={(event) => {
          const point =
            event.detail === 0
              ? cursor
              : pinPosition(
                  event.currentTarget.getBoundingClientRect(),
                  event.clientX,
                  event.clientY,
                );
          if (point)
            options.onPin({
              id: randomUUID(),
              threadId: version.threadId,
              versionId: version.id,
              version: version.version,
              frameId: version.id,
              width: version.width,
              height: version.height,
              ...point,
              note: "",
            });
        }}
      >
        <span className="sr-only" aria-live="polite">
          {gt`Horizontal ${{ x: Math.round(cursor.x * 100) }}%, vertical ${{ y: Math.round(cursor.y * 100) }}%`}
        </span>
        <span style={{ left: cursor.x * 100 + "%", top: cursor.y * 100 + "%" }} aria-hidden>
          +
        </span>
      </button>
      {options.pins.map((pin, i) =>
        pinMatches(pin, version) ? (
          <button
            key={pin.id}
            type="button"
            data-model-pin={pin.id}
            aria-pressed={options.selectedPin === pin.id}
            aria-label={gt`Pin ${{ number: i + 1 }} · ${{ note: pin.note }}`}
            style={{ left: pin.x * 100 + "%", top: pin.y * 100 + "%" }}
            onClick={() => options.onSelectPin(pin.id)}
          >
            {i + 1}
          </button>
        ) : null,
      )}
    </>
  );
}

function Frame({ row, options }: { row: ComparisonRow; options: Props }) {
  const gt = useGT();
  const version = row.version;
  const image = usePreviewVersionImage(row.ref, version?.id ?? null);
  const [broken, setBroken] = useState(false);
  const [ready, setReady] = useState(false);
  if (!version || !image.src || broken)
    return (
      <div data-model-empty="">
        <strong>{row.label}</strong>
        {!version
          ? gt`No saved preview yet`
          : image.loading
            ? gt`Loading preview…`
            : gt`Preview unavailable`}
        {version && !image.loading && (
          <button
            type="button"
            onClick={() => {
              setBroken(false);
              image.retry();
            }}
          >
            {gt`Retry`}
          </button>
        )}
        <button type="button" onClick={() => options.onOpen(row.run.threadId, "preview")}>
          {gt`Open preview`}
        </button>
      </div>
    );
  return (
    <div
      data-model-frame=""
      style={{
        width: `min(100cqw, ${(100 * version.width) / version.height}cqh)`,
        aspectRatio: `${version.width} / ${version.height}`,
      }}
    >
      <img
        src={image.src}
        alt={gt`${{ name: row.label }} preview · v${{ version: version.version }}`}
        draggable={false}
        onLoad={() => setReady(true)}
        onError={() => setBroken(true)}
      />
      {ready && options.combining && <PinLayer version={version} options={options} />}
    </div>
  );
}

function revealActive(element: HTMLButtonElement | null) {
  element?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/** What the person chose to look at. It outlives a review, which takes the preview's place. */
export interface PreviewLayout {
  readonly mode: "single" | "split" | "slider";
  readonly view: "live" | "snapshot";
  readonly size: LivePageSize;
  readonly sync: boolean;
}

export const DEFAULT_PREVIEW_LAYOUT: PreviewLayout = {
  mode: "single",
  view: "live",
  size: "saved",
  sync: true,
};

function PageSizeSelect({
  size,
  onSize,
}: {
  size: LivePageSize;
  onSize: (size: LivePageSize) => void;
}) {
  const gt = useGT();
  const groups = [
    ["Phone", gt`Phone`],
    ["Tablet", gt`Tablet`],
    ["Desktop", gt`Desktop`],
  ] as const;
  return (
    <select
      aria-label={gt`Page size`}
      value={size}
      onChange={(event) => {
        const { value } = event.target;
        const preset = PREVIEW_VIEWPORT_PRESETS.find(({ id }) => id === value);
        onSize(preset ? preset.id : value === "fit" ? "fit" : "saved");
      }}
    >
      <option value="saved">{gt`Saved size`}</option>
      <option value="fit">{gt`Fit to pane`}</option>
      {groups.map(([category, label]) => {
        const presets = PREVIEW_VIEWPORT_PRESETS.filter((preset) => preset.category === category);
        return presets.length > 0 ? (
          <optgroup key={category} label={label}>
            {presets.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.label} · {preset.detail}
              </option>
            ))}
          </optgroup>
        ) : null;
      })}
    </select>
  );
}

export function ModelComparisonPreview(
  options: Props & { layout: PreviewLayout; onLayout: (layout: PreviewLayout) => void },
) {
  const gt = useGT();
  const { rows, active, picked, combining, onActive, onPick, onOpen, onCombine } = options;
  const { layout, onLayout } = options;
  const { mode, size, sync } = layout;
  const [partner, setPartner] = useState<ThreadId | null>(null);
  const [divider, setDivider] = useState(60);
  const first = useRef<ServerBrowserHandle>(null);
  const second = useRef<ServerBrowserHandle>(null);
  const current = rows.find((row) => row.run.threadId === active) ?? rows[0];
  if (!current) return null;
  const id = current.run.threadId;
  const otherId = comparisonPartner(
    rows.map((row) => row.run.threadId),
    id,
    partner,
  );
  const other = rows.find((row) => row.run.threadId === otherId);
  const pair = other && mode !== "single" && !combining ? other : null;
  const shown = pair ? [current, pair] : [current];
  const slider =
    mode === "slider" && pair && framesAligned(current.version, pair.version, "current");
  // Slider and pins need both pages frozen at one size and scroll position.
  const live = layout.view === "live" && !combining && !(pair && mode === "slider");
  // One size for both pages, whichever of the two is active.
  const saved = rows.find((row) => shown.includes(row) && row.version)?.version;
  const version = current.version;
  const branch = version?.branch ?? current.shell?.branch;
  const modes = [
    ["single", gt`Single`, SquareIcon],
    ["split", gt`Split`, Columns2Icon],
    ["slider", gt`Slider`, SquareSplitHorizontalIcon],
  ] as const;
  const views = [
    ["live", gt`Live`, GlobeIcon],
    ["snapshot", gt`Snapshot`, ImageIcon],
  ] as const;
  return (
    <section data-model-panel="" aria-label={gt`Model previews`}>
      <div data-model-tools="">
        <div data-model-switch="" role="group" aria-label={gt`Shown result`}>
          {rows.map((row, i) => {
            const key = row.run.threadId;
            const agent = agentBesideModel(row.agent, row.model);
            return (
              <button
                type="button"
                key={key}
                ref={id === key ? revealActive : undefined}
                aria-label={picked === key ? gt`${{ name: row.label }} · Picked` : row.label}
                aria-pressed={id === key}
                onClick={() => {
                  if (key === otherId) setPartner(id);
                  onActive(key);
                }}
              >
                {row.entry && (
                  <ProviderInstanceIcon
                    driverKind={row.entry.driverKind}
                    displayName={row.agent}
                    accentColor={row.entry.accentColor}
                    acpRegistryAgentId={row.entry.acpRegistryAgentId}
                    acpRegistryIconUrl={row.entry.acpRegistryIconUrl}
                    className="size-3.5"
                  />
                )}
                {agent && <b>{agent}</b>}
                <span>{row.model}</span>
                {picked === key && <CheckIcon aria-hidden />}
                {i < 9 && <kbd aria-hidden>{i + 1}</kbd>}
              </button>
            );
          })}
        </div>
        {pair && rows.length > 2 && (
          <select
            aria-label={gt`Compare with`}
            value={pair.run.threadId}
            onChange={(event) => {
              const row = rows.find((item) => item.run.threadId === event.target.value);
              if (row) setPartner(row.run.threadId);
            }}
          >
            {rows.map(
              (row, index) =>
                row.run.threadId !== id && (
                  <option key={row.run.threadId} value={row.run.threadId}>
                    {index + 1} · {row.label}
                  </option>
                ),
            )}
          </select>
        )}
        {live && saved && (
          <PageSizeSelect size={size} onSize={(next) => onLayout({ ...layout, size: next })} />
        )}
        {live && pair && (
          <button
            type="button"
            aria-pressed={sync}
            onClick={() => onLayout({ ...layout, sync: !sync })}
          >
            {sync ? <Link2Icon aria-hidden /> : <Unlink2Icon aria-hidden />}
            {gt`Sync scroll`}
          </button>
        )}
        {!combining && (
          <>
            <div data-model-modes="" role="group" aria-label={gt`Page view`}>
              {views.map(([value, label, Icon]) => (
                <button
                  type="button"
                  key={value}
                  aria-pressed={value === (live ? "live" : "snapshot")}
                  onClick={() =>
                    onLayout({
                      ...layout,
                      view: value,
                      mode: value === "live" && mode === "slider" ? "split" : mode,
                    })
                  }
                >
                  <Icon aria-hidden />
                  {label}
                </button>
              ))}
            </div>
            <div data-model-modes="" role="group" aria-label={gt`Layout`}>
              {modes.map(([value, label, Icon]) => (
                <button
                  type="button"
                  key={value}
                  disabled={value !== "single" && !other}
                  aria-pressed={value === (pair ? mode : "single")}
                  onClick={() => onLayout({ ...layout, mode: value })}
                >
                  <Icon aria-hidden />
                  {label}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
      {pair && mode === "slider" && !slider && (
        <div role="status">
          {gt`Slider needs matching viewport sizes and scroll positions. Showing Split.`}
        </div>
      )}
      <div data-model-stage="" data-slider={slider || undefined}>
        {shown.map((row, index) => {
          const picture = (
            <>
              {!slider && !combining && row.version && (
                <div data-model-head="">
                  {pair && <strong>{row.label}</strong>}
                  <span data-model-state="still">
                    <ImageIcon aria-hidden />
                    {gt`Saved picture · v${{ version: row.version.version }}`}
                  </span>
                  <span data-model-dimensions="">{dimensions(row.version)}</span>
                </div>
              )}
              <div data-model-cell="">
                <Frame row={row} options={options} />
              </div>
            </>
          );
          const surface = index === 0 ? first : second;
          return (
            <section
              key={JSON.stringify([row.run.threadId, row.version?.id])}
              data-model-pane=""
              aria-label={row.label}
              style={
                slider
                  ? {
                      clipPath:
                        index === 0 ? `inset(0 ${100 - divider}% 0 0)` : `inset(0 0 0 ${divider}%)`,
                    }
                  : undefined
              }
            >
              {live && saved ? (
                <ModelLivePane
                  row={row}
                  titled={pair !== null}
                  size={size}
                  saved={saved}
                  surface={surface}
                  peer={pair && sync ? (index === 0 ? second : first) : null}
                  picture={picture}
                  onOpenPreview={() => onOpen(row.run.threadId, "preview")}
                />
              ) : (
                picture
              )}
            </section>
          );
        })}
        {slider && (
          <>
            <span data-model-state="still">
              <ImageIcon aria-hidden />
              {gt`Saved pictures`}
              {current.version && <span>{dimensions(current.version)}</span>}
            </span>
            <div data-model-divider="" style={{ left: divider + "%" }}>
              <ChevronsLeftRightIcon />
            </div>
            <input
              type="range"
              min={0}
              max={100}
              value={divider}
              aria-label={gt`Comparison divider`}
              onChange={(event) => setDivider(event.target.valueAsNumber)}
            />
          </>
        )}
      </div>
      <div data-model-foot="">
        {pair ? (
          shown.map((row) => (
            <button
              type="button"
              key={row.run.threadId}
              onClick={() => onOpen(row.run.threadId, "preview")}
              aria-label={gt`Open preview for ${{ name: row.label }}`}
            >
              <GlobeIcon aria-hidden />
              <span>{row.label}</span>
              {picked === row.run.threadId && <CheckIcon aria-label={gt`Picked`} />}
            </button>
          ))
        ) : (
          <>
            <button
              type="button"
              aria-label={gt`Open preview for ${{ name: current.label }}`}
              onClick={() => onOpen(id, "preview")}
            >
              <GlobeIcon aria-hidden />
              <span>
                {version?.port ? `localhost:${version.port}` : gt`Open preview`}
                {branch && ` · ${branch}`}
              </span>
            </button>
            {combining ? (
              version && (
                <span>
                  {gt`Pin a spot on ${{ name: resultName(current, rows) }} · v${{ version: version.version }}`}
                </span>
              )
            ) : (
              <>
                <button type="button" onClick={onCombine}>
                  <CombineIcon aria-hidden />
                  {gt`Combine parts`}
                </button>
                <button
                  type="button"
                  data-model-pick=""
                  disabled={picked !== id && current.result?.status !== "completed"}
                  onClick={() => onPick(picked === id ? null : id)}
                >
                  <CheckIcon aria-hidden />
                  {picked === id ? gt`Unpick` : gt`Pick ${{ name: resultName(current, rows) }}`}
                </button>
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}
