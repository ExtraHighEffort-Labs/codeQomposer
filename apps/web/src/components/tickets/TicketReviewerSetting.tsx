import { useAtomValue } from "@effect/atom-react";
import { isReasoningSelect } from "@t3tools/client-runtime/model-traits";
import type { TicketReviewer } from "@t3tools/contracts";
import { getProviderOptionCurrentLabel } from "@t3tools/shared/model";
import { useGT, useMessages } from "gt-react";
import { ChevronRightIcon, TriangleAlertIcon } from "lucide-react";
import { useId } from "react";

import { formatEnvironmentQueryError } from "~/state/query";
import { ticketEnvironment } from "~/state/tickets";
import { useAtomCommand } from "~/state/use-atom-command";
import { getDisplayModelName } from "../chat/providerIconUtils";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { getTraitsSectionVisibility } from "../chat/TraitsPicker";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { TicketModelPicker, useTicketModelChoice } from "./TicketModelPicker";
import type { BoardProps } from "./TicketsPanel.logic";

function ReviewerSummary({
  reviewer,
  ...props
}: Pick<BoardProps, "threadRef" | "projectId"> & { readonly reviewer: TicketReviewer }) {
  const gt = useGT();
  const resolve = useMessages();
  const { target } = reviewer;
  const { entry, model, options, ready } = useTicketModelChoice(props, target ?? null);
  const option = entry?.models.find((item) => item.slug === model);
  const reasoning =
    entry && model
      ? getTraitsSectionVisibility({
          provider: entry.driverKind,
          models: entry.models,
          model,
          modelOptions: options,
          allowPromptInjectedEffort: false,
          resolve,
        }).selectDescriptors.find(isReasoningSelect)
      : undefined;
  const effort =
    entry && model
      ? getProviderOptionCurrentLabel(reasoning, { instanceId: entry.instanceId, model, options })
      : undefined;
  const label = [
    entry?.displayName ?? target?.providerInstanceId ?? target?.driverKind,
    option ? getDisplayModelName(option) : model,
    effort,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
      {entry && (
        <ProviderInstanceIcon
          driverKind={entry.driverKind}
          displayName={entry.displayName}
          acpRegistryAgentId={entry.acpRegistryAgentId}
          acpRegistryIconUrl={entry.acpRegistryIconUrl}
          size="compact"
        />
      )}
      <bdi className="min-w-0 truncate text-muted-foreground">{label || gt`Lead's model`}</bdi>
      {!ready && (
        <span className="inline-flex shrink-0 items-center gap-1 text-warning-foreground">
          <TriangleAlertIcon aria-hidden="true" className="size-3.5" />
          {gt`Not ready`}
        </span>
      )}
    </>
  );
}

export function TicketReviewerSetting({ threadRef, projectId, board }: BoardProps) {
  const gt = useGT();
  const id = useId();
  const { environmentId, threadId } = threadRef;
  const { reviewer } = board;
  const allowed = useAtomValue(ticketEnvironment.reviewer.permissionAtom(environmentId));
  const resolve = useMessages();
  const save = useAtomCommand(ticketEnvironment.reviewer, { reportFailure: false });
  if (!allowed && !reviewer) return null;

  async function change(next: TicketReviewer | null) {
    const result = await save({ environmentId, input: { threadId, reviewer: next } });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: formatEnvironmentQueryError(result.cause, resolve),
      });
    }
  }

  return (
    <section aria-label={gt`Independent reviewer`} className="rounded-lg border bg-card text-xs">
      <Collapsible>
        <div className="flex items-stretch">
          <CollapsibleTrigger className="group flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-lg ps-3 pe-1 text-start hover:bg-muted/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring pointer-coarse:min-h-11">
            <span className="shrink-0 font-medium">{gt`Reviewer`}</span>
            {reviewer ? (
              <ReviewerSummary threadRef={threadRef} projectId={projectId} reviewer={reviewer} />
            ) : (
              <span className="text-muted-foreground">{gt`Off`}</span>
            )}
            <span className="ms-auto shrink-0">
              <ChevronRightIcon
                aria-hidden="true"
                className="size-3.5 text-muted-foreground motion-chevron group-hover:text-foreground group-data-panel-open:rotate-90 rtl:rotate-180"
              />
            </span>
          </CollapsibleTrigger>
          <label className={`flex items-center ps-2 pe-3 ${allowed ? "cursor-pointer" : ""}`}>
            <Switch
              checked={!!reviewer}
              disabled={!allowed}
              aria-label={gt`Independent reviewer`}
              aria-describedby={`${id}-hint`}
              onCheckedChange={(checked) => void change(checked ? {} : null)}
            />
          </label>
        </div>
        {/* Stays mounted while folded because the switch is described by the hint inside. */}
        <CollapsiblePanel keepMounted>
          <div className="grid grid-cols-1 gap-2 border-t px-3 py-2.5">
            <p id={`${id}-hint`} className="text-muted-foreground">
              {gt`A read-only agent checks each finished task, and every task then needs its pass.`}
            </p>
            {reviewer && (
              <div
                role="group"
                aria-labelledby={`${id}-model`}
                className="flex flex-wrap items-center gap-2"
              >
                <span id={`${id}-model`} className="text-muted-foreground">
                  {gt`Reviewer model`}
                </span>
                <TicketModelPicker
                  threadRef={threadRef}
                  projectId={projectId}
                  target={reviewer.target ?? null}
                  disabled={!allowed}
                  unavailableMessage={gt`Reviewer provider isn't ready. Check Settings or choose another provider.`}
                  onPick={(target) => void change(target ? { target } : {})}
                />
              </div>
            )}
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </section>
  );
}
