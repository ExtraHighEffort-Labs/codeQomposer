import type { ModelSelection } from "@t3tools/contracts";
import { useGT, useLocale, useMessages } from "gt-react";
import {
  BanIcon,
  CheckIcon,
  CircleDotIcon,
  CircleIcon,
  MinusIcon,
  RefreshCwIcon,
  RouteIcon,
  SearchIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";

import { observeResize } from "~/lib/observeResize";
import { ProviderMark } from "../runs/RunArt";
import { AccountStamp } from "./AccountStamp";
import { useUsageConsole } from "./consoleView";
import {
  buildModelAlternatives,
  buildModelsMatrix,
  describeEffortChoice,
  findCellForSelection,
  findDefaultInspectCell,
  formatAccountPlanLabel,
  formatBillingFact,
  formatQuotaSummary,
  selectionsEquivalent,
  stageCellSelection,
  updateSelectionOption,
  type MatrixCellModel,
  type MatrixModelRow,
  type ModelAlternative,
} from "./UsageModels.logic";
import { UsageStage } from "./UsageStage";
import "./UsageModels.css";

const ROSE_ANGLES = Array.from({ length: 40 }, (_, index) => index * 9);
const ROSE_CARDINALS = [0, 90, 180, 270] as const;
const SEARCH_THRESHOLD = 6;

function CompassRose() {
  return (
    <svg
      width="100"
      height="100"
      viewBox="-50 -50 100 100"
      data-uc-models-rose=""
      fill="none"
      aria-hidden="true"
    >
      <g data-rose-ring="">
        <circle r="34" />
        <circle r="22" />
        <circle r="29" />
        <path d="M-42 0H42M0 -42V42M-19 -19L19 19M-19 19L19 -19" />
        {ROSE_ANGLES.map((angle, index) => (
          <path
            key={angle}
            d={index % 5 === 0 ? "M0 -33V-28" : "M0 -33V-31"}
            transform={`rotate(${angle})`}
          />
        ))}
        <g transform="rotate(28)">
          {ROSE_CARDINALS.map((angle, index) => (
            <g key={angle} transform={`rotate(${angle})`}>
              <path
                d="M0 -27L5 0L0 0Z"
                {...(index === 0 ? { "data-rose-north": "" } : { "data-rose-point": "" })}
              />
              <path d="M0 -27L-5 0L0 0Z" data-rose-shade="" />
            </g>
          ))}
          <circle r="3" data-rose-pin="" />
        </g>
      </g>
    </svg>
  );
}

function formatResetClock(isoDate: string, now: number, locale: string): string {
  const target = new Date(isoDate);
  if (!Number.isFinite(target.getTime())) return "";
  const nowDate = new Date(now);
  const sameDay =
    target.getFullYear() === nowDate.getFullYear() &&
    target.getMonth() === nowDate.getMonth() &&
    target.getDate() === nowDate.getDate();
  if (sameDay) {
    return new Intl.DateTimeFormat(locale, {
      hour: "numeric",
      minute: "2-digit",
    }).format(target);
  }
  const diffDays = Math.abs(target.getTime() - now) / 86_400_000;
  if (diffDays < 6.5) {
    return new Intl.DateTimeFormat(locale, {
      weekday: "short",
      hour: "numeric",
      minute: "2-digit",
    }).format(target);
  }
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(target);
}

function RouteConnector({
  label,
  fromIndex,
  toIndex,
  disabled,
  footerNote,
  scrollRef,
  colRefs,
  onStageRoute,
}: {
  readonly label: string;
  readonly fromIndex: number;
  readonly toIndex: number;
  readonly disabled: boolean;
  readonly footerNote: string | null;
  readonly scrollRef: React.RefObject<HTMLDivElement | null>;
  readonly colRefs: React.RefObject<Map<number, HTMLTableCellElement>>;
  readonly onStageRoute: () => void;
}) {
  const footerRef = useRef<HTMLDivElement | null>(null);
  const arrowId = useId();
  const [geometry, setGeometry] = useState<{
    readonly width: number;
    readonly fromX: number;
    readonly toX: number;
    readonly pillX: number;
  } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures live table column rects to align the SVG compatibility path
  useLayoutEffect(() => {
    const footer = footerRef.current;
    const scroller = scrollRef.current;
    if (!footer || !scroller) {
      setGeometry(null);
      return;
    }

    const measure = () => {
      const fromEl = colRefs.current.get(fromIndex);
      const toEl = colRefs.current.get(toIndex);
      if (!fromEl || !toEl) {
        setGeometry(null);
        return;
      }
      const footerRect = footer.getBoundingClientRect();
      const scrollRect = scroller.getBoundingClientRect();
      if (footerRect.width < 420) {
        setGeometry(null);
        return;
      }
      const fromRect = fromEl.getBoundingClientRect();
      const toRect = toEl.getBoundingClientRect();
      const fromCenter = fromRect.left + fromRect.width / 2;
      const toCenter = toRect.left + toRect.width / 2;
      const visibleLeft = scrollRect.left + 12;
      const visibleRight = scrollRect.right - 12;
      if (
        fromCenter < visibleLeft ||
        fromCenter > visibleRight ||
        toCenter < visibleLeft ||
        toCenter > visibleRight ||
        Math.abs(toCenter - fromCenter) < 90
      ) {
        setGeometry(null);
        return;
      }
      const fromX = fromCenter - footerRect.left;
      const toX = toCenter - footerRect.left;
      const rightReserve = footerNote ? 205 : 110;
      const maxPillX = Math.max(110, footerRect.width - rightReserve);
      const rawMid = (fromX + toX) / 2;
      const pillX = Math.min(Math.max(rawMid, 110), maxPillX);
      setGeometry({ width: footerRect.width, fromX, toX, pillX });
    };

    measure();
    const stopResize = observeResize([footer, scroller], () => measure());
    scroller.addEventListener("scroll", measure, { passive: true });
    return () => {
      stopResize();
      scroller.removeEventListener("scroll", measure);
    };
  }, [colRefs, footerNote, fromIndex, scrollRef, toIndex]);

  const path = geometry
    ? (() => {
        const dir = geometry.toX >= geometry.fromX ? 1 : -1;
        const turn = Math.min(36, Math.abs(geometry.toX - geometry.fromX) / 2);
        return `M ${geometry.fromX.toFixed(1)} 0 C ${geometry.fromX.toFixed(1)} 28 ${(geometry.fromX + dir * turn * 0.5).toFixed(1)} 33 ${(geometry.fromX + dir * turn).toFixed(1)} 33 H ${(geometry.toX - dir * turn).toFixed(1)} C ${(geometry.toX - dir * turn * 0.5).toFixed(1)} 33 ${geometry.toX.toFixed(1)} 28 ${geometry.toX.toFixed(1)} 5`;
      })()
    : null;

  return (
    <div ref={footerRef} data-uc-models-footer="">
      {geometry && path ? (
        <svg
          data-uc-models-route-svg=""
          width={geometry.width}
          height="46"
          viewBox={`0 0 ${geometry.width} 46`}
          aria-hidden="true"
        >
          <defs>
            <marker
              id={arrowId}
              viewBox="0 0 10 10"
              refX="7"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto"
            >
              <path d="M0 1L9 5L0 9Z" />
            </marker>
          </defs>
          <path d={path} markerEnd={`url(#${arrowId})`} />
        </svg>
      ) : null}
      <button
        type="button"
        data-uc-models-route-pill=""
        {...(geometry ? { "data-positioned": "" } : {})}
        style={geometry ? { left: `${geometry.pillX}px` } : undefined}
        disabled={disabled}
        onClick={onStageRoute}
      >
        <RouteIcon size={13} strokeWidth={2} aria-hidden="true" />
        <span>{label}</span>
      </button>
      {footerNote ? <span data-uc-models-gnote="">{footerNote}</span> : null}
    </div>
  );
}

function MatrixCell({
  row,
  cell,
  canSelect,
  onInspectRow,
  onStageCell,
  onStageEffort,
}: {
  readonly row: MatrixModelRow;
  readonly cell: MatrixCellModel;
  readonly canSelect: boolean;
  readonly onInspectRow: (rowKey: string) => void;
  readonly onStageCell: (cell: MatrixCellModel) => void;
  readonly onStageEffort: (
    cell: MatrixCellModel,
    descriptorId: string,
    value: string | boolean,
  ) => void;
}) {
  const gt = useGT();

  if (cell.status === "notOffered") {
    return (
      <td>
        <div data-uc-models-cell="notOffered">
          <span aria-label={gt`Not offered`}>
            <MinusIcon size={15} aria-hidden="true" />
          </span>
        </div>
      </td>
    );
  }

  const isHighlighted =
    cell.status === "selected" || cell.status === "staged" || cell.status === "current";
  const statusLabel = (() => {
    switch (cell.status) {
      case "selected":
        return gt`Selected`;
      case "staged":
        return gt`Staged`;
      case "current":
        return gt`Current`;
      case "compatible":
        return gt`Compatible`;
      case "route":
        return gt`Available here`;
      case "available":
        return gt`Available`;
      case "unavailable":
        return gt`Unavailable`;
    }
  })();

  const statusIcon = (() => {
    switch (cell.status) {
      case "selected":
      case "staged":
        return <CheckIcon size={14} strokeWidth={2.5} aria-hidden="true" />;
      case "compatible":
      case "current":
        return <CircleDotIcon size={13} strokeWidth={2} aria-hidden="true" />;
      case "unavailable":
        return <BanIcon size={13} strokeWidth={2} aria-hidden="true" />;
      case "available":
      case "route":
        return <CircleIcon size={12} strokeWidth={2} aria-hidden="true" />;
    }
  })();

  const canStage = cell.selectable && canSelect;
  const groupLabel = `${row.displayName} · ${cell.account.entry.displayName} · ${statusLabel}`;
  const reasoningSelect = cell.controls?.reasoningSelect ?? null;
  const reasoningOptions = cell.controls?.reasoningOptions ?? [];
  const reasoningBoolean = cell.controls?.reasoningBoolean ?? null;

  return (
    <td>
      <div data-uc-models-cell={cell.status} role="group" aria-label={groupLabel}>
        <button
          type="button"
          data-uc-models-cell-hit=""
          aria-pressed={cell.status === "selected" || cell.status === "staged"}
          aria-disabled={!canStage ? true : undefined}
          onClick={() => {
            onInspectRow(row.key);
            if (canStage) onStageCell(cell);
          }}
        >
          <span data-uc-models-cell-top="">
            {statusIcon}
            <span>{statusLabel}</span>
          </span>
          {cell.status === "unavailable" && cell.disabledReasonShort ? (
            <span data-uc-models-cell-note="">{cell.disabledReasonShort}</span>
          ) : null}
        </button>

        {cell.status !== "unavailable" && reasoningSelect && reasoningOptions.length > 0 ? (
          <div data-uc-models-pips="" role="group" aria-label={reasoningSelect.label}>
            {reasoningOptions.map((option) => {
              const active = isHighlighted && cell.controls?.currentEffortValue === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  data-uc-models-pip=""
                  {...(active ? { "data-on": "" } : {})}
                  aria-label={`${reasoningSelect.label}: ${option.label}`}
                  aria-pressed={active}
                  disabled={!canStage}
                  onClick={() => {
                    onInspectRow(row.key);
                    onStageEffort(cell, reasoningSelect.id, option.id);
                  }}
                >
                  {option.shortLabel}
                </button>
              );
            })}
          </div>
        ) : cell.status !== "unavailable" && reasoningBoolean ? (
          <span data-uc-models-cap-chip="">
            {cell.controls?.currentEffortValue === "on"
              ? gt`${{ label: reasoningBoolean.label }} On`
              : cell.controls?.currentEffortValue === "off"
                ? gt`${{ label: reasoningBoolean.label }} Off`
                : reasoningBoolean.label}
          </span>
        ) : null}
      </div>
    </td>
  );
}

function AlternativeButton({
  alternative,
  disabled,
  onSelect,
}: {
  readonly alternative: ModelAlternative;
  readonly disabled: boolean;
  readonly onSelect: (alternative: ModelAlternative) => void;
}) {
  return (
    <button
      type="button"
      data-uc-models-alt-card=""
      {...(alternative.isRoute ? { "data-route": "" } : {})}
      disabled={disabled}
      onClick={() => onSelect(alternative)}
    >
      <span data-uc-models-alt-text="">
        <strong>{alternative.modelName}</strong>
        <span>{alternative.detail}</span>
      </span>
      <span data-uc-models-pill="" {...(alternative.isRoute ? { "data-route": "" } : {})}>
        {alternative.account.entry.displayName}
      </span>
    </button>
  );
}

function UsageModelsContent() {
  const view = useUsageConsole();
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const [staged, setStaged] = useState<ModelSelection | null>(null);
  const [focusRowKey, setFocusRowKey] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [showLegacy, setShowLegacy] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const colRefs = useRef<Map<number, HTMLTableCellElement>>(new Map());

  const formatTime = (isoDate: string) => formatResetClock(isoDate, view.now, locale);
  const matrix = buildModelsMatrix(view, staged, focusRowKey, { formatTime, resolve: m });
  const hasPendingChange = staged !== null && !selectionsEquivalent(staged, view.selection);
  const effectiveSelection = staged ?? view.selection;

  const stagedMatch =
    findCellForSelection(matrix, effectiveSelection) ??
    findDefaultInspectCell(matrix, view.selection);
  const activeInspectRow = focusRowKey
    ? (matrix.rows.find((row) => row.key === focusRowKey) ?? null)
    : null;
  const inspectedMatch = (() => {
    if (hasPendingChange && stagedMatch) return stagedMatch;
    if (activeInspectRow) {
      const anchor = activeInspectRow.cells[matrix.anchorAccountIndex];
      if (anchor?.offered) return { row: activeInspectRow, cell: anchor };
      const firstSelectable = activeInspectRow.cells.find((cell) => cell.selectable);
      if (firstSelectable) return { row: activeInspectRow, cell: firstSelectable };
      const firstOffered = activeInspectRow.cells.find((cell) => cell.offered);
      if (firstOffered) return { row: activeInspectRow, cell: firstOffered };
    }
    return stagedMatch;
  })();

  const stagedSelection = stagedMatch?.cell.modelSlug
    ? effectiveSelection &&
      effectiveSelection.instanceId === stagedMatch.cell.account.entry.instanceId &&
      stagedMatch.cell.status !== "notOffered"
      ? effectiveSelection
      : stageCellSelection(
          effectiveSelection,
          view.selection,
          stagedMatch.cell.account.entry,
          stagedMatch.cell.modelSlug,
        )
    : null;

  const alternatives = buildModelAlternatives(
    matrix,
    stagedSelection,
    stagedMatch?.row.key ?? null,
    m,
  );
  const sideAlternatives = buildModelAlternatives(
    matrix,
    inspectedMatch?.cell.modelSlug
      ? {
          instanceId: inspectedMatch.cell.account.entry.instanceId,
          model: inspectedMatch.cell.modelSlug,
        }
      : stagedSelection,
    inspectedMatch?.row.key ?? null,
    m,
  );

  const normalizedQuery = search.trim().toLowerCase();
  const showToolbar = matrix.rows.length > SEARCH_THRESHOLD || matrix.legacyCount > 0;
  const visibleRows = matrix.rows.filter((row) => {
    if (normalizedQuery) {
      const matchesName = row.displayName.toLowerCase().includes(normalizedQuery);
      const matchesSub = row.subtitle.toLowerCase().includes(normalizedQuery);
      const matchesSlug = row.key.includes(normalizedQuery);
      if (!matchesName && !matchesSub && !matchesSlug) return false;
      return true;
    }
    if (row.isLegacyOnly && !showLegacy && !row.isAppliedRow && !row.isStagedRow) {
      return false;
    }
    return true;
  });

  const handleStageCell = (cell: MatrixCellModel) => {
    if (!view.canSelect || !cell.selectable || !cell.modelSlug) return;
    setApplyError(null);
    setStaged(
      stageCellSelection(effectiveSelection, view.selection, cell.account.entry, cell.modelSlug),
    );
  };

  const handleStageEffort = (
    cell: MatrixCellModel,
    descriptorId: string,
    value: string | boolean,
  ) => {
    if (!view.canSelect || !cell.selectable || !cell.modelSlug) return;
    setApplyError(null);
    const base = stageCellSelection(
      effectiveSelection,
      view.selection,
      cell.account.entry,
      cell.modelSlug,
    );
    setStaged(updateSelectionOption(cell.account.entry, base, descriptorId, value));
  };

  const handleStageAlternative = (alternative: ModelAlternative) => {
    if (!view.canSelect) return;
    setApplyError(null);
    setFocusRowKey(alternative.rowKey);
    setStaged(
      stageCellSelection(
        effectiveSelection,
        view.selection,
        alternative.account.entry,
        alternative.selection.model,
      ),
    );
  };

  const handleStageRoute = () => {
    const route = matrix.route;
    if (!route || !view.canSelect) return;
    setApplyError(null);
    setFocusRowKey(route.rowKey);
    setStaged(
      stageCellSelection(
        effectiveSelection,
        view.selection,
        route.toAccount.entry,
        route.modelSlug,
      ),
    );
  };

  const handleRevert = () => {
    setApplyError(null);
    setStaged(null);
  };

  const canApply =
    view.canSelect &&
    stagedMatch !== null &&
    stagedMatch.cell.selectable &&
    stagedSelection !== null &&
    !selectionsEquivalent(stagedSelection, view.selection);

  const handleApply = () => {
    if (!canApply || !stagedSelection) return;
    try {
      view.onApplyModel(stagedSelection);
      setApplyError(null);
      setStaged(null);
    } catch (error) {
      setApplyError(
        error instanceof Error && error.message.trim()
          ? error.message
          : gt`Could not apply this model selection.`,
      );
    }
  };

  const inspectedQuota = inspectedMatch
    ? formatQuotaSummary(inspectedMatch.cell.account, inspectedMatch.cell.quotaWindow, view.now, {
        formatTime,
        locale,
        resolve: m,
      })
    : null;

  const inspectedEyebrow = !inspectedMatch
    ? gt`Model details`
    : hasPendingChange && inspectedMatch === stagedMatch
      ? gt`Staged choice`
      : inspectedMatch.cell.status === "selected" || inspectedMatch.cell.status === "current"
        ? gt`Current model`
        : gt`Selected model`;

  const stagedControls = stagedMatch?.cell.controls ?? null;
  const stagedReasoningSelect = stagedControls?.reasoningSelect ?? null;
  const stagedReasoningOptions = stagedControls?.reasoningOptions ?? [];
  const stagedReasoningBoolean = stagedControls?.reasoningBoolean ?? null;
  const stagedContextSelect = stagedControls?.contextWindowSelect ?? null;
  const selectedReasoningChoice = stagedReasoningSelect
    ? (stagedReasoningOptions.find((opt) => opt.id === stagedControls?.currentEffortValue) ?? null)
    : null;
  const canEditStagedOptions =
    view.canSelect &&
    stagedMatch !== null &&
    stagedMatch.cell.selectable &&
    stagedSelection !== null;

  const stagedBadge = (() => {
    if (!stagedMatch) return null;
    if (!stagedMatch.cell.selectable) {
      return (
        <span data-uc-models-dock-badge="" data-tone="coral">
          {gt`unavailable`}
        </span>
      );
    }
    if (hasPendingChange) {
      return (
        <span data-uc-models-dock-badge="" data-tone="staged">
          {gt`staged`}
        </span>
      );
    }
    if (view.selection && stagedMatch.cell.status === "selected") {
      return <span data-uc-models-dock-badge="">{gt`selected`}</span>;
    }
    return null;
  })();

  const tableMinWidth = 150 + matrix.accounts.length * 148;
  const activeCountLabel =
    visibleRows.length === matrix.rows.length
      ? gt`${{ count: matrix.rows.length }} models`
      : gt`${{ shown: visibleRows.length }} of ${{ total: matrix.rows.length }} models`;

  const guide = (
    <span data-uc-models-guide="">
      <CheckIcon size={14} strokeWidth={2.2} aria-hidden="true" />
      <span>{gt`Selected`}</span>
      <b>·</b>
      <i data-uc-models-guide-ring="" aria-hidden="true" />
      <span>{gt`Available`}</span>
      <b>·</b>
      <MinusIcon size={14} data-uc-models-guide-minus="" aria-hidden="true" />
      <span>{gt`Not offered`}</span>
    </span>
  );

  const main = (
    <div data-uc-models-main="">
      <div data-uc-models-matrix="">
        {matrix.accounts.length === 0 ? (
          <div data-uc-models-empty="">
            <strong>{gt`No accounts connected`}</strong>
            <span>{gt`Connect an account to compare available models and effort levels.`}</span>
            <button
              type="button"
              data-uc-style="primary"
              disabled={!view.canAdd}
              onClick={() => view.onSettings("add")}
            >
              {gt`Add account`}
            </button>
          </div>
        ) : matrix.rows.length === 0 ? (
          <div data-uc-models-empty="">
            <strong>{gt`No models reported`}</strong>
            <span>
              {gt`These accounts have not listed any models yet. Refresh to check again.`}
            </span>
            <button
              type="button"
              data-uc-style="secondary"
              disabled={view.refreshing}
              onClick={view.onRefresh}
            >
              <RefreshCwIcon size={14} aria-hidden="true" />
              <span>{view.refreshing ? gt`Refreshing…` : gt`Refresh`}</span>
            </button>
          </div>
        ) : (
          <>
            {showToolbar ? (
              <div data-uc-models-toolbar="">
                <label data-uc-models-search="">
                  <SearchIcon size={13} data-uc-models-search-icon="" aria-hidden="true" />
                  <input
                    type="search"
                    data-uc-models-search-input=""
                    value={search}
                    placeholder={gt`Filter models`}
                    aria-label={gt`Filter models`}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                </label>
                {matrix.legacyCount > 0 ? (
                  <button
                    type="button"
                    data-uc-models-filter-btn=""
                    aria-pressed={showLegacy}
                    onClick={() => setShowLegacy((prev) => !prev)}
                  >
                    {showLegacy
                      ? gt`Hide legacy (${{ count: matrix.legacyCount }})`
                      : gt`Show legacy (${{ count: matrix.legacyCount }})`}
                  </button>
                ) : null}
                <span data-uc-models-count="">{activeCountLabel}</span>
              </div>
            ) : null}

            <div
              ref={scrollRef}
              data-uc-models-scroll=""
              role="region"
              aria-label={gt`Model availability by account`}
              tabIndex={0}
            >
              <table
                data-uc-models-table=""
                style={{
                  minWidth: matrix.accounts.length > 4 ? `${tableMinWidth}px` : "100%",
                }}
              >
                <thead>
                  <tr>
                    <th scope="col" data-uc-models-corner="">
                      {gt`Model`}
                    </th>
                    {matrix.accounts.map((account, index) => {
                      const state = matrix.accountStates[index]!;
                      const isActive = view.active?.entry.instanceId === account.entry.instanceId;
                      const isInspected =
                        view.selected?.entry.instanceId === account.entry.instanceId;
                      const subLabel = !state.selectable
                        ? (state.reasonShort ?? formatAccountPlanLabel(account, m))
                        : formatAccountPlanLabel(account, m);
                      return (
                        <th
                          key={account.entry.instanceId}
                          scope="col"
                          data-uc-models-acct-col=""
                          ref={(element) => {
                            if (element) {
                              colRefs.current.set(index, element);
                            } else {
                              colRefs.current.delete(index);
                            }
                          }}
                        >
                          <button
                            type="button"
                            data-uc-models-acct-btn=""
                            {...(isActive ? { "data-active": "" } : {})}
                            {...(isInspected ? { "data-inspected": "" } : {})}
                            {...(!state.selectable ? { "data-blocked": "" } : {})}
                            aria-pressed={isInspected}
                            onClick={() => view.onSelectAccount(account.entry.instanceId)}
                          >
                            <AccountStamp entry={account.entry} width={29} />
                            <span data-uc-models-acct-meta="">
                              <strong>{account.entry.displayName}</strong>
                              <span>{subLabel}</span>
                            </span>
                          </button>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.length === 0 ? (
                    <tr>
                      <td colSpan={matrix.accounts.length + 1}>
                        <div data-uc-models-empty="">
                          <span>{gt`No models match “${{ query: search.trim() }}”.`}</span>
                          <button
                            type="button"
                            data-uc-style="secondary"
                            onClick={() => setSearch("")}
                          >
                            {gt`Clear filter`}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    visibleRows.map((row) => {
                      const compact = visibleRows.length > 3;
                      return (
                        <tr
                          key={row.key}
                          data-uc-models-row=""
                          {...(compact ? { "data-compact": "" } : {})}
                          {...(row.isAppliedRow || row.isStagedRow
                            ? { "data-highlighted": "" }
                            : {})}
                        >
                          <th scope="row" data-uc-models-model-head="">
                            <button
                              type="button"
                              data-uc-models-model-btn=""
                              onClick={() => setFocusRowKey(row.key)}
                            >
                              <span data-uc-models-model-title="">
                                <span>{row.displayName}</span>
                                {row.isNew ? (
                                  <span data-uc-models-badge-new="">{gt`New`}</span>
                                ) : null}
                              </span>
                              {row.subtitle ? (
                                <span data-uc-models-model-sub="">{row.subtitle}</span>
                              ) : null}
                            </button>
                          </th>
                          {row.cells.map((cell) => (
                            <MatrixCell
                              key={cell.account.entry.instanceId}
                              row={row}
                              cell={cell}
                              canSelect={view.canSelect}
                              onInspectRow={setFocusRowKey}
                              onStageCell={handleStageCell}
                              onStageEffort={handleStageEffort}
                            />
                          ))}
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {matrix.route || matrix.footerNote ? (
              matrix.route ? (
                <RouteConnector
                  label={gt`Use ${{ model: matrix.route.modelName }} with ${{ account: matrix.route.toAccount.entry.displayName }}`}
                  fromIndex={matrix.route.fromIndex}
                  toIndex={matrix.route.toIndex}
                  disabled={!view.canSelect}
                  footerNote={matrix.footerNote}
                  scrollRef={scrollRef}
                  colRefs={colRefs}
                  onStageRoute={handleStageRoute}
                />
              ) : (
                <div data-uc-models-footer="">
                  <span data-uc-models-gnote="">{matrix.footerNote}</span>
                </div>
              )
            ) : null}
          </>
        )}
      </div>

      <aside data-uc-models-side="" aria-label={gt`Selected model details`}>
        <CompassRose />
        <span data-uc-models-eye="">{inspectedEyebrow}</span>
        {inspectedMatch ? (
          <>
            <div data-uc-models-sel-head="">
              <strong>{inspectedMatch.row.displayName}</strong>
              {!inspectedMatch.cell.selectable ? (
                <span data-uc-models-hi-pill="" data-tone="coral">
                  {gt`Unavailable`}
                </span>
              ) : inspectedMatch.cell.controls?.currentEffortLabel ? (
                <span data-uc-models-hi-pill="">
                  {inspectedMatch.cell.controls.currentEffortLabel}
                </span>
              ) : null}
            </div>
            <p data-uc-models-on-line="">
              <ProviderMark entry={inspectedMatch.cell.account.entry} size={16} />
              <span>
                {gt`on`} <strong>{inspectedMatch.cell.account.entry.displayName}</strong>
              </span>
              <span>· {formatAccountPlanLabel(inspectedMatch.cell.account, m)}</span>
            </p>
            {!inspectedMatch.cell.selectable && inspectedMatch.cell.disabledReasonDetail ? (
              <p data-uc-models-side-reason="">{inspectedMatch.cell.disabledReasonDetail}</p>
            ) : null}
            <dl data-uc-models-facts="">
              <div>
                <dt>{gt`Context window`}</dt>
                <dd>
                  {inspectedMatch.cell.context ? (
                    inspectedMatch.cell.context.detailLabel
                  ) : (
                    <span data-uc-models-tone="dim">{gt`Not reported`}</span>
                  )}
                </dd>
              </div>
              {inspectedQuota ? (
                <div>
                  <dt>{inspectedQuota.label}</dt>
                  <dd
                    {...(inspectedQuota.tone !== "default"
                      ? { "data-uc-models-tone": inspectedQuota.tone }
                      : {})}
                  >
                    {inspectedQuota.value}
                  </dd>
                </div>
              ) : null}
              <div>
                <dt>{gt`Billing`}</dt>
                <dd>{formatBillingFact(inspectedMatch.cell.account, m)}</dd>
              </div>
            </dl>
          </>
        ) : (
          <p data-uc-models-side-empty="">
            {gt`Select a model to inspect its limits and options.`}
          </p>
        )}

        <span data-uc-models-eye="">{gt`Other choices`}</span>
        {sideAlternatives.length > 0 ? (
          <div data-uc-models-alts="">
            {sideAlternatives.map((alternative) => (
              <AlternativeButton
                key={alternative.key}
                alternative={alternative}
                disabled={!view.canSelect}
                onSelect={handleStageAlternative}
              />
            ))}
          </div>
        ) : (
          <p data-uc-models-side-empty="">{gt`No other ready models are available.`}</p>
        )}
      </aside>
    </div>
  );

  const detail = (
    <div data-uc-models-detail="">
      {stagedMatch ? (
        <p data-uc-models-dock-sel="">
          <ProviderMark entry={stagedMatch.cell.account.entry} size={16} />
          <strong>{stagedMatch.row.displayName}</strong>
          {stagedControls?.currentEffortLabel ? (
            <>
              <i data-uc-models-dock-sep="" aria-hidden="true">
                ·
              </i>
              <strong>{stagedControls.currentEffortLabel}</strong>
            </>
          ) : null}
          {stagedBadge}
        </p>
      ) : (
        <p data-uc-models-dock-sel="">
          <span data-uc-models-tone="dim">{gt`No model selected`}</span>
        </p>
      )}

      <div data-uc-models-dock-rows="">
        {alternatives.map((alternative) => (
          <div key={alternative.key} data-uc-models-dock-row="">
            <span data-uc-models-dock-k="">
              <button
                type="button"
                data-uc-models-dock-k-btn=""
                disabled={!view.canSelect}
                onClick={() => handleStageAlternative(alternative)}
              >
                {alternative.modelName}
              </button>
            </span>
            <span data-uc-models-dock-v="">
              {alternative.sameWindow ? (
                gt`Available on the same plan and window.`
              ) : alternative.sameAccount ? (
                gt`Available on ${{ account: alternative.account.entry.displayName }}.`
              ) : (
                <>
                  <span>{gt`Available through`}</span>
                  <ProviderMark entry={alternative.account.entry} size={13} />
                  <strong>{alternative.account.entry.displayName}</strong>
                </>
              )}
            </span>
          </div>
        ))}
        <div data-uc-models-dock-row="">
          <span data-uc-models-dock-k="">
            {view.modelBlockReason ? gt`Model access` : gt`Starts`}
          </span>
          <span data-uc-models-dock-v="">
            <span>
              {view.modelBlockReason ??
                (hasPendingChange
                  ? gt`After you click Use for next message. Your draft stays intact.`
                  : gt`On your next message. Your draft stays intact.`)}
            </span>
            {hasPendingChange ? (
              <button type="button" data-uc-models-revert-btn="" onClick={handleRevert}>
                {gt`Revert`}
              </button>
            ) : null}
          </span>
        </div>
      </div>

      {applyError ? (
        <p role="alert" data-uc-models-apply-error="">
          {applyError}
        </p>
      ) : null}
    </div>
  );

  const actions = (
    <div data-uc-models-actions="">
      {stagedReasoningSelect && stagedReasoningOptions.length > 0 ? (
        <>
          <div
            data-uc-models-seg=""
            {...(stagedReasoningOptions.length > 4 ? { "data-many": "" } : {})}
            style={
              {
                "--ucm-seg-cols": Math.max(1, stagedReasoningOptions.length),
              } as React.CSSProperties
            }
            role="group"
            aria-label={stagedReasoningSelect.label}
          >
            {stagedReasoningOptions.map((option) => {
              const pressed = stagedControls?.currentEffortValue === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={pressed}
                  disabled={!canEditStagedOptions}
                  onClick={() => {
                    if (!stagedSelection || !stagedMatch) return;
                    setApplyError(null);
                    setStaged(
                      updateSelectionOption(
                        stagedMatch.cell.account.entry,
                        stagedSelection,
                        stagedReasoningSelect.id,
                        option.id,
                      ),
                    );
                  }}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
          <p data-uc-models-hint="">
            {selectedReasoningChoice ? (
              <>
                <strong>{selectedReasoningChoice.label}</strong>{" "}
                {describeEffortChoice(stagedReasoningSelect.label, selectedReasoningChoice, m)}
              </>
            ) : (
              gt`Choose a level for ${{ control: stagedReasoningSelect.label }}.`
            )}
          </p>
        </>
      ) : stagedReasoningBoolean ? (
        <>
          <div
            data-uc-models-seg=""
            style={{ "--ucm-seg-cols": 2 } as React.CSSProperties}
            role="group"
            aria-label={stagedReasoningBoolean.label}
          >
            <button
              type="button"
              aria-pressed={stagedControls?.currentEffortValue === "off"}
              disabled={!canEditStagedOptions}
              onClick={() => {
                if (!stagedSelection || !stagedMatch) return;
                setApplyError(null);
                setStaged(
                  updateSelectionOption(
                    stagedMatch.cell.account.entry,
                    stagedSelection,
                    stagedReasoningBoolean.id,
                    false,
                  ),
                );
              }}
            >
              {gt`Off`}
            </button>
            <button
              type="button"
              aria-pressed={stagedControls?.currentEffortValue === "on"}
              disabled={!canEditStagedOptions}
              onClick={() => {
                if (!stagedSelection || !stagedMatch) return;
                setApplyError(null);
                setStaged(
                  updateSelectionOption(
                    stagedMatch.cell.account.entry,
                    stagedSelection,
                    stagedReasoningBoolean.id,
                    true,
                  ),
                );
              }}
            >
              {gt`On`}
            </button>
          </div>
          <p data-uc-models-hint="">
            {stagedReasoningBoolean.description ??
              gt`Turn ${{ control: stagedReasoningBoolean.label.toLowerCase() }} on or off for this model.`}
          </p>
        </>
      ) : (
        <p data-uc-models-hint="">
          {stagedMatch
            ? gt`This model does not expose an effort control.`
            : gt`Select a ready model to adjust its options.`}
        </p>
      )}

      {stagedContextSelect && stagedContextSelect.options.length > 1 ? (
        <div data-uc-models-ctx-row="">
          <span>{stagedContextSelect.label}</span>
          <div data-uc-models-ctx-pills="" role="group" aria-label={stagedContextSelect.label}>
            {stagedContextSelect.options.map((option) => {
              const pressed = stagedControls?.currentContextLabel === option.label;
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={pressed}
                  disabled={!canEditStagedOptions}
                  onClick={() => {
                    if (!stagedSelection || !stagedMatch) return;
                    setApplyError(null);
                    setStaged(
                      updateSelectionOption(
                        stagedMatch.cell.account.entry,
                        stagedSelection,
                        stagedContextSelect.id,
                        option.id,
                      ),
                    );
                  }}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      <button
        type="button"
        data-uc-style="primary"
        data-uc-models-apply=""
        disabled={!canApply}
        onClick={handleApply}
      >
        {stagedMatch && !stagedMatch.cell.selectable ? (
          <span>{gt`Unavailable`}</span>
        ) : (
          <>
            <CheckIcon size={15} strokeWidth={2.2} aria-hidden="true" />
            <span>
              {view.selection &&
              stagedSelection &&
              selectionsEquivalent(stagedSelection, view.selection)
                ? gt`Selected for next message`
                : gt`Use for next message`}
            </span>
          </>
        )}
      </button>

      <button
        type="button"
        data-uc-style="link"
        data-uc-models-settings=""
        onClick={() => view.onSettings("providers")}
      >
        <SlidersHorizontalIcon size={14} aria-hidden="true" />
        <span>{gt`Model settings`}</span>
      </button>
    </div>
  );

  const actionEnd = stagedMatch
    ? `${stagedMatch.row.displayName} · ${stagedMatch.cell.account.entry.displayName}`
    : undefined;

  return (
    <UsageStage
      title={gt`Models`}
      subtitle={gt`Choose a model and effort for your next message`}
      tools={guide}
      main={main}
      detailTitle={gt`Next message`}
      detailEnd={stagedMatch?.cell.account.entry.displayName}
      detail={detail}
      actionTitle={stagedReasoningSelect?.label ?? stagedReasoningBoolean?.label ?? gt`Effort`}
      actionEnd={actionEnd}
      actions={actions}
    />
  );
}

export function UsageModels() {
  const view = useUsageConsole();
  const scopeKey = view.threadRef
    ? `${view.threadRef.environmentId}:${view.threadRef.threadId}`
    : view.environmentId;
  return <UsageModelsContent key={scopeKey} />;
}
