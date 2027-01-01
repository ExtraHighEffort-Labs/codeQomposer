import {
  canBuildWithSwarm,
  designBuilders,
  inactiveHandoffRole,
} from "@t3tools/client-runtime/state/role-handoffs";
import type { ProjectRole, RoleHandoff, StudioPost } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ArrowUpRightIcon, CheckIcon, ChevronDownIcon, HammerIcon } from "lucide-react";
import { type ReactNode, use, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { useStableCallback } from "~/hooks/useStableCallback";
import { useServerConfigs } from "~/state/entities";
import { useFeatures } from "~/state/features";
import { type DesignSwarm, DesignSwarmChoice, DesignSwarmNote } from "../design/DesignSwarmChoice";
import { ApproveHandoffButton, HandoffProtectionNotice } from "../roles/HandoffApproval";
import { HandoffPausedNote } from "../roles/RoleHandoffs";
import { RoleRecipient, RoleRecipientSelect } from "../roles/RoleRecipientSelect";
import { useRoles } from "../roles/useRoles";
import { Button } from "../ui/button";
import { Menu, MenuPopup, MenuTrigger } from "../ui/menu";
import { StudioDesignCard } from "./StudioCards";
import { StudioDesignsContext, useStudioText } from "./studioLinks";
import { StudioReferences, type StudioSource } from "./StudioReferences";

interface ActionProps {
  readonly source: StudioSource;
  readonly roles: readonly ProjectRole[];
  readonly disabled: boolean;
}

const stripClass =
  "flex min-w-0 flex-col gap-1.5 rounded-lg border bg-card px-2.5 py-1.5 text-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";

const nameOf = (roles: readonly ProjectRole[], id: string) =>
  roles.find((role) => role.id === id)?.name ?? id;

/**
 * Sending disables the pressed button, which would drop its focus, so `strip` holds it meanwhile.
 * Returns that button.
 */
function holdFocus(strip: HTMLElement | null) {
  const focused = strip?.ownerDocument.activeElement as HTMLElement | null | undefined;
  if (!focused || !strip?.contains(focused)) return null;
  strip.focus({ preventScroll: true });
  return focused;
}

/** Commits `update`, then gives held focus back to the button, unless the person has moved on. */
function settle(strip: HTMLElement | null, pressed: HTMLElement | null, update: () => void) {
  flushSync(update);
  if (strip && strip.ownerDocument.activeElement === strip) pressed?.focus();
}

const enabledButton = (scope: Element | null | undefined, except?: Element) =>
  [...(scope?.querySelectorAll<HTMLElement>('button:not(:disabled, [tabindex="-1"])') ?? [])].find(
    (button) => !except?.contains(button),
  );

/** The room drops a decided suggestion. If its card holds focus then, a neighbour takes it. */
function passFocusFrom(card: HTMLElement) {
  if (card.ownerDocument.activeElement !== card) return;
  const design = card.closest<HTMLElement>("[data-studio-design]");
  const reply = card.closest("[data-studio-reply]");
  let target: HTMLElement | null | undefined;
  if (design) target = enabledButton(design, card) ?? design;
  else if (reply) target = enabledButton(reply.querySelector("[data-studio-open-chat]"));
  else {
    const cards = [
      ...(card.closest("[data-studio-pending]")?.querySelectorAll("[data-studio-suggestion]") ??
        []),
    ];
    const at = cards.indexOf(card);
    target =
      enabledButton(cards[at + 1] ?? cards[at - 1]) ??
      card
        .closest("[data-studio-talk]")
        ?.querySelector<HTMLElement>("[data-studio-composer] textarea");
  }
  target?.focus();
}

function SentLine({
  handoff,
  roles,
  onOpenThread,
}: {
  readonly handoff: RoleHandoff;
  readonly roles: readonly ProjectRole[];
  readonly onOpenThread: StudioSource["onOpenThread"];
}) {
  const gt = useGT();
  const role = nameOf(roles, handoff.targetRoleId);
  const { targetThreadId } = handoff;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
      <CheckIcon aria-hidden className="size-3.5 shrink-0 text-success-foreground" />
      <span className="min-w-0 wrap-anywhere">
        {handoff.autoApproved ? gt`Sent automatically to @${{ role }}` : gt`Sent to @${{ role }}`}
      </span>
      {targetThreadId && (
        <Button size="xs" variant="ghost-muted" onClick={() => onOpenThread(targetThreadId)}>
          {gt`Open chat`}
          <ArrowUpRightIcon aria-hidden />
        </Button>
      )}
    </div>
  );
}

function RecipientField({
  target,
  targets,
  fallback,
  canChange,
  disabled,
  onChange,
}: {
  readonly target: ProjectRole | undefined;
  readonly targets: readonly ProjectRole[];
  readonly fallback: string;
  readonly canChange: boolean;
  readonly disabled: boolean;
  readonly onChange: (roleId: string) => void;
}) {
  const gt = useGT();
  return (
    <div className="flex min-w-0 max-w-full items-center gap-1.5">
      <span aria-hidden className="shrink-0 text-xs text-muted-foreground">
        {gt({ context: "before the name of who gets a message" })`To`}
      </span>
      {canChange ? (
        <RoleRecipientSelect
          compact
          label={gt`Send to`}
          targets={targets}
          target={target}
          disabled={disabled}
          onChange={onChange}
        />
      ) : target ? (
        <RoleRecipient role={target} />
      ) : (
        <span dir="auto" className="min-w-0 truncate">
          @{fallback}
        </span>
      )}
    </div>
  );
}

function ActionError({ children }: { readonly children: ReactNode }) {
  return (
    <p role="alert" className="text-xs text-destructive-foreground wrap-anywhere">
      {children}
    </p>
  );
}

/** A handoff that waits for the person: send it, send it to someone else, or dismiss it. */
export function StudioSuggestion({
  source,
  roles: listed,
  disabled: locked,
  handoff: posted,
  showSource = false,
}: ActionProps & {
  readonly handoff: RoleHandoff;
  /** Names the sender where no message above the strip does. */
  readonly showSource?: boolean;
}) {
  const gt = useGT();
  const id = useId();
  const strip = useRef<HTMLElement | null>(null);
  const attach = useStableCallback((card: HTMLElement) => {
    strip.current = card;
    return () => {
      passFocusFrom(card);
      strip.current = null;
    };
  });
  // Two clicks can land before a render.
  const inFlight = useRef(false);
  const [expanded, setExpanded] = useState(false);
  const [redirect, setRedirect] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [decided, setDecided] = useState<RoleHandoff | null>(null);
  const designs = use(StudioDesignsContext);
  const { plain } = useStudioText();
  const control = useRoles({
    environmentId: source.environmentId,
    projectId: posted.projectId,
    threadId: posted.threadId,
  });
  const { team } = control;
  const live = team?.handoffs.find((handoff) => handoff.id === posted.id);
  // The room, the team and the answer arrive separately, and a decision is final.
  const handoff =
    [decided, live, posted].find((version) => version && version.status !== "pending") ??
    live ??
    posted;
  const roles = team?.roles ?? listed;

  const stripProps = {
    ref: attach,
    tabIndex: -1,
    "data-studio-suggestion": handoff.status,
    "aria-labelledby": `${id}-title`,
    className: stripClass,
  };
  if (handoff.status !== "pending") {
    const role = nameOf(roles, handoff.targetRoleId);
    return (
      <article {...stripProps}>
        <h4 id={`${id}-title`} className="sr-only">
          {gt`Message to @${{ role }}`}
        </h4>
        {handoff.status === "sent" ? (
          <SentLine handoff={handoff} roles={roles} onOpenThread={source.onOpenThread} />
        ) : (
          <p className="text-xs text-muted-foreground wrap-anywhere">
            {gt`Dismissed the message to @${{ role }}`}
          </p>
        )}
      </article>
    );
  }

  const targets = handoff.designSnapshotId
    ? team
      ? designBuilders(control.role, team, handoff.threadId)
      : []
    : roles.filter((role) => role.id !== handoff.sourceRoleId && !role.archived);
  const targetRoleId = redirect ?? handoff.targetRoleId;
  const target = roles.find((role) => role.id === targetRoleId);
  const recipient = { environmentId: source.environmentId, handoff, target };
  const inactive = team && inactiveHandoffRole({ ...handoff, targetRoleId }, team.roles);
  // An older host ignores the new recipient and would send to the first one.
  const canRedirect = team?.handoffRedirect === true && control.canOperate;
  const disabled = locked || team === null || control.busy || !control.canOperate;
  const summary = plain(handoff.summary, designs);
  const long = summary.length > 160 || summary.includes("\n");

  async function decide(decision: "approve" | "dismiss") {
    if (inFlight.current || disabled) return;
    inFlight.current = true;
    setFailed(false);
    const pressed = holdFocus(strip.current);
    const result = await control
      .decide({
        projectId: handoff.projectId,
        threadId: handoff.threadId,
        handoffId: handoff.id,
        decision,
        ...(decision === "approve" && {
          expectedSummary: handoff.summary,
          expectedTargetRoleId: handoff.targetRoleId,
          ...(canRedirect && targetRoleId !== handoff.targetRoleId && { targetRoleId }),
        }),
      })
      .finally(() => {
        inFlight.current = false;
      });
    settle(strip.current, pressed, () => (result ? setDecided(result) : setFailed(true)));
  }

  return (
    <article {...stripProps} aria-busy={control.busy}>
      <h4 id={`${id}-title`} className="sr-only">
        {gt`Message to @${{ role: nameOf(roles, targetRoleId) }}`}
      </h4>
      {showSource && (
        <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1 wrap-anywhere">
            {gt`From @${{ role: nameOf(roles, handoff.sourceRoleId) }}`}
          </span>
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={() => source.onOpenThread(handoff.threadId)}
          >
            {gt`Open chat`}
            <ArrowUpRightIcon aria-hidden />
          </Button>
        </div>
      )}
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
        <RecipientField
          target={target}
          targets={targets}
          fallback={targetRoleId}
          canChange={canRedirect}
          disabled={disabled}
          onChange={setRedirect}
        />
        <div className="ms-auto flex shrink-0 items-center gap-1 pointer-coarse:gap-3">
          <ApproveHandoffButton
            {...recipient}
            disabled={disabled || inactive !== null}
            noticeId={`${id}-protection`}
            describedBy={handoff.autoPaused ? `${id}-paused` : undefined}
            onApprove={() => void decide("approve")}
          />
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={disabled}
            onClick={() => void decide("dismiss")}
          >
            {gt({ context: "decline a proposed handoff" })`Dismiss`}
          </Button>
        </div>
      </div>
      <HandoffProtectionNotice {...recipient} id={`${id}-protection`} />
      {handoff.autoPaused && <HandoffPausedNote id={`${id}-paused`} />}
      <p
        id={`${id}-summary`}
        dir="auto"
        className={
          long && !expanded
            ? "line-clamp-2 text-xs text-muted-foreground wrap-anywhere"
            : "whitespace-pre-wrap text-xs text-muted-foreground wrap-anywhere"
        }
      >
        {summary}
      </p>
      {long && (
        <div>
          <Button
            data-studio-toggle=""
            size="xs"
            variant="ghost-muted"
            aria-expanded={expanded}
            aria-controls={`${id}-summary`}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? gt`Show less` : gt`Show full message`}
          </Button>
        </div>
      )}
      <DesignSwarmNote handoff={handoff} />
      <StudioReferences source={source} noteIds={handoff.noteIds} handoff={handoff} />
      {inactive && (
        <p className="text-xs text-warning-foreground wrap-anywhere">
          {gt`@${{ role: nameOf(roles, inactive) }} is not on this project's active team. Restore the role to send this.`}
        </p>
      )}
      {team && !control.canOperate && (
        <p className="text-xs text-muted-foreground">
          {gt`Only someone who can run agents here can answer this handoff.`}
        </p>
      )}
      {(failed || (!team && control.error)) && (
        <ActionError>{control.error ?? gt`The message was not updated. Try again.`}</ActionError>
      )}
    </article>
  );
}

/** Suggestions whose message is no longer in the timeline. */
export function StudioPending({
  environmentId,
  projectId,
  roles,
  pending,
  disabled,
  onOpenThread,
}: Omit<ActionProps, "source"> &
  Omit<StudioSource, "threadId"> & { readonly pending: readonly RoleHandoff[] }) {
  const gt = useGT();
  if (pending.length === 0) return null;
  return (
    <section
      data-studio-pending=""
      aria-label={gt`Earlier messages waiting for you`}
      className="flex max-h-[30dvh] min-w-0 flex-col gap-1.5 overflow-y-auto overscroll-contain"
    >
      <h3 className="text-xs font-medium text-muted-foreground">
        {gt`Earlier messages waiting for you`}
      </h3>
      {pending.map((handoff) => (
        <div key={handoff.id} className="shrink-0">
          <StudioSuggestion
            source={{ environmentId, projectId, threadId: handoff.threadId, onOpenThread }}
            roles={roles}
            disabled={disabled}
            handoff={handoff}
            showSource
          />
        </div>
      ))}
    </section>
  );
}

/** A saved design: open it, or have a role that writes code build it. */
export function StudioDesign({
  source,
  roles: listed,
  disabled: locked,
  design,
  reviser,
  suggestions,
}: ActionProps & {
  readonly design: NonNullable<StudioPost["designs"]>[number];
  readonly reviser?: ProjectRole | undefined;
  readonly suggestions: readonly RoleHandoff[];
}) {
  const gt = useGT();
  const strip = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const inFlight = useRef(false);
  const [choice, setChoice] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [delivered, setDelivered] = useState<RoleHandoff | null>(null);
  const { environmentId, projectId, threadId, onOpenThread } = source;
  const { id: designSnapshotId, number, title } = design;
  const configs = useServerConfigs();
  const features = useFeatures(environmentId);
  const control = useRoles({ environmentId, projectId, threadId });
  const { team } = control;
  // An older server would deliver the message without the design.
  const supported =
    configs.get(environmentId)?.environment.capabilities.designRoleHandoff === true &&
    control.canOperate;
  const builders = supported && team ? designBuilders(control.role, team, threadId) : [];
  const builder = builders.find((role) => role.id === choice) ?? builders[0];
  const canSwarm = builder && team ? canBuildWithSwarm(builder, team, features) : false;
  const own = (team?.handoffs ?? suggestions).filter(
    (handoff) => handoff.threadId === threadId && handoff.designSnapshotId === designSnapshotId,
  );
  const sent = delivered ?? own.find((handoff) => handoff.status === "sent");
  // Implement saves the handoff just before it sends it.
  const waiting = sending ? undefined : own.find((handoff) => handoff.status === "pending");
  const disabled = locked || sending || control.busy;

  async function implement(target: ProjectRole, designSwarm?: DesignSwarm) {
    if (inFlight.current || disabled) return;
    inFlight.current = true;
    setSending(true);
    setError(null);
    const pressed = holdFocus(strip.current) ?? more.current;
    let reason: string | null = null;
    const result = await control
      .sendMessage(
        {
          projectId,
          threadId,
          targetRoleId: target.id,
          summary: title
            ? gt`Implement “${{ name: title }}” (D${{ number }}) in this project.`
            : gt`Implement D${{ number }} in this project.`,
          designSnapshotId,
          ...(designSwarm && { designSwarm }),
        },
        {
          // Choosing another way after a failure replaces the unsent message, so only one can build.
          draftId: `design:${designSnapshotId}`,
          onError: (message) => {
            reason = message;
          },
        },
      )
      .catch(() => null)
      .finally(() => {
        inFlight.current = false;
      });
    settle(strip.current, pressed, () => {
      setSending(false);
      if (result) setDelivered(result);
      else setError(reason ?? gt`The design was not sent. Try again.`);
    });
  }

  return (
    <div ref={strip} tabIndex={-1} data-studio-design="" className={stripClass} aria-busy={sending}>
      <StudioDesignCard source={source} design={design} reviser={reviser} disabled={locked}>
        {!sent && !waiting && builder && (
          <div className="ms-auto flex min-w-0 max-w-full flex-wrap items-center gap-x-2 gap-y-1.5">
            <RecipientField
              target={builder}
              targets={builders}
              fallback={builder.id}
              canChange={builders.length > 1}
              disabled={disabled}
              onChange={setChoice}
            />
            <Button size="xs" disabled={disabled} onClick={() => void implement(builder)}>
              <HammerIcon aria-hidden />
              {sending
                ? gt`Sending…`
                : gt({ context: "button, has an agent build a saved design" })`Implement`}
            </Button>
            {canSwarm && (
              <Menu>
                <MenuTrigger
                  ref={more}
                  render={<Button size="icon-xs" variant="outline" />}
                  aria-label={gt`Choose how to implement D${{ number }}`}
                  disabled={disabled}
                >
                  <ChevronDownIcon aria-hidden />
                </MenuTrigger>
                <MenuPopup
                  align="end"
                  // Sending disables the trigger, so the card holds focus meanwhile.
                  finalFocus={() => (inFlight.current ? strip.current : true)}
                >
                  <DesignSwarmChoice
                    role={builder}
                    onImplement={(designSwarm) => void implement(builder, designSwarm)}
                  />
                </MenuPopup>
              </Menu>
            )}
          </div>
        )}
      </StudioDesignCard>
      {sent && (
        <SentLine handoff={sent} roles={team?.roles ?? listed} onOpenThread={onOpenThread} />
      )}
      {!sent && waiting && (
        <StudioSuggestion source={source} roles={listed} disabled={locked} handoff={waiting} />
      )}
      {error && !sent && <ActionError>{error}</ActionError>}
    </div>
  );
}
