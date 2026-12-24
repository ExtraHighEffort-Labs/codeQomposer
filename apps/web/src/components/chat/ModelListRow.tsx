import { type ProviderDriverKind, type ProviderInstanceId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { memo } from "react";
import { CheckIcon, ChevronDownIcon, LockKeyholeIcon, StarIcon } from "lucide-react";
import { getDisplayModelName } from "./providerIconUtils";
import { ComboboxItem } from "../ui/combobox";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import { Kbd } from "../ui/kbd";
import { cn } from "~/lib/utils";
import { modelPickerModelKey } from "./modelPickerKeys";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export const ModelListRow = memo(function ModelListRow(props: {
  index: number;
  slug: string;
  name: string;
  subProvider?: string | undefined;
  instanceId: ProviderInstanceId;
  driverKind: ProviderDriverKind;
  providerDisplayName: string;
  detailed?: boolean | undefined;
  taskHint?: string | undefined;
  effort?: string | undefined;
  providerAccentColor?: string | undefined;
  acpRegistryAgentId?: string | undefined;
  acpRegistryIconUrl?: string | undefined;
  isFavorite: boolean;
  /** In Favorites every row is starred, so the star shows only on hover. */
  favoriteStarOnHover?: boolean;
  isSelected: boolean;
  /** Marks this instance apart from another of the same provider. */
  showInstanceBadge: boolean;
  providerBadgeText?: string | undefined;
  showNewBadge?: boolean;
  unavailable?: boolean;
  jumpLabel?: string | null;
  disabledReason?: string | null;
  onToggleFavorite: (instanceId: ProviderInstanceId, slug: string) => void;
  /** The composer's split view: a compact row that prints its reason and always shows its star. */
  split?: boolean;
  /** Split rows show the logo only where several accounts share the list. */
  showProviderIcon?: boolean;
  /** Split rows print this under the name, such as the account in Favorites. */
  detail?: string | undefined;
  /** Comparing marks each chosen row with its worktree number instead of a check. */
  selectionNumber?: number | undefined;
}) {
  const gt = useGT();
  const model = {
    slug: props.slug,
    name: props.name,
    subProvider: props.subProvider,
  };
  const favoriteLabel = props.isFavorite ? gt`Remove from favorites` : gt`Add to favorites`;

  if (props.split) {
    const detail = props.disabledReason ?? props.detail;
    return (
      <ComboboxItem
        hideIndicator
        selectedFill={false}
        index={props.index}
        value={modelPickerModelKey(props.instanceId, props.slug)}
        disabled={Boolean(props.disabledReason)}
        data-b09-row={props.isSelected ? "on" : "model"}
        className={cn(
          "group relative w-full !min-w-0 max-w-full cursor-pointer",
          props.disabledReason &&
            "data-disabled:pointer-events-auto data-disabled:cursor-not-allowed",
        )}
      >
        {props.showProviderIcon ? (
          <ProviderInstanceIcon
            driverKind={props.driverKind}
            displayName={props.providerDisplayName}
            accentColor={props.providerAccentColor}
            acpRegistryAgentId={props.acpRegistryAgentId}
            acpRegistryIconUrl={props.acpRegistryIconUrl}
            showBadge={props.showInstanceBadge}
            badgeText={props.providerBadgeText}
            className="h-4"
            size="compact"
            iconClassName="size-4"
            indicatorBackground="var(--popover)"
          />
        ) : null}
        <span className="s2-b09-name">
          <span className="s2-b09-modname">
            {getDisplayModelName(model)}
            {!props.showProviderIcon || props.disabledReason ? (
              <span className="sr-only">, {props.providerDisplayName}</span>
            ) : null}
          </span>
          {detail ? <small>{detail}</small> : null}
        </span>
        {props.showNewBadge ? (
          <span className="s2-b09-new" aria-label={gt`New model`}>
            {gt({ context: "badge on a newly added model" })`New`}
          </span>
        ) : null}
        {props.unavailable && !props.disabledReason ? (
          <Badge variant="outline" size="sm">
            <T context="badge on a model that cannot be selected">Unavailable</T>
          </Badge>
        ) : null}
        {props.disabledReason ? (
          <LockKeyholeIcon aria-hidden="true" className="size-3" />
        ) : props.isSelected ? (
          <span className="s2-b09-mark" aria-hidden="true">
            {props.selectionNumber ?? <CheckIcon className="size-2.5" />}
          </span>
        ) : null}
        {props.jumpLabel ? <Kbd>{props.jumpLabel}</Kbd> : null}
        {props.disabledReason ? null : (
          <button
            type="button"
            className="s2-b09-star"
            aria-pressed={props.isFavorite}
            aria-label={gt`${{ action: favoriteLabel }} · ${{ model: getDisplayModelName(model) }} · ${{ account: props.detail && props.showProviderIcon ? props.detail : props.providerDisplayName }}`}
            onClick={(event) => {
              event.stopPropagation();
              props.onToggleFavorite(props.instanceId, props.slug);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") event.stopPropagation();
            }}
          >
            <StarIcon aria-hidden="true" className="size-3.5" />
          </button>
        )}
      </ComboboxItem>
    );
  }

  const row = (
    <ComboboxItem
      hideIndicator
      selectedFill={false}
      index={props.index}
      value={modelPickerModelKey(props.instanceId, props.slug)}
      disabled={Boolean(props.disabledReason)}
      data-cq-choice={props.detailed ? (props.isSelected ? "active" : "model") : undefined}
      className={cn(
        "group relative w-full !min-w-0 max-w-full cursor-pointer",
        props.disabledReason &&
          "data-disabled:pointer-events-auto data-disabled:cursor-not-allowed",
      )}
    >
      <div className={props.detailed ? "cq-model-icon" : "contents"}>
        <ProviderInstanceIcon
          driverKind={props.driverKind}
          displayName={props.providerDisplayName}
          accentColor={props.providerAccentColor}
          acpRegistryAgentId={props.acpRegistryAgentId}
          acpRegistryIconUrl={props.acpRegistryIconUrl}
          showBadge={props.showInstanceBadge}
          badgeText={props.providerBadgeText}
          className="h-4"
          size="compact"
          iconClassName="size-4"
          indicatorBackground="var(--popover)"
        />
      </div>
      <div className="flex min-w-0 flex-1 items-center gap-2 text-left">
        <div
          className="min-w-0 truncate text-sm font-normal leading-snug"
          // Names the row in full on hover only when it is cut off.
          onPointerEnter={(event) => {
            const name = event.currentTarget;
            name.title = name.scrollWidth > name.clientWidth ? getDisplayModelName(model) : "";
          }}
        >
          {props.detailed ? (
            <div className="cq-model-name">
              <div>
                <strong>{getDisplayModelName(model, { preferShortName: true })}</strong>
                {props.taskHint && <span>{props.providerDisplayName}</span>}
              </div>
              <span>{props.taskHint || props.providerDisplayName}</span>
            </div>
          ) : (
            <>
              {getDisplayModelName(model)}
              <span className="sr-only">, {props.providerDisplayName}</span>
            </>
          )}
        </div>
        {props.isSelected ? <CheckIcon className="size-3.5 shrink-0" aria-hidden="true" /> : null}
        {props.subProvider ? (
          <span className="min-w-0 shrink truncate text-xs text-muted-foreground/70">
            {props.subProvider}
          </span>
        ) : null}
        {props.showNewBadge ? (
          <span
            className="shrink-0 rounded border border-update/35 bg-update/15 px-0.5 py-px text-3xs font-bold uppercase leading-none tracking-wide text-update-foreground"
            aria-label={gt`New model`}
          >
            {gt({ context: "badge on a newly added model" })`New`}
          </span>
        ) : null}
        {props.unavailable ? (
          <Badge variant="outline" size="sm">
            <T context="badge on a model that cannot be selected">Unavailable</T>
          </Badge>
        ) : null}
      </div>

      {props.detailed && props.effort && (
        <span className="cq-row-effort">
          <span>{props.effort}</span>
          <ChevronDownIcon aria-hidden="true" size={12} />
        </span>
      )}
      <div className="flex shrink-0 items-center gap-1.5">
        <SharedTooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              onClick={(event) => {
                event.stopPropagation();
                props.onToggleFavorite(props.instanceId, props.slug);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Escape") event.stopPropagation();
              }}
              disabled={Boolean(props.disabledReason)}
              aria-label={favoriteLabel}
            >
              <StarIcon
                className={cn(
                  "size-3.5 sm:size-3",
                  props.isFavorite && "fill-current text-warning",
                  !props.detailed &&
                    (!props.isFavorite || props.favoriteStarOnHover) &&
                    "opacity-0 group-hover:opacity-100 group-data-highlighted:opacity-100 in-focus-visible:opacity-100 pointer-coarse:opacity-100",
                )}
              />
            </Button>
          }
          label={favoriteLabel}
          align="center"
        />
        {props.jumpLabel ? <Kbd>{props.jumpLabel}</Kbd> : null}
      </div>
    </ComboboxItem>
  );

  if (!props.disabledReason) {
    return row;
  }

  return (
    <SharedTooltipTrigger
      render={row}
      label={props.disabledReason}
      side="left"
      align="center"
      disabled={false}
    />
  );
});
