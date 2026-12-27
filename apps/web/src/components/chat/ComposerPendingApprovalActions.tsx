import { PROJECT_APPROVAL_LABEL } from "@t3tools/client-runtime/state/thread-requests";
import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type ProviderApprovalDecision,
  type ProviderApprovalOption,
  type RuntimeRequestId,
} from "@t3tools/contracts";
import { mSource, msg, useGT, useMessages } from "gt-react";
import { memo, useState } from "react";
import { Check, ChevronDown, TriangleAlert } from "lucide-react";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { ApprovalText } from "./ApprovalText";
import { composerFloatingLayerProps } from "./composerEventScope";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { Unresolved } from "~/i18n/messages";
import { useEnvironmentScope } from "../../state/session";

/** A provider's own option, or a built-in one whose label is still to be translated. */
export type ApprovalOption = Unresolved<ProviderApprovalOption>;

interface ComposerPendingApprovalActionsProps {
  environmentId: EnvironmentId;
  requestId: RuntimeRequestId;
  detail?: string | undefined;
  reason?: string | undefined;
  isResponding: boolean;
  canRespond: boolean;
  disabled?: boolean;
  options?: ReadonlyArray<ApprovalOption> | undefined;
  onRespondToApproval: (
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
  ) => Promise<unknown>;
}

export const DEFAULT_APPROVAL_OPTIONS: ReadonlyArray<ApprovalOption> = [
  {
    decision: "cancel",
    label: msg({ context: "verb, response to an approval request" })`Cancel`,
  },
  {
    decision: "decline",
    label: msg({ context: "verb, response to an approval request" })`Decline`,
  },
  { decision: "acceptForSession", label: msg("Always allow this session") },
  {
    decision: "accept",
    label: msg({ context: "verb, response to an approval request" })`Approve`,
  },
];

export function useApprovalOptionLabel() {
  const m = useMessages();
  // Only localize built-in labels. Providers may name a different scope for the same decision.
  return (option: ApprovalOption, onceLabel?: string) => {
    if (option.scope === "project") return m(PROJECT_APPROVAL_LABEL);
    const standard = DEFAULT_APPROVAL_OPTIONS.find((one) => one.decision === option.decision);
    if (!standard || mSource(standard.label) !== mSource(option.label)) {
      return m(option.label);
    }
    return option.decision === "accept" && onceLabel ? onceLabel : m(standard.label);
  };
}

/** Remembering an approval for the whole project changes settings, so it needs that permission. */
export function useApprovalOptions(
  environmentId: EnvironmentId,
  options: ReadonlyArray<ApprovalOption> = DEFAULT_APPROVAL_OPTIONS,
) {
  const canRememberApproval = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  return canRememberApproval ? options : options.filter((option) => option.scope !== "project");
}

export const ComposerPendingApprovalActions = memo(function ComposerPendingApprovalActions({
  environmentId,
  requestId,
  detail,
  reason,
  isResponding,
  canRespond,
  disabled = false,
  options: offered = DEFAULT_APPROVAL_OPTIONS,
  onRespondToApproval,
}: ComposerPendingApprovalActionsProps) {
  const gt = useGT();
  const options = useApprovalOptions(environmentId, offered);
  const optionLabel = useApprovalOptionLabel();
  const [confirmation, setConfirmation] = useState<{
    requestId: RuntimeRequestId;
    detail: string | undefined;
    option: ApprovalOption;
  } | null>(null);
  const locked = disabled || isResponding || !canRespond;
  const decline = options.filter((one) => one.decision === "decline");
  const allow = options.filter((one) => one.decision === "accept");
  const more = options.filter((one) => one.decision !== "decline" && one.decision !== "accept");
  const selected =
    confirmation?.requestId === requestId && confirmation.detail === detail
      ? more.find(
          (one) =>
            one.decision === confirmation.option.decision &&
            one.scope === confirmation.option.scope &&
            one.label === confirmation.option.label &&
            one.warning === confirmation.option.warning,
        )
      : null;
  const label = (option: ApprovalOption) => {
    if (offered === DEFAULT_APPROVAL_OPTIONS) {
      if (option.decision === "accept") return gt`Allow once`;
      if (option.decision === "acceptForSession") return gt`Allow for session`;
      if (option.decision === "cancel") return gt`Cancel request`;
    }
    return optionLabel(option);
  };
  function submit(option: ApprovalOption) {
    if (locked || !options.includes(option)) return;
    setConfirmation(null);
    void onRespondToApproval(requestId, option.decision);
  }
  function mainButton(option: ApprovalOption) {
    const affirmative = option.decision === "accept";
    const button = (
      <button
        key={option.decision}
        type="button"
        className={affirmative ? "cq-rq-primary" : "cq-rq-secondary cq-rq-decline"}
        disabled={locked}
        aria-description={option.warning}
        onClick={() => submit(option)}
      >
        {option.warning && <TriangleAlert size={14} aria-hidden />}
        <span>{label(option)}</span>
        {affirmative && <Check size={16} aria-hidden />}
      </button>
    );
    return option.warning ? (
      <SharedTooltipTrigger key={option.decision} render={button} label={option.warning} />
    ) : (
      button
    );
  }
  if (!options.length) return null;
  return (
    <div className="cq-rq-choices" aria-busy={isResponding}>
      {decline.map(mainButton)}
      {(allow.length > 0 || more.length > 0) && (
        <div className="cq-rq-allow">
          {allow.map(mainButton)}
          {more.length > 0 && (
            <Menu>
              <MenuTrigger
                disabled={locked}
                render={
                  <button
                    type="button"
                    className="cq-rq-primary cq-rq-more"
                    aria-label={gt`More approval options`}
                  />
                }
              >
                {!allow.length && gt({ context: "button that opens more approval options" })`More`}
                <ChevronDown size={15} aria-hidden />
              </MenuTrigger>
              <MenuPopup {...composerFloatingLayerProps} side="top" align="end" width="content">
                {more.map((option) => (
                  <MenuItem
                    key={option.decision}
                    disabled={locked}
                    aria-description={option.warning}
                    onClick={() => {
                      if (locked) return;
                      if (
                        option.decision === "acceptForSession" ||
                        option.decision === "acceptAlways"
                      ) {
                        setConfirmation({ requestId, detail, option });
                      } else submit(option);
                    }}
                  >
                    {option.warning && <TriangleAlert size={14} aria-hidden />}
                    <span className="min-w-0 whitespace-normal wrap-break-word">
                      {label(option)}
                      {option.warning && (
                        <small aria-hidden className="block max-w-64 text-warning-foreground">
                          {option.warning}
                        </small>
                      )}
                    </span>
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
          )}
        </div>
      )}
      <AlertDialog
        open={!!selected}
        onOpenChange={(open) => {
          if (!open) setConfirmation(null);
        }}
      >
        <AlertDialogPopup {...composerFloatingLayerProps}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <span className="cq-rq-confirm-title">
                {selected?.scope === "thread"
                  ? gt`Allow this server for this thread?`
                  : selected?.decision === "acceptForSession"
                    ? gt`Allow for this session?`
                    : gt`Always allow this request?`}
              </span>
            </AlertDialogTitle>
            <AlertDialogDescription>
              {selected && (selected.warning || reason || optionLabel(selected))}
            </AlertDialogDescription>
            {detail && <ApprovalText text={detail} className="cq-rq-confirm-detail" />}
          </AlertDialogHeader>
          <AlertDialogFooter variant="bare">
            <AlertDialogClose render={<button type="button" className="cq-rq-secondary" />}>
              {gt`Cancel`}
            </AlertDialogClose>
            {selected && (
              <button
                type="button"
                className="cq-rq-primary"
                disabled={locked}
                onClick={() => submit(selected)}
              >
                {label(selected)}
                <Check size={15} aria-hidden />
              </button>
            )}
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
});
