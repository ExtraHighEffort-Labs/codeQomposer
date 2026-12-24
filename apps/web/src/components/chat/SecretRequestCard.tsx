import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { pipe } from "effect/Function";
import {
  secretRequestAnswerInput,
  secretRequestDisplay,
  secretRequestFailureMessage,
  secretRequestInputs,
  secretRequestLink,
  secretRequestPrivacyNote,
  secretRequestReference,
  configuredSecretSources,
  secretRequestValue,
  type SecretRequestInput,
  type SecretRequestItem,
  type SecretRequestReply,
  type SecretRequestSource,
} from "@t3tools/client-runtime/secret-request";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  AuthProvidersManageScope,
  type EnvironmentId,
  type OrchestrationV2ProjectedTurnItem,
  type SecretProviderId,
  type ServerSettings,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { hasFeatureFlag } from "@t3tools/client-runtime/state/server";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  CheckIcon,
  ExternalLinkIcon,
  EyeIcon,
  EyeOffIcon,
  KeyRoundIcon,
  LockIcon,
  LockKeyholeIcon,
  MinusIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useId, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";

import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { SecretSourceSelect } from "../settings/SecretSourceInput";
import { RequestCollapsed, RequestHeader, useRequestHandled } from "./RequestFrame";
import { WorkLogRow } from "./WorkLog";

export function SecretRequestCard(props: {
  readonly environmentId: EnvironmentId;
  readonly item: SecretRequestItem;
  readonly visibility: OrchestrationV2ProjectedTurnItem["visibility"];
}) {
  const { item } = props;
  const messages = useMessages();
  const display = secretRequestDisplay(item, props.visibility, messages);
  if (display.kind === "answered" || display.kind === "pending-elsewhere") {
    const Icon =
      display.kind === "pending-elsewhere"
        ? LockIcon
        : display.outcome === "saved"
          ? CheckIcon
          : MinusIcon;
    return (
      <WorkLogRow
        data-v2-item-type={item.type}
        icon={<Icon className="size-3.5 text-icon-muted" aria-hidden />}
        wrapLabel
        label={
          <>
            {item.label} · {display.label}
          </>
        }
      />
    );
  }
  return (
    <PendingSecretRequestForm
      key={JSON.stringify([props.environmentId, item.threadId, item.id])}
      environmentId={props.environmentId}
      item={item}
    />
  );
}

type FillSecret = (value: string) => boolean;
const pendingRequests = new Map<string, Set<FillSecret>>();

export function fillPendingSecretRequest(
  environmentId: EnvironmentId,
  threadId: string,
  value: string,
) {
  const requests = pendingRequests.get(`${environmentId}\u0000${threadId}`);
  return requests ? [...requests].reverse().some((fill) => fill(value)) : false;
}

const NO_SOURCES: ReadonlyArray<SecretRequestSource> = [];
const EMPTY_SECRET_PROVIDERS: ServerSettings["secretProviders"] = {};

function useSecretRequestSources(environmentId: EnvironmentId) {
  const configAtom = serverEnvironment.configValueAtom(environmentId);
  const supportsReferences = useAtomValue(
    configAtom,
    (config) =>
      hasFeatureFlag(config, "secretProviders") && config?.secretRequestReferences === true,
  );
  const secretProviders = useAtomValue(
    configAtom,
    (config) => config?.settings.secretProviders ?? EMPTY_SECRET_PROVIDERS,
  );
  const messages = useMessages();
  // The server accepts a reference answer only with this scope; without it the card is typed.
  const canUseReferences = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  return canUseReferences && supportsReferences
    ? configuredSecretSources(secretProviders, messages)
    : NO_SOURCES;
}

function PendingSecretRequestForm(props: {
  readonly environmentId: EnvironmentId;
  readonly item: SecretRequestItem;
}) {
  const { item } = props;
  const messages = useMessages();
  const gt = useGT();
  const record = useRequestHandled();
  const canAnswer = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const formId = useId();
  const errorId = useId();
  const privacyId = useId();
  const answer = useAtomCommand(serverEnvironment.answerSecretRequest, {
    label: "answer secret request",
    // The failure cause holds the request; keep it out of the console.
    reportFailure: false,
    reportDefect: false,
  });
  const multiple = item.fields !== undefined;
  // A reference answers one value, so a card with fields is always typed.
  const configuredSources = useSecretRequestSources(props.environmentId);
  const sources = multiple ? NO_SOURCES : configuredSources;
  const [sourceId, setSourceId] = useState<SecretProviderId | null>(() => sources[0]?.id ?? null);
  const source = sources.find((candidate) => candidate.id === sourceId) ?? null;
  const [values, setValues] = useState<Readonly<Record<string, string>>>({});
  const [reference, setReference] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Enter and click can both submit before a render.
  const inFlight = useRef(false);
  const inputs = secretRequestInputs(item, messages);
  const inputId = (index: number) => `${formId}-${index}`;
  const describedBy = error !== null ? `${privacyId} ${errorId}` : privacyId;
  const canSave =
    source === null
      ? secretRequestAnswerInput(item, { type: "save", values }) !== null
      : reference.trim().length > 0;

  const formRef = useRef<HTMLFormElement>(null);
  const fill = useEffectEvent((value: string) => {
    if (inFlight.current || source !== null || !canAnswer) return false;
    const index = inputs.findIndex(
      (input) => input.secret && !secretRequestValue(values, input.key).trim(),
    );
    const input = inputs[index];
    if (!input) return false;
    flushSync(() => {
      setCollapsed(false);
      setError(null);
      setValues((current) => ({ ...current, [input.key]: value }));
    });
    formRef.current?.ownerDocument.getElementById(inputId(index))?.focus();
    return true;
  });
  const requestKey = `${props.environmentId}\u0000${item.threadId}`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register the mounted request as a paste target for this thread
  useEffect(() => {
    const requests = pendingRequests.get(requestKey) ?? new Set<FillSecret>();
    const take = (value: string) => fill(value);
    pendingRequests.set(requestKey, requests.add(take));
    return () => {
      requests.delete(take);
      if (!requests.size) pendingRequests.delete(requestKey);
    };
  }, [requestKey]);

  const send = async (reply: SecretRequestReply) => {
    const input = secretRequestAnswerInput(item, reply);
    if (input === null || inFlight.current || !canAnswer) return;
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    // A password field that leaves the page with text in it can prompt to save a login,
    // so the card is emptied before it closes; a failed answer puts the values back.
    const typed = values;
    setValues({});
    const result = await answer({ environmentId: props.environmentId, input }).finally(() => {
      inFlight.current = false;
      setSubmitting(false);
    });
    if (result._tag === "Success") {
      setReference("");
      record({
        thread: scopeThreadRef(props.environmentId, item.threadId),
        requestId: item.id,
        kind: "secret",
      });
      return;
    }
    setValues(typed);
    if (!isAtomCommandInterrupted(result)) {
      pipe(
        squashAtomCommandFailure(result),
        (failure) => secretRequestFailureMessage(failure, messages),
        setError,
      );
    }
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (source === null) {
      void send({ type: "save", values });
    } else if (secretRequestReference(source, reference) === undefined) {
      setError(source.invalidReferenceMessage);
      document.getElementById(inputId(0))?.focus();
    } else {
      void send({ type: "reference", source, reference });
    }
  };

  const link = secretRequestLink(item);
  const field = (input: SecretRequestInput, index: number) => (
    <SecretRequestField
      key={input.key}
      id={inputId(index)}
      input={input}
      // A single input is labelled by the card title.
      label={multiple ? input.label : undefined}
      value={secretRequestValue(values, input.key)}
      disabled={submitting || !canAnswer}
      invalid={error !== null}
      describedBy={describedBy}
      onChange={(value) => {
        setValues((current) => ({ ...current, [input.key]: value }));
        setError(null);
      }}
    />
  );
  const chooseSource = (next: SecretProviderId | null) => {
    if (next !== sourceId) setReference("");
    setSourceId(next);
    setError(null);
  };
  if (collapsed)
    return (
      <div data-v2-item-type={item.type}>
        <RequestCollapsed kind="private" title={item.label} onExpand={() => setCollapsed(false)} />
      </div>
    );
  return (
    <section
      data-v2-item-type={item.type}
      className="cq-rq-card cq-rq-private"
      aria-busy={submitting}
      aria-labelledby={formId}
      onKeyDown={(event) => {
        if (
          event.key !== "Escape" ||
          submitting ||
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
      <RequestHeader
        kind="private"
        onCollapse={submitting ? undefined : () => setCollapsed(true)}
      />
      <form
        ref={formRef}
        className="cq-rq-page"
        onSubmit={onSubmit}
        autoComplete="off"
        // Leave focus alone while selecting a reason or opening a reference provider.
        onClick={(event) => {
          if (!(event.target instanceof Element) || !event.currentTarget.contains(event.target))
            return;
          if (event.target.closest("input, button, a, label, [role=combobox]")) return;
          const ownerDocument = event.currentTarget.ownerDocument;
          if (ownerDocument.defaultView?.getSelection()?.isCollapsed === false) return;
          const empty = inputs.findIndex((input) => !secretRequestValue(values, input.key).trim());
          ownerDocument.getElementById(inputId(Math.max(empty, 0)))?.focus();
        }}
      >
        <h2 id={formId} dir="auto" className="cq-rq-title" tabIndex={-1}>
          {multiple || source !== null ? (
            item.label
          ) : (
            <label htmlFor={inputId(0)}>{item.label}</label>
          )}
        </h2>
        {item.reason.trim() && (
          <p dir="auto" className="cq-rq-copy">
            {item.reason}
          </p>
        )}
        {link !== null && (
          <div className="rq-access-reference">
            <a href={link.href} target="_blank" rel="noopener noreferrer">
              <T>
                Open <Var>{link.host}</Var>
              </T>
              <ExternalLinkIcon size={14} aria-hidden />
            </a>
            {item.url !== undefined && <span>{item.url}</span>}
          </div>
        )}
        {sources.length > 0 && (
          <div className="rq-access-source">
            <button
              type="button"
              aria-pressed={source !== null}
              disabled={submitting || !canAnswer}
              onClick={() => chooseSource(source?.id ?? sources[0]?.id ?? null)}
            >
              <T>Vault reference</T>
            </button>
            <button
              type="button"
              aria-pressed={source === null}
              disabled={submitting || !canAnswer}
              onClick={() => chooseSource(null)}
            >
              <T>Masked value</T>
            </button>
          </div>
        )}
        <div className="rq-access-fields">
          {source === null ? (
            inputs.map(field)
          ) : (
            <div className="rq-access-field">
              <span className="rq-access-label">
                <label htmlFor={inputId(0)}>{gt`Saved reference`}</label>
                <span>{source.label}</span>
                {sources.length > 1 && (
                  <SecretSourceSelect
                    value={source.id}
                    sources={sources}
                    label={item.label}
                    disabled={submitting || !canAnswer}
                    onValueChange={chooseSource}
                  />
                )}
              </span>
              <div className="rq-access-input">
                <KeyRoundIcon size={17} aria-hidden />
                <Input
                  id={inputId(0)}
                  font="mono"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  placeholder={source.referencePlaceholder}
                  value={reference}
                  disabled={submitting || !canAnswer}
                  aria-invalid={error !== null || undefined}
                  aria-describedby={describedBy}
                  onChange={(event) => {
                    setReference(event.currentTarget.value);
                    setError(null);
                  }}
                />
              </div>
            </div>
          )}
        </div>
        <p id={privacyId} className="rq-access-note">
          <ShieldCheckIcon size={15} aria-hidden />
          <span>{secretRequestPrivacyNote(item, messages)}</span>
        </p>
        {error !== null && (
          <p id={errorId} role="alert" className="rq-access-error">
            {error}
          </p>
        )}
        {canAnswer ? (
          <footer className="cq-rq-actions">
            <button
              type="button"
              className="cq-rq-secondary rq-access-decline"
              disabled={submitting}
              onClick={() => void send({ type: "decline" })}
            >
              <T>Decline</T>
            </button>
            <button type="submit" className="cq-rq-primary" disabled={submitting || !canSave}>
              <LockKeyholeIcon size={15} aria-hidden />
              {source === null ? gt`Save securely` : gt`Use reference`}
            </button>
          </footer>
        ) : (
          <p role="status" className="rq-access-note">
            {gt`View only. Respond from a session with permission.`}
          </p>
        )}
      </form>
    </section>
  );
}

function SecretRequestField(props: {
  readonly id: string;
  readonly input: SecretRequestInput;
  readonly label: string | undefined;
  readonly value: string;
  readonly disabled: boolean;
  readonly invalid: boolean;
  readonly describedBy: string;
  readonly onChange: (value: string) => void;
}) {
  const { input } = props;
  const gt = useGT();
  const [revealed, setRevealed] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const masked = input.secret && (!revealed || props.disabled);
  const toggleRevealed = () => {
    const field = inputRef.current;
    const start = field?.selectionStart ?? null;
    const end = field?.selectionEnd ?? null;
    flushSync(() => setRevealed((current) => !current));
    // After a click changes a focused input's type, Chromium moves the caret to the
    // start unless the new type is laid out before the selection is restored.
    field?.getBoundingClientRect();
    field?.setSelectionRange(start, end);
  };
  const control = (
    <InputGroup>
      {input.secret && (
        <InputGroupAddon align="inline-start">
          <LockKeyholeIcon size={16} aria-hidden />
        </InputGroupAddon>
      )}
      <InputGroupInput
        ref={inputRef}
        id={props.id}
        // A CSS-masked text field still exposes its value to screen readers.
        type={masked ? "password" : "text"}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        data-1p-ignore
        data-lpignore="true"
        data-bwignore
        // Edge adds its own reveal button to password inputs; this field has its own toggle.
        className="[&_input::-ms-reveal]:hidden"
        placeholder={input.placeholder}
        value={props.value}
        disabled={props.disabled}
        aria-invalid={props.invalid || undefined}
        aria-describedby={props.describedBy}
        onChange={(event) => props.onChange(event.currentTarget.value)}
      />
      {input.secret ? (
        <InputGroupAddon align="inline-end">
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Show ${{ label: input.label }}`}
            aria-pressed={!masked}
            disabled={props.disabled}
            // Keep focus, and the caret, in the input.
            onMouseDown={(event) => event.preventDefault()}
            onClick={toggleRevealed}
          >
            {revealed ? <EyeOffIcon aria-hidden /> : <EyeIcon aria-hidden />}
          </Button>
        </InputGroupAddon>
      ) : null}
    </InputGroup>
  );
  return (
    <div className="rq-access-field">
      {props.label !== undefined && (
        <label htmlFor={props.id} className="rq-access-label">
          {props.label}
        </label>
      )}
      {control}
    </div>
  );
}
