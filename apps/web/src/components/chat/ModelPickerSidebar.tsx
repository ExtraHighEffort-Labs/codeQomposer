import { Toolbar } from "@base-ui/react/toolbar";
import {
  containsSignInAddress,
  type providerAccountLabel,
} from "@t3tools/client-runtime/state/provider-instance-display";
import { type ProviderInstanceId } from "@t3tools/contracts";
import { memo, type Dispatch, type SetStateAction, useLayoutEffect, useRef, useState } from "react";
import { msg, T, useMessages } from "gt-react";
import { CircleAlertIcon, StarIcon, PlusIcon } from "lucide-react";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { cn } from "~/lib/utils";
import type { MessageResolver } from "../../i18n/messages";
import type { GetProviderNotice } from "../roles/roleProtection.logic";
import {
  isProviderInstancePickerReady,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "../../providerInstances";

function describeUnavailableInstance(
  entry: ProviderInstanceEntry,
  label: string,
  resolve: MessageResolver,
): string {
  // An unavailable instance (a driver this build lacks or the policy leaves out) says why instead.
  if ((!entry.enabled && entry.isAvailable) || entry.status === "disabled") {
    return resolve(msg`${{ label }}: Disabled in settings.`);
  }
  if (entry.status === "ready" && entry.isAvailable) {
    return label;
  }
  const message = entry.snapshot.message?.trim();
  if (message && !containsSignInAddress(message)) {
    return resolve(
      entry.status === "error"
        ? msg`${{ label }}: Unavailable. ${{ message }}`
        : entry.status === "warning"
          ? msg`${{ label }}: Limited. ${{ message }}`
          : msg`${{ label }}: Not ready. ${{ message }}`,
    );
  }
  return resolve(
    entry.status === "error"
      ? msg`${{ label }}: Unavailable.`
      : entry.status === "warning"
        ? msg`${{ label }}: Limited.`
        : msg`${{ label }}: Not ready.`,
  );
}

const PICKER_TOOLTIP_SIDE = "left" as const;
const PICKER_TOOLTIP_SIDE_OFFSET = 8;
const RAIL_BUTTON_CLASS_NAME =
  "relative isolate flex w-full cursor-pointer aspect-square items-center justify-center rounded-md transition-colors hover:bg-foreground/10 focus-visible:bg-foreground/10 focus-visible:outline-none";

const ModelPickerSidebarItem = memo(function ModelPickerSidebarItem(props: {
  entry: ProviderInstanceEntry;
  account: ReturnType<typeof providerAccountLabel> | undefined;
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  badgeText: string | undefined;
  selected: boolean;
  hovered: boolean;
  disabledInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
  selectableUnavailableInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
  getDisabledInstanceTooltip: ((label: string) => string) | undefined;
  getProviderNotice: GetProviderNotice | undefined;
  messageResolver: MessageResolver;
  onSelectInstance: (instanceId: ProviderInstanceId | "favorites") => void;
  setHoveredInstanceId: Dispatch<SetStateAction<ProviderInstanceId | null>>;
}) {
  const isUnavailable = !isProviderInstancePickerReady(props.entry);
  const isContextDisabled = props.disabledInstanceIds?.has(props.entry.instanceId) ?? false;
  const unavailableSelectionIsReachable =
    props.selectableUnavailableInstanceIds?.has(props.entry.instanceId) ?? false;
  const isDisabled = (isUnavailable && !unavailableSelectionIsReachable) || isContextDisabled;
  const showInstanceBadge = shouldShowInstanceBadge(props.entry, props.instanceEntries);
  const { account } = props;
  const label = account?.name ?? props.entry.displayName;
  const notice = isUnavailable ? null : (props.getProviderNotice?.(props.entry.instanceId) ?? null);
  // Still opens, so the list can say why none of its models can be picked.
  const isBlocked = notice?.blocked === true;
  const tooltip = isUnavailable
    ? describeUnavailableInstance(props.entry, label, props.messageResolver)
    : isContextDisabled
      ? (props.getDisabledInstanceTooltip?.(label) ?? label)
      : notice
        ? `${label}: ${notice.message}`
        : label;

  const button = account ? (
    <Toolbar.Button
      className="s2-b09-provider"
      onClick={() => !isDisabled && props.onSelectInstance(props.entry.instanceId)}
      disabled={isDisabled}
      focusableWhenDisabled={!isDisabled}
      aria-pressed={props.selected}
      type="button"
      aria-label={tooltip}
    >
      <ProviderInstanceIcon
        driverKind={props.entry.driverKind}
        displayName={account.nickname ?? props.entry.displayName}
        accentColor={props.entry.accentColor}
        acpRegistryAgentId={props.entry.acpRegistryAgentId}
        acpRegistryIconUrl={props.entry.acpRegistryIconUrl}
        showBadge={showInstanceBadge}
        badgeText={props.badgeText}
        className="size-5"
        iconClassName="size-4.5"
        indicatorBackground="var(--popover)"
      />
      {isUnavailable || isBlocked ? (
        <CircleAlertIcon aria-hidden="true" className="s2-b09-warn size-3.5" />
      ) : null}
    </Toolbar.Button>
  ) : (
    <Toolbar.Button
      className={cn(
        RAIL_BUTTON_CLASS_NAME,
        isBlocked && "opacity-50",
        isDisabled && "opacity-50 cursor-not-allowed hover:bg-transparent",
      )}
      data-provider-accent-color={props.entry.accentColor}
      onClick={() => !isDisabled && props.onSelectInstance(props.entry.instanceId)}
      onMouseEnter={() => props.setHoveredInstanceId(props.entry.instanceId)}
      onMouseLeave={() =>
        props.setHoveredInstanceId((current) =>
          current === props.entry.instanceId ? null : current,
        )
      }
      onFocus={() => props.setHoveredInstanceId(props.entry.instanceId)}
      onBlur={() =>
        props.setHoveredInstanceId((current) =>
          current === props.entry.instanceId ? null : current,
        )
      }
      disabled={isDisabled}
      focusableWhenDisabled={!isDisabled}
      aria-pressed={props.selected}
      type="button"
      aria-label={tooltip}
    >
      <ProviderInstanceIcon
        driverKind={props.entry.driverKind}
        displayName={props.entry.displayName}
        accentColor={props.entry.accentColor}
        acpRegistryAgentId={props.entry.acpRegistryAgentId}
        acpRegistryIconUrl={props.entry.acpRegistryIconUrl}
        showBadge={showInstanceBadge}
        badgeText={props.badgeText}
        className="size-6 z-30"
        iconClassName="size-5"
        indicatorBackground={
          props.hovered && !isDisabled
            ? "var(--muted)"
            : props.selected
              ? "var(--background)"
              : "color-mix(in oklab, var(--muted) 30%, transparent)"
        }
      />
    </Toolbar.Button>
  );

  const trigger = isDisabled ? <span className="relative block w-full">{button}</span> : button;

  return (
    <div className="relative w-full" data-model-picker-provider={props.entry.instanceId}>
      <Tooltip>
        <TooltipTrigger render={trigger} />
        <TooltipPopup
          side={PICKER_TOOLTIP_SIDE}
          sideOffset={PICKER_TOOLTIP_SIDE_OFFSET}
          align="center"
        >
          {tooltip}
        </TooltipPopup>
      </Tooltip>
    </div>
  );
});

export const ModelPickerSidebar = memo(function ModelPickerSidebar(props: {
  selectedInstanceId: ProviderInstanceId | "favorites";
  onSelectInstance: (instanceId: ProviderInstanceId | "favorites") => void;
  onFocusSearch: () => void;
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  /** Resolved over the picker's full instance list, so the rail matches the rows and trigger. */
  badgeTextByInstanceId: ReadonlyMap<ProviderInstanceId, string>;
  showFavorites?: boolean;
  disabledInstanceIds?: ReadonlySet<ProviderInstanceId>;
  selectableUnavailableInstanceIds?: ReadonlySet<ProviderInstanceId>;
  getDisabledInstanceTooltip?: (label: string) => string;
  getProviderNotice?: GetProviderNotice;
  accounts?: ReadonlyMap<ProviderInstanceId, ReturnType<typeof providerAccountLabel>>;
  /** Pins an Add provider action under the scrolling provider list. */
  onAddProvider?: () => void;
}) {
  const m = useMessages();
  const split = props.accounts !== undefined;
  const showFavorites = props.showFavorites ?? true;
  const [hoveredInstanceId, setHoveredInstanceId] = useState<ProviderInstanceId | null>(null);
  const sidebarContentRef = useRef<HTMLDivElement>(null);
  const [selectedIndicatorTop, setSelectedIndicatorTop] = useState<number | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the selected provider item's DOM offset to position the selection indicator
  useLayoutEffect(() => {
    const content = sidebarContentRef.current;
    if (!content || split) {
      return;
    }
    const selectedItem = Array.from(
      content.querySelectorAll<HTMLElement>("[data-model-picker-provider]"),
    ).find((item) => item.dataset.modelPickerProvider === props.selectedInstanceId);
    if (!selectedItem) {
      setSelectedIndicatorTop(null);
      return;
    }
    setSelectedIndicatorTop(selectedItem.offsetTop + selectedItem.offsetHeight / 2 - 10);
  }, [
    // Adding, removing or reordering providers moves the selected item, so the indicator re-measures.
    props.instanceEntries,
    props.selectedInstanceId,
    showFavorites,
    split,
  ]);

  return (
    <Toolbar.Root
      className={split ? "s2-b09-rail" : "flex w-11 shrink-0 flex-col overflow-hidden bg-muted/30"}
      data-model-picker-sidebar="true"
      aria-label={m(msg("Providers"))}
      orientation="vertical"
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key === "ArrowRight") {
          event.preventDefault();
          props.onFocusSearch();
          return;
        }
      }}
    >
      <div
        className={
          split
            ? "s2-b09-railscroll"
            : "min-h-0 flex-1 overflow-y-auto overscroll-contain [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        }
      >
        <div
          ref={sidebarContentRef}
          className={split ? "s2-b09-railitems" : "relative flex min-h-full flex-col gap-1 p-1"}
        >
          {selectedIndicatorTop !== null && !split ? (
            <div
              data-model-picker-selected-indicator="true"
              className="pointer-events-none absolute right-1 z-10 h-5 w-0.75 rounded-full bg-primary transition-[top] duration-(--motion-base) ease-out forced-colors:bg-[Highlight] motion-reduce:transition-none"
              style={{ top: selectedIndicatorTop }}
            />
          ) : null}
          {showFavorites ? (
            <>
              <div className="relative w-full" data-model-picker-provider="favorites">
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Toolbar.Button
                        className={split ? "s2-b09-provider" : RAIL_BUTTON_CLASS_NAME}
                        onClick={() => props.onSelectInstance("favorites")}
                        type="button"
                        aria-label={m(msg("Favorites"))}
                        aria-pressed={props.selectedInstanceId === "favorites"}
                      >
                        <StarIcon
                          className={
                            split ? "s2-b09-favorite size-4" : "size-5 fill-current shrink-0"
                          }
                          aria-hidden
                        />
                      </Toolbar.Button>
                    }
                  />
                  <TooltipPopup
                    side={PICKER_TOOLTIP_SIDE}
                    sideOffset={PICKER_TOOLTIP_SIDE_OFFSET}
                    align="center"
                  >
                    <T>Favorites</T>
                  </TooltipPopup>
                </Tooltip>
              </div>
              <div className="border-b border-border/70" aria-hidden="true" />
            </>
          ) : null}

          {props.instanceEntries.map((entry) => (
            <ModelPickerSidebarItem
              key={entry.instanceId}
              entry={entry}
              account={props.accounts?.get(entry.instanceId)}
              instanceEntries={props.instanceEntries}
              badgeText={props.badgeTextByInstanceId.get(entry.instanceId)}
              selected={props.selectedInstanceId === entry.instanceId}
              hovered={hoveredInstanceId === entry.instanceId}
              disabledInstanceIds={props.disabledInstanceIds}
              selectableUnavailableInstanceIds={props.selectableUnavailableInstanceIds}
              getDisabledInstanceTooltip={props.getDisabledInstanceTooltip}
              getProviderNotice={props.getProviderNotice}
              messageResolver={m}
              onSelectInstance={props.onSelectInstance}
              setHoveredInstanceId={setHoveredInstanceId}
            />
          ))}
        </div>
      </div>
      {props.onAddProvider ? (
        <div className={split ? "s2-b09-railadd" : "shrink-0 p-1 pt-0"}>
          <Tooltip>
            <TooltipTrigger
              render={
                <Toolbar.Button
                  className={cn(
                    split ? "s2-b09-provider" : RAIL_BUTTON_CLASS_NAME,
                    "text-muted-foreground hover:text-foreground focus-visible:text-foreground",
                  )}
                  onClick={props.onAddProvider}
                  type="button"
                  aria-label={m(msg("Add provider"))}
                >
                  <PlusIcon className={split ? "size-4.5" : "size-5 shrink-0"} aria-hidden />
                </Toolbar.Button>
              }
            />
            <TooltipPopup
              side={PICKER_TOOLTIP_SIDE}
              sideOffset={PICKER_TOOLTIP_SIDE_OFFSET}
              align="center"
            >
              <T>Add provider</T>
            </TooltipPopup>
          </Tooltip>
        </div>
      ) : null}
    </Toolbar.Root>
  );
});
