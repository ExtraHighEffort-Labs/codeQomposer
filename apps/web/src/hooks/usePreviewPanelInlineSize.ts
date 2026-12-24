import { useState } from "react";

import {
  type ResizableWidthHandlers,
  paneSeparatorProps,
  useResizableWidth,
} from "./useResizableWidth";
import { useRightPanelSheetLayout } from "./useRightPanelSheetLayout";
import { observeResize } from "../lib/observeResize";
import { CHAT_COLUMN_MIN_WIDTH, PREVIEW_PANEL_MIN_WIDTH } from "../rightPanelLayout";

export interface PreviewPanelInlineSize {
  readonly width: number;
  readonly handlers: ResizableWidthHandlers;
  readonly separatorProps: ReturnType<typeof paneSeparatorProps>;
  readonly resetWidth: () => void;
  /** Ref-callback body for the panel host: measures the row the panel shares. */
  readonly observeRow: (host: HTMLElement) => () => void;
}

const PREVIEW_PANEL_WIDTH_STORAGE_KEY = "t3code:preview-panel-width";
const PREVIEW_PANEL_MAX_WIDTH_FRACTION = 0.7;
const PREVIEW_PANEL_DEFAULT_WIDTH = 540;

export function useWorkspacePanelLayout() {
  const phone = useRightPanelSheetLayout();
  const [workspaceLayoutElement, setRow] = useState<HTMLDivElement | null>(null);
  const [narrow, setNarrow] = useState(false);
  // Reading clientWidth in every React snapshot forces layout during unrelated chat updates.
  const observeWorkspace = (row: HTMLDivElement) => {
    const measure = () => {
      // A fullscreen video grows the row to the screen, and a layout switch would end fullscreen.
      if (row.ownerDocument.fullscreenElement) return;
      setNarrow(row.clientWidth < CHAT_COLUMN_MIN_WIDTH + PREVIEW_PANEL_MIN_WIDTH);
    };
    setRow(row);
    measure();
    const stop = observeResize(row, measure);
    return () => {
      stop();
      setRow(null);
    };
  };
  return {
    workspaceLayoutElement,
    observeWorkspace,
    prefersPanelSheet: phone || (workspaceLayoutElement !== null && narrow),
  };
}

export function usePreviewPanelInlineSize(
  options: {
    readonly enabled?: boolean | undefined;
    readonly widthStorageKey?: string | undefined;
    readonly defaultWidth?: number | undefined;
    readonly defaultFraction?: number;
    readonly container?: HTMLElement | null | undefined;
  } = {},
): PreviewPanelInlineSize {
  const enabled = options.enabled ?? true;
  const container = options.container;
  const [bounds, setBounds] = useState(() => {
    const viewport = typeof window === "undefined" ? 1280 : window.innerWidth;
    return { maxWidth: getPreviewPanelMaxWidth(viewport), rowWidth: viewport };
  });
  const { width, handlers, setWidth, resetWidth } = useResizableWidth({
    storageKey: options.widthStorageKey ?? PREVIEW_PANEL_WIDTH_STORAGE_KEY,
    defaultWidth: options.defaultFraction
      ? Math.round(bounds.rowWidth * options.defaultFraction)
      : (options.defaultWidth ?? PREVIEW_PANEL_DEFAULT_WIDTH),
    minWidth: PREVIEW_PANEL_MIN_WIDTH,
    maxWidth: bounds.maxWidth,
    edge: "left",
  });
  const observeRow = (host: HTMLElement) => {
    const row = container ?? (enabled ? host.parentElement : null) ?? null;
    // The panel's own window: a thread pop-out has its own width.
    const view = host.ownerDocument.defaultView ?? window;
    // Only the derived cap and share are stored: the row resizes every frame of a sidebar
    // drag, but unchanged bounds skip re-rendering the owner.
    let rowWidth: number | undefined;
    const updateBounds = () => {
      const viewport = view.innerWidth;
      const maxWidth = getPreviewPanelMaxWidth(viewport, rowWidth);
      const sharedWidth = options.defaultFraction ? (rowWidth ?? viewport) : 0;
      setBounds((current) =>
        current.maxWidth === maxWidth && current.rowWidth === sharedWidth
          ? current
          : { maxWidth, rowWidth: sharedWidth },
      );
    };
    let frame = 0;
    const onResize = () => {
      if (frame !== 0) return;
      frame = view.requestAnimationFrame(() => {
        frame = 0;
        updateBounds();
      });
    };
    view.addEventListener("resize", onResize);
    // The first observation is flushed before paint, so the width is clamped without an
    // over-wide flash and without forcing layout from the ref callback (a row clientWidth read).
    let stopObserving: (() => void) | undefined;
    if (row) {
      stopObserving = observeResize(row, (entries) => {
        const entry = entries.at(-1);
        if (!entry) return;
        rowWidth = entry.contentRect.width;
        updateBounds();
      });
    } else {
      updateBounds();
    }
    return () => {
      view.removeEventListener("resize", onResize);
      if (frame !== 0) view.cancelAnimationFrame(frame);
      stopObserving?.();
    };
  };
  return {
    width,
    handlers,
    observeRow,
    resetWidth,
    separatorProps: paneSeparatorProps({
      width,
      minWidth: PREVIEW_PANEL_MIN_WIDTH,
      maxWidth: bounds.maxWidth,
      edge: "left",
      setWidth,
      resetWidth,
    }),
  };
}

export function getPreviewPanelMaxWidth(viewportWidth: number, containerWidth?: number): number {
  const fractionCap = Math.floor(viewportWidth * PREVIEW_PANEL_MAX_WIDTH_FRACTION);
  const containerCap =
    containerWidth === undefined ? Infinity : Math.floor(containerWidth) - CHAT_COLUMN_MIN_WIDTH;
  // Keep max >= min; an inverted clamp would overwrite the saved width on drag end.
  return Math.max(PREVIEW_PANEL_MIN_WIDTH, Math.min(fractionCap, containerCap));
}
