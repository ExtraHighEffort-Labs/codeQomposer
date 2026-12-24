import { useAtomValue } from "@effect/atom-react";
import { type ComponentProps, useRef } from "react";
import type { EnvironmentId, ModelSelection } from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { remainingPercent } from "@t3tools/shared/usageLimits";
import { useGT, plural, part, n } from "gt-react";
import { ChevronDownIcon, FolderGit2Icon, PlusIcon, XIcon } from "lucide-react";
import { useComposerDraftStore, type DraftId } from "../../composerDraftStore";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useEnvironment } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { consoleAccounts } from "../usage/consoleAccounts.logic";
import { resolveModelPickerSelectedModel } from "./ModelPickerContent";
import { ProviderModelPicker } from "./ProviderModelPicker";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { getTriggerDisplayModelName } from "./providerIconUtils";
import "./ModelLaunch.css";

type LaunchPickerProps = Pick<
  ComponentProps<typeof ProviderModelPicker>,
  | "workspaceCwd"
  | "instanceEntries"
  | "modelOptionsByInstance"
  | "disabled"
  | "getModelDisabledReason"
> & {
  environmentId: EnvironmentId;
  selections: readonly ModelSelection[];
  onChange: (next: readonly ModelSelection[] | null) => void;
};

function describeRun(picker: LaunchPickerProps, selection: ModelSelection) {
  const entry = picker.instanceEntries.find((item) => item.instanceId === selection.instanceId);
  const option = resolveModelPickerSelectedModel({
    driverKind: entry?.driverKind,
    model: selection.model,
    options: picker.modelOptionsByInstance.get(selection.instanceId) ?? [],
  });
  return {
    entry,
    account: entry?.displayName ?? selection.instanceId,
    slug: option?.slug ?? selection.model,
    label: option ? getTriggerDisplayModelName(option, entry?.driverKind) : selection.model,
  };
}

function LaunchPicker({ picker, index }: { picker: LaunchPickerProps; index?: number }) {
  const gt = useGT();
  const { selections, onChange, ...props } = picker;
  const runs = selections.map((selection) => ({ selection, ...describeRun(picker, selection) }));
  const run = runs[index ?? 0];
  if (!run) return null;
  const { entry, account, label, selection } = run;
  const name =
    index === undefined ? gt`Add model` : gt`Change ${{ account }} · ${{ model: label }}`;
  return (
    <ProviderModelPicker
      {...props}
      isComposerOwned
      lockedProvider={null}
      size="xs"
      activeInstanceId={selection.instanceId}
      model={selection.model}
      triggerLabel={name}
      triggerContent={
        <Tooltip>
          <TooltipTrigger render={<span data-cq-launch-label="" />}>
            {index === undefined ? (
              <PlusIcon aria-hidden />
            ) : (
              <>
                {entry && (
                  <ProviderInstanceIcon
                    driverKind={entry.driverKind}
                    displayName={account}
                    accentColor={entry.accentColor}
                    acpRegistryAgentId={entry.acpRegistryAgentId}
                    acpRegistryIconUrl={entry.acpRegistryIconUrl}
                    className="size-4"
                    iconClassName="size-4"
                  />
                )}
                <span className="truncate">{label}</span>
                <ChevronDownIcon aria-hidden />
              </>
            )}
          </TooltipTrigger>
          <TooltipPopup>{name}</TooltipPopup>
        </Tooltip>
      }
      getModelDisabledReason={(instanceId, slug) =>
        runs.some(
          (item, i) =>
            i !== index && item.selection.instanceId === instanceId && item.slug === slug,
        )
          ? gt`Already selected`
          : (picker.getModelDisabledReason?.(instanceId, slug) ?? null)
      }
      onInstanceModelChange={(instanceId, slug) => {
        if (index !== undefined && instanceId === selection.instanceId && slug === run.slug) return;
        const next = createModelSelection(instanceId, slug);
        onChange(
          index === undefined
            ? [...selections, next]
            : selections.map((item, i) => (i === index ? next : item)),
        );
      }}
    />
  );
}

export function ModelLaunchPickers(picker: LaunchPickerProps) {
  const gt = useGT();
  return (
    <div data-cq-launch-list="" role="group" aria-label={gt`Models to compare`}>
      <LaunchPicker picker={picker} index={0} />
      {picker.selections.length > 1 && (
        <>
          <span aria-hidden="true">{gt`vs`}</span>
          <LaunchPicker picker={picker} index={1} />
        </>
      )}
      <span data-cq-launch-add="">
        <LaunchPicker picker={picker} />
      </span>
    </div>
  );
}

export function ModelLaunch({
  draftId,
  branch,
  threadCount,
  onExit,
  ...picker
}: LaunchPickerProps & {
  draftId: DraftId | null;
  branch: string | null;
  threadCount: number;
  onExit: () => void;
}) {
  const gt = useGT();
  const environment = useEnvironment(picker.environmentId);
  const config = useAtomValue(serverEnvironment.configValueAtom(picker.environmentId));
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const summary = useRef<HTMLElement>(null);
  const origin = useComposerDraftStore((store) =>
    draftId ? store.getDraftSession(draftId)?.startFromOrigin : false,
  );
  const { selections, onChange, disabled } = picker;
  const runs = selections.map((selection) => {
    const run = describeRun(picker, selection);
    const usage = consoleAccounts({
      entries: picker.instanceEntries,
      selection: { ...selection, model: run.slug },
      sources: config?.usageLimitSources ?? [],
      summary: null,
      now,
    }).find((account) => account.entry.instanceId === selection.instanceId);
    const allowance: string[] = [];
    if (usage && !usage.entry.snapshot.usageLimits?.needsUsageAccess) {
      if (usage.stale) {
        allowance.push(gt`Usage out of date`);
      } else {
        if (usage.entry.snapshot.usageLimits?.zeroSpendCap) allowance.push(gt`$0 spend cap`);
        for (const window of new Set([usage.primary, usage.weekly])) {
          if (window)
            allowance.push(
              gt`${{ label: window.label }}: ${{ left: remainingPercent(window) }}% left`,
            );
        }
      }
    }
    return { ...run, selection, allowance, plan: usage?.plan };
  });
  return (
    <div data-cq-launch="">
      <details>
        <summary ref={summary}>
          <FolderGit2Icon aria-hidden />
          <strong>
            {gt`${plural(
              { count: runs.length },
              {
                one: part`${n} new worktree`,
                other: part`${n} separate worktrees`,
              },
            )}`}
          </strong>
          <span className="truncate">
            {runs
              .map((run) => [run.account, run.allowance[0]].filter(Boolean).join(" · "))
              .join(" / ")}
          </span>
          {!runs.some((run) => run.allowance.length) && <span>{gt`Cost unknown`}</span>}
          <ChevronDownIcon aria-hidden />
        </summary>
        <div data-cq-launch-details="">
          <p>
            {gt`Each run uses its account and a separate worktree from the same commit. Local edits stay in this checkout.`}
          </p>
          <p>
            {[
              environment?.label ?? picker.environmentId,
              picker.workspaceCwd,
              branch
                ? origin
                  ? gt`Latest origin tip of ${{ branch }}`
                  : branch
                : gt`Choose a branch`,
              gt`Prompt and attached context`,
              threadCount > 0 &&
                gt`${plural(
                  { count: threadCount },
                  {
                    one: part`${n} thread`,
                    other: part`${n} threads`,
                  },
                )}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          {runs.map(({ selection, account, label, plan, allowance }, index) => (
            <div
              data-cq-launch-row=""
              key={JSON.stringify([selection.instanceId, selection.model])}
            >
              <div>
                <strong>{account}</strong>
                {index < 2 ? (
                  <span> · {label}</span>
                ) : (
                  <LaunchPicker picker={picker} index={index} />
                )}
                <div>{[plan, ...allowance, gt`Cost unknown`].filter(Boolean).join(" · ")}</div>
              </div>
              <button
                type="button"
                disabled={disabled}
                aria-label={gt`Remove ${{ account }} · ${{ model: label }}`}
                onClick={() => {
                  if (selections.length === 1) {
                    onExit();
                    return;
                  }
                  summary.current?.focus({ preventScroll: true });
                  onChange(selections.filter((_, i) => i !== index));
                }}
              >
                <XIcon aria-hidden />
              </button>
            </div>
          ))}
        </div>
      </details>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              disabled={disabled}
              aria-label={gt`Exit comparison`}
              onClick={onExit}
            />
          }
        >
          <XIcon aria-hidden />
        </TooltipTrigger>
        <TooltipPopup>{gt`Exit comparison`}</TooltipPopup>
      </Tooltip>
    </div>
  );
}
