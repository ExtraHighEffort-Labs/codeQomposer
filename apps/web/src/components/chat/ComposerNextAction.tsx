import type { RuntimeMode } from "@t3tools/contracts";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { InfoIcon } from "lucide-react";
import { T, useGT, useLocale, Var, plural, part as gtPart } from "gt-react";
import { type ReactNode, use } from "react";
import { DesignStudioContext } from "../design/designStudio";

/**
 * Keep routine delivery details next to the mode switch. A blocked send or a multi-model
 * start needs its explanation in view even when the popover is closed.
 */
export function ComposerNextAction(props: {
  agent: string | null;
  model: string | null;
  runtimeMode: RuntimeMode;
  /** The provider's own words for this mode, when the shared text would be wrong for it. */
  permissions?: string | undefined;
  working: boolean;
  followUp: "queue" | "steer";
  /** User messages already waiting for the agent's next turn. */
  queued?: number;
  /** Sending compacts this conversation before the message. */
  compactFirst?: boolean;
  /** Send saves changes to a queued message rather than sending a new one. */
  editingQueued?: boolean;
  /** "Agent · Model" for each model one send starts in its own worktree; null for one agent. */
  targets?: ReadonlyArray<string> | null;
  /** Why Send cannot go right now, said where the user is about to send. */
  blocked?: string | null;
}) {
  const gt = useGT();
  const locale = useLocale();
  const design = use(DesignStudioContext);
  // A running turn keeps its access, so a message in the other mode always waits for the next one.
  const waits = design !== null && design.running !== null && design.running !== design.mode;
  const targets = props.targets ?? null;
  if (!props.agent && targets === null) return null;
  const agent = props.agent ?? targets?.[0] ?? "";
  const receiver = props.model ? `${agent} · ${props.model}` : agent;
  const queued = props.queued ?? 0;
  const permissions =
    design?.mode === "design"
      ? gt`It changes only the design. The project stays read-only.`
      : (props.permissions ??
        (props.runtimeMode === "approval-required"
          ? gt`It asks before editing files or running commands.`
          : props.runtimeMode === "auto-accept-edits"
            ? gt`It edits files without asking and asks before running commands.`
            : props.runtimeMode === "auto"
              ? gt`It decides when to ask before acting.`
              : gt`It can edit files and run commands without asking.`));
  // Names in bold, joined the way the locale joins a list. Nesting keeps each part in order without keys.
  const targetList =
    targets === null || targets.length === 0
      ? null
      : new Intl.ListFormat(locale, { type: "conjunction" })
          .formatToParts(targets)
          .reduce<ReactNode>(
            (list, part) => (
              <>
                {list}
                {part.type === "element" ? <b>{part.value}</b> : part.value}
              </>
            ),
            null,
          );
  const line = props.editingQueued ? (
    gt`Sending saves your changes to the queued message. It keeps its place in line.`
  ) : targets !== null ? (
    targetList === null ? null : (
      <>
        {targets.length === 1 ? (
          <T>
            Messages go to <Var>{targetList}</Var> in a new worktree.
          </T>
        ) : targets.length === 2 ? (
          <T>
            Messages go to <Var>{targetList}</Var> in separate worktrees.
          </T>
        ) : (
          <T>
            Messages go to <Var>{targetList}</Var>, each in its own worktree.
          </T>
        )}{" "}
        {permissions}
      </>
    )
  ) : props.working ? (
    <>
      {props.followUp === "steer" && !waits
        ? gt`${{ agent }} is working. A new message joins its current turn.`
        : gt`${{ agent }} is working. A new message waits for its next turn.`}
      {/* Queued messages wait either way: a steer joins the turn ahead of them. */}
      {queued > 0
        ? ` ${gt`${plural(
            { count: queued },
            {
              one: "One message is already waiting.",
              other: gtPart`${{ count: queued }} messages are already waiting.`,
            },
          )}`}`
        : null}
    </>
  ) : (
    <>
      <T>
        Messages go to{" "}
        <b>
          <Var>{receiver}</Var>
        </b>
        .
      </T>{" "}
      {props.compactFirst ? `${gt`Sending compacts this conversation first.`} ` : null}
      {permissions}
    </>
  );
  const blocked = props.blocked ?? null;
  const details = (
    <div className="mh-next-action-body" data-chat-composer-next-action="true" aria-live="polite">
      {blocked === null ? null : <p data-tone="blocked">{blocked}</p>}
      {line === null ? null : <p>{line}</p>}
    </div>
  );
  if (blocked !== null || targets !== null)
    return (
      <div className="mh-next-action" data-blocked={blocked !== null || undefined}>
        {details}
      </div>
    );
  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={<button className="mh-delivery-info" type="button" />}
              aria-label={gt`Send details`}
            />
          }
        >
          <InfoIcon size={15} aria-hidden />
        </TooltipTrigger>
        <TooltipPopup>{gt`Send details`}</TooltipPopup>
      </Tooltip>
      <PopoverPopup
        side="top"
        align="start"
        width="md"
        padding="compact"
        keepMounted
        aria-label={gt`Send details`}
      >
        {details}
      </PopoverPopup>
    </Popover>
  );
}
