import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { pipe } from "effect/Function";
import { useAtomValue } from "@effect/atom-react";
import {
  ANOTHER_ADDRESS,
  linkDestination,
  type LinkableMachine,
  linkRequestAnswerInput,
  linkRequestDefaultAccess,
  linkRequestDisplay,
  linkRequestFailureMessage,
  linkRequestInitialMachine,
  type LinkRequestItem,
  type LinkPairingInput,
  linkPairing,
  staleLinkChoices,
  linkRequestTarget,
  linkRequestTargetName,
  rankMachinesByHint,
} from "@t3tools/client-runtime/link-request";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthAccessWriteScope,
  AuthMcpClientAccess,
  type EnvironmentId,
  type OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CheckIcon,
  LaptopIcon,
  Link2Icon,
  LinkIcon,
  MinusIcon,
  MonitorIcon,
  XIcon,
} from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";

import { useEnvironment } from "../../state/environments";
import {
  useEnvironmentScope,
  usePreparedConnection,
  useEnvironmentScopeDenied,
} from "../../state/session";
import { mintPairingCodeOn } from "../../state/peerPairingCode";
import { peerLinkEnvironment, useLinkableMachines } from "../../state/peerLinks";
import { useAtomCommand } from "../../state/use-atom-command";
import { accessConfig } from "../auth/ConnectAgentSurface";
import { ENVIRONMENT_MACHINE_KIND_LABELS } from "../EnvironmentMachineIcon";
import {
  LinkAddressWarning,
  LinkMachineBadge,
  LinkPairingWait,
} from "../settings/LinkMachineSelect";
import { Input } from "../ui/input";
import { linkRequestProgress, type LinkStep } from "./LinkRequestCard.logic";
import { RequestCollapsed, RequestHeader, useRequestHandled } from "./RequestFrame";
import { WorkLogRow } from "./WorkLog";

/** Whether the agent left the machine for the user to pick. */
const picksMachine = (item: LinkRequestItem) =>
  item.environmentId === undefined && item.url === undefined;

export function LinkRequestCard(props: {
  readonly environmentId: EnvironmentId;
  readonly item: LinkRequestItem;
  readonly visibility: OrchestrationV2ProjectedTurnItem["visibility"];
}) {
  const { item } = props;
  const messages = useMessages();
  const display = linkRequestDisplay(
    item,
    props.visibility,
    (access: AuthMcpClientAccess) => messages(accessConfig[access].label),
    messages,
  );
  if (display.kind === "answered" || display.kind === "pending-elsewhere") {
    const Icon =
      display.kind === "pending-elsewhere"
        ? LinkIcon
        : display.outcome === "linked"
          ? CheckIcon
          : display.outcome === "failed"
            ? XIcon
            : MinusIcon;
    return (
      <WorkLogRow
        data-v2-item-type={item.type}
        icon={<Icon className="size-3.5 text-icon-muted" aria-hidden />}
        label={display.label}
      />
    );
  }
  return (
    <PendingLinkRequest
      key={JSON.stringify([props.environmentId, item.threadId, item.id])}
      environmentId={props.environmentId}
      item={item}
    />
  );
}

function PendingLinkRequest(props: {
  readonly environmentId: EnvironmentId;
  readonly item: LinkRequestItem;
}) {
  const { item } = props;
  const gt = useGT();
  const messages = useMessages();
  const record = useRequestHandled();
  const headingId = useId();
  const [busy, setBusy] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const focusStep = useRef(false);
  const [step, setStep] = useState<LinkStep>("intro");
  const canAnswer = useAtomValue(
    peerLinkEnvironment.answerRequest.permissionAtom(props.environmentId),
  );
  const host = useEnvironment(props.environmentId)?.label ?? gt`This environment`;
  const pickMachine = picksMachine(item);
  const listed = useLinkableMachines(
    props.environmentId,
    canAnswer && step !== "intro" && !collapsed,
  );
  const machines = rankMachinesByHint(listed, item.hint);
  // Null until the user picks; until then the hint's best match is picked.
  const [choice, setChoice] = useState<string | null>(null);
  const [address, setAddress] = useState(item.url ?? "");
  const [access, setAccess] = useState<AuthMcpClientAccess>(() => linkRequestDefaultAccess(item));
  // Kept with the target it was pasted for, so it never goes to another machine or address.
  const [pasted, setPasted] = useState({ key: "", code: "" });
  // The target the user chose to paste a code for while this app could not create one.
  const [manualFor, setManualFor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Ask for a manual code if automatic pairing failed for this machine.
  const [mintFailed, setMintFailed] = useState<ReadonlySet<EnvironmentId>>(new Set());
  // Enter then a click can both run before a re-render; this guard is synchronous.
  const inFlight = useRef(false);
  const answer = useAtomCommand(peerLinkEnvironment.answerRequest, {
    label: "answer link request",
    // The failure cause holds the request, and with it the code; keep it out of the console.
    reportFailure: false,
    reportDefect: false,
  });
  const selected = choice ?? linkRequestInitialMachine(item, machines);
  const target = linkRequestTarget(item, machines, selected, messages);
  const targetName =
    target.kind === "machine" ? target.label : linkRequestTargetName(item, messages);
  // Without a catalog entry or an address, the name is the generic "a machine".
  const unnamed =
    item.url === undefined &&
    !(
      target.kind === "machine" &&
      machines.some((machine) => machine.environmentId === target.environmentId)
    );
  const targetId = target.kind === "machine" ? target.environmentId : null;
  const prepared = usePreparedConnection(targetId);
  const mayMint = useEnvironmentScope(targetId, AuthAccessWriteScope);
  const mintDenied = useEnvironmentScopeDenied(targetId, AuthAccessWriteScope);
  const needsAddress =
    target.kind === "address" || (target.kind === "machine" && target.urls.length === 0);
  const machine = machines.find((candidate) => candidate.environmentId === targetId);
  const targetKey = `${targetId ?? target.kind}\n${needsAddress ? address.trim() : ""}`;
  const pairingCode = pasted.key === targetKey ? pasted.code : "";
  const failedHere = targetId !== null && mintFailed.has(targetId);
  const pairingInput = {
    machine,
    needsAddress,
    prepared: Option.isSome(prepared),
    access: mayMint ? "granted" : mintDenied ? "denied" : "pending",
    mintFailed: failedHere,
    pasted: pairingCode.trim().length > 0,
    pasteChosen: manualFor === targetKey,
  } satisfies LinkPairingInput;
  const pairing = linkPairing(pairingInput);
  // Dropped during render, keyed off the machine's own state rather than the form shown.
  const stale = staleLinkChoices(pairingInput);
  if (stale.mintFailed) {
    setMintFailed((failed) => new Set([...failed].filter((id) => id !== targetId)));
    setError(null);
  }
  if (stale.pasteChosen) setManualFor(null);
  const canMint = pairing.kind === "mint";
  const waiting = pairing.kind === "checking" || pairing.kind === "unavailable" ? pairing : null;
  // An address the agent gave is already filled in; only one the user must type is asked for.
  const asksAddress = needsAddress && item.url === undefined;
  const useExisting = target.kind === "machine" && target.linked;
  const machineReady =
    target.kind !== "none" && (useExisting || !needsAddress || address.trim().length > 0);
  const ready = machineReady && (useExisting || canMint || pairingCode.trim().length > 0);

  const progress = linkRequestProgress({
    step,
    pickMachine,
    asksAddress,
    useExisting,
    machineReady,
    ready,
  });
  const { current } = progress;

  const moveTo = (next: LinkStep) => {
    if (inFlight.current) return;
    if (current === "machine" && next !== "intro") setChoice(selected);
    setStep(next);
    setError(null);
    focusStep.current = true;
  };

  const cancel = () => {
    if (inFlight.current) return;
    setChoice(null);
    setAddress(item.url ?? "");
    setAccess(linkRequestDefaultAccess(item));
    setPasted({ key: "", code: "" });
    setManualFor(null);
    setMintFailed(new Set());
    moveTo("intro");
  };

  // Settles to the answer to send, an error to show, or nothing to do.
  const prepareAnswer = async () => {
    if (target.kind === "none") return null;
    if (target.kind === "machine" && target.linked) {
      return linkRequestAnswerInput(item, {
        type: "use-existing",
        environmentId: target.environmentId,
      });
    }
    let code = pairingCode;
    if (canMint && targetId !== null) {
      const minted = await mintPairingCodeOn(targetId, access);
      if (Result.isFailure(minted)) {
        focusStep.current = true;
        setStep("access");
        setMintFailed((failed) => new Set(failed).add(targetId));
        setError(linkRequestFailureMessage(minted.failure, messages));
        return null;
      }
      code = minted.success;
    }
    return linkRequestAnswerInput(item, {
      type: "link",
      target: target.kind === "machine" && target.urls.length > 0 ? target : { url: address },
      access,
      pairingCode: code,
    });
  };

  const submit = async (decision: "link" | "decline") => {
    if (!canAnswer || inFlight.current) return;
    if (decision === "link" && (current !== "review" || !ready)) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    const respond = async () => {
      const input =
        decision === "decline"
          ? linkRequestAnswerInput(item, { type: "decline" })
          : await prepareAnswer();
      if (input === null) return;
      const result = await answer({ environmentId: props.environmentId, input });
      if (result._tag === "Success") {
        setPasted({ key: "", code: "" });
        record({
          thread: scopeThreadRef(props.environmentId, item.threadId),
          requestId: item.id,
          kind: "link",
        });
        return;
      }
      if (!isAtomCommandInterrupted(result)) {
        pipe(
          squashAtomCommandFailure(result),
          (failure) => linkRequestFailureMessage(failure, messages),
          setError,
        );
      }
    };
    return respond().finally(() => {
      inFlight.current = false;
      setBusy(false);
    });
  };

  const intro =
    item.url === undefined
      ? gt`Link a machine to this environment`
      : gt`Link ${{ target: linkRequestTargetName(item, messages) }} to this environment`;
  const title = !canAnswer
    ? gt`Access management required`
    : {
        intro,
        machine: gt`Which machine should connect?`,
        access: gt`What can agents do there?`,
        review: gt`Review the connection`,
      }[current];
  const destination = needsAddress && !useExisting ? linkDestination(address) : targetName;
  const changeMachine = (next: string) => {
    setStep("machine");
    setChoice(next);
    setAddress(item.url ?? "");
    setPasted({ key: "", code: "" });
    setAccess(linkRequestDefaultAccess(item));
    setError(null);
  };

  if (collapsed)
    return (
      <div data-v2-item-type={item.type}>
        <RequestCollapsed kind="machine" title={intro} onExpand={() => setCollapsed(false)} />
      </div>
    );

  return (
    <section
      data-v2-item-type={item.type}
      className="cq-rq-card cq-rq-machine"
      aria-labelledby={headingId}
      aria-busy={busy}
      onKeyDown={(event) => {
        if (
          event.key !== "Escape" ||
          busy ||
          event.repeat ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing
        )
          return;
        if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
        event.stopPropagation();
        event.preventDefault();
        setCollapsed(true);
      }}
    >
      <RequestHeader kind="machine" onCollapse={busy ? undefined : () => setCollapsed(true)}>
        {canAnswer && current !== "intro" && (
          <span className="rq-access-stage" role="status">
            {gt`${{ step: progress.index }} of ${{ count: progress.count }} · ${{
              label:
                current === "machine"
                  ? gt({ context: "wizard step title" })`Machine`
                  : current === "access"
                    ? gt({ context: "wizard step title" })`Access`
                    : gt`Review`,
            }}`}
          </span>
        )}
      </RequestHeader>
      <form
        key={current}
        className="cq-rq-page"
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          if (canAnswer && progress.next !== undefined) moveTo(progress.next);
        }}
      >
        <h2
          className="cq-rq-title"
          id={headingId}
          tabIndex={-1}
          ref={(node) => {
            if (!node || !focusStep.current) return;
            focusStep.current = false;
            node.focus({ preventScroll: true });
            node.scrollIntoView({ block: "nearest" });
          }}
        >
          {title}
        </h2>
        {(!canAnswer || current === "intro") && item.reason.trim() && (
          <p className="cq-rq-copy">{item.reason}</p>
        )}
        {!canAnswer ? (
          <p className="cq-rq-copy">
            <T>Only a session that manages access here can answer this.</T>
          </p>
        ) : (
          <>
            {current === "intro" && (
              <div className="rq-access-flow">
                <MonitorIcon size={24} aria-hidden />
                <strong>{host}</strong>
                <span aria-hidden />
                <ArrowRightIcon size={15} aria-hidden />
                <LaptopIcon size={24} aria-hidden />
                <strong>{pickMachine ? gt`Choose machine` : targetName}</strong>
              </div>
            )}
            {current === "machine" && (
              <>
                {pickMachine && (
                  <MachinePicker
                    machines={machines}
                    value={selected}
                    disabled={busy}
                    onChange={changeMachine}
                  />
                )}
                {asksAddress && !useExisting && (
                  <label className="rq-access-field">
                    <span className="rq-access-label">
                      <T>Address</T>
                    </span>
                    <Input
                      value={address}
                      onChange={(event) => {
                        setStep("machine");
                        setAddress(event.target.value);
                        setPasted({ key: "", code: "" });
                        setError(null);
                      }}
                      placeholder="https://machine.tailnet.ts.net"
                      disabled={busy}
                      nativeInput
                      spellCheck={false}
                    />
                    {target.kind === "machine" && (
                      <span className="rq-access-note">
                        {unnamed ? (
                          <T>
                            This app has no address for a machine that another machine can reach.
                            Enter its https or Tailscale address.
                          </T>
                        ) : (
                          <T>
                            This app has no address for <Var>{target.label}</Var> that another
                            machine can reach. Enter its https or Tailscale address.
                          </T>
                        )}
                      </span>
                    )}
                  </label>
                )}
                {/* Reconnecting may find an address, so it is offered beside the address field. */}
                {asksAddress && !machineReady && waiting !== null && machine !== undefined && (
                  <LinkPairingWait machine={machine} pairing={waiting} disabled={busy} />
                )}
              </>
            )}
            {current === "access" && (
              <>
                {!needsAddress && (
                  <p className="cq-rq-copy">
                    {targetName}
                    {item.url !== undefined && <> · {linkDestination(item.url)}</>}
                  </p>
                )}
                {needsAddress && (
                  <div className="rq-access-warning">
                    <LinkAddressWarning address={address} />
                  </div>
                )}
                {canMint ? null : waiting !== null && machine !== undefined ? (
                  <LinkPairingWait
                    machine={machine}
                    pairing={waiting}
                    disabled={busy}
                    onUseCode={() => setManualFor(targetKey)}
                  />
                ) : (
                  <label className="rq-access-field">
                    <span className="rq-access-label">
                      <T>Pairing code</T>
                    </span>
                    <Input
                      data-broadcast-field
                      value={pairingCode}
                      onChange={(event) => {
                        setStep("access");
                        setPasted({ key: targetKey, code: event.target.value });
                        setError(null);
                      }}
                      placeholder={gt`Paste the code`}
                      disabled={busy}
                      autoComplete="one-time-code"
                      nativeInput
                      spellCheck={false}
                    />
                    {pairing.kind === "manual" && pairing.denied && (
                      <span className="rq-access-note">
                        <T>
                          Your session on <Var>{targetName}</Var> cannot create pairing codes.
                        </T>
                      </span>
                    )}
                    <span className="rq-access-note">
                      {unnamed ? (
                        <T>
                          Create a link on a machine: Settings → Sharing and access → Authorized
                          clients → Create link, then paste its code here.
                        </T>
                      ) : (
                        <T>
                          Create a link on <Var>{targetName}</Var>: Settings → Sharing and access →
                          Authorized clients → Create link, then paste its code here.
                        </T>
                      )}
                    </span>
                  </label>
                )}
                <fieldset className="cq-rq-options" disabled={busy} aria-labelledby={headingId}>
                  {AuthMcpClientAccess.literals.map((option) => {
                    const entry = accessConfig[option];
                    return (
                      <LinkOption
                        key={option}
                        value={option}
                        selected={access === option}
                        label={messages(entry.label)}
                        description={messages(entry.description)}
                        onSelect={() => {
                          setStep("access");
                          setAccess(option);
                          setError(null);
                        }}
                      />
                    );
                  })}
                </fieldset>
                <p className="rq-access-note">
                  <T>
                    An agent never gets more access there than its own mode here. Below full access,
                    it can change only conversations this link started, not that machine's own
                    conversations, projects or settings.
                  </T>
                </p>
              </>
            )}
            {current === "review" && (
              <>
                <dl className="cq-rq-summary">
                  <div>
                    <dt>
                      <T>From</T>
                    </dt>
                    <dd>{host}</dd>
                  </div>
                  <div>
                    <dt>
                      <T>Destination</T>
                    </dt>
                    <dd>
                      {destination}
                      {item.url !== undefined && target.kind === "machine" && (
                        <> · {linkDestination(item.url)}</>
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>
                      <T>Access</T>
                    </dt>
                    <dd>
                      {useExisting ? gt`Use this link` : messages(accessConfig[access].label)}
                    </dd>
                  </div>
                </dl>
                {useExisting ? (
                  <p className="rq-access-note">
                    <T>
                      This environment is already linked to <Var>{targetName}</Var>. The agent can
                      use that link as it is; change its access in Settings → Connections.
                    </T>
                  </p>
                ) : (
                  <>
                    {needsAddress && (
                      <div className="rq-access-warning">
                        <LinkAddressWarning address={address} />
                      </div>
                    )}
                    <p className="rq-access-note">{messages(accessConfig[access].description)}</p>
                    <p className="rq-access-note">
                      {gt`Revoke it in that machine's Sharing and access.`}
                    </p>
                  </>
                )}
              </>
            )}
            {error !== null && (
              <p className="rq-access-error" role="alert">
                {error}
              </p>
            )}
            <footer className="cq-rq-actions">
              {current === "intro" ? (
                <button
                  className="cq-rq-secondary rq-access-decline"
                  type="button"
                  disabled={busy}
                  onClick={() => void submit("decline")}
                >
                  <T>Decline</T>
                </button>
              ) : (
                <>
                  <button
                    className="cq-rq-secondary rq-access-back"
                    type="button"
                    disabled={busy}
                    onClick={() => moveTo(progress.previous)}
                  >
                    <ArrowLeftIcon size={14} aria-hidden />
                    <T>Back</T>
                  </button>
                  <button
                    className="cq-rq-secondary"
                    type="button"
                    disabled={busy}
                    onClick={cancel}
                  >
                    <T>Cancel</T>
                  </button>
                </>
              )}
              {current === "review" ? (
                <button
                  className="cq-rq-primary"
                  type="button"
                  disabled={busy || !ready}
                  onClick={() => void submit("link")}
                >
                  {busy ? gt`Linking…` : useExisting ? gt`Use this link` : gt`Link machine`}
                  <Link2Icon size={15} aria-hidden />
                </button>
              ) : (
                <button className="cq-rq-primary" type="submit" disabled={busy || !progress.next}>
                  {current === "intro"
                    ? pickMachine
                      ? gt`Choose machine`
                      : gt`Review link`
                    : gt`Continue`}
                  <ArrowRightIcon size={16} aria-hidden />
                </button>
              )}
            </footer>
          </>
        )}
      </form>
    </section>
  );
}

function MachinePicker(props: {
  readonly machines: ReadonlyArray<LinkableMachine>;
  readonly value: string | null;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  return (
    <fieldset className="cq-rq-options" disabled={props.disabled}>
      <legend className="sr-only">
        {gt({ context: "label for a list of machines to choose from" })`Machine`}
      </legend>
      {props.machines.map((machine) => (
        <LinkOption
          key={machine.environmentId}
          selected={props.value === machine.environmentId}
          value={machine.environmentId}
          onSelect={() => props.onChange(machine.environmentId)}
          label={machine.label}
          description={messages(ENVIRONMENT_MACHINE_KIND_LABELS[machine.machine])}
          badge={<LinkMachineBadge machine={machine} />}
        />
      ))}
      <LinkOption
        selected={props.value === ANOTHER_ADDRESS}
        value={ANOTHER_ADDRESS}
        onSelect={() => props.onChange(ANOTHER_ADDRESS)}
        label={gt`Another address…`}
      />
    </fieldset>
  );
}

function LinkOption(props: {
  readonly selected: boolean;
  readonly value: string;
  readonly onSelect: () => void;
  readonly label: string;
  readonly description?: string;
  readonly badge?: ReactNode;
}) {
  return (
    <div className="cq-rq-option" data-selected={props.selected}>
      <label className="cq-rq-choice">
        <input
          type="radio"
          name="link"
          className="sr-only"
          value={props.value}
          checked={props.selected}
          onChange={props.onSelect}
        />
        <span className="cq-rq-check" aria-hidden>
          {props.selected && <CheckIcon size={13} />}
        </span>
        <span>
          <strong dir="auto">{props.label}</strong>
          {props.description && <small>{props.description}</small>}
        </span>
        {props.badge}
      </label>
    </div>
  );
}
