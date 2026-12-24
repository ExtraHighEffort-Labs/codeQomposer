/* oxlint-disable shadcn/no-unknown-classes -- These classes belong to the lazy First Light stylesheet. */
import { ProviderDriverKind, type ProviderInstanceId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  AlertCircle,
  ArrowRight,
  Check,
  ExternalLink,
  Info,
  Monitor,
  Plus,
  RefreshCw,
  Terminal,
} from "lucide-react";
import { useRef } from "react";

import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { ClaudeAI, OpenAI } from "../Icons";
import {
  defaultFirstLightAction,
  resolveFirstLightAlternative,
  resolveFirstLightKeyboardNextId,
  resolveFirstLightSelectedId,
  type FirstLightAgentActionKind,
  type FirstLightAgentItem,
  type FirstLightAgentStatus,
} from "./FirstLightAgents.logic";
import "./FirstLightAgents.css";

interface FirstLightAgentNotice {
  readonly id: string;
  readonly tone: "info" | "problem";
  readonly text: string;
  readonly actionLabel?: string | undefined;
  readonly onAction?: (() => void) | undefined;
}

interface FirstLightAgentListProps {
  readonly machine: string;
  readonly user: string | null;
  readonly agents: ReadonlyArray<FirstLightAgentItem>;
  readonly selectedId: ProviderInstanceId | null;
  readonly alternativeId?: ProviderInstanceId | null | undefined;
  readonly checking?: boolean | undefined;
  readonly busy?: boolean | undefined;
  readonly notices?: ReadonlyArray<FirstLightAgentNotice> | undefined;
  readonly onSelect: (instanceId: ProviderInstanceId) => void;
  readonly onPrimary: (agent: FirstLightAgentItem) => void;
  readonly onUseAlternative?: ((agent: FirstLightAgentItem) => void) | undefined;
  readonly onSecondaryAction?: ((agent: FirstLightAgentItem) => void) | undefined;
  readonly onMore: () => void;
}

const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const CODEX_DRIVER = ProviderDriverKind.make("codex");

function ProviderMark({ agent }: { readonly agent: FirstLightAgentItem }) {
  if (agent.driver === CODEX_DRIVER) {
    return (
      <span className="ap-plogo ap-dark" aria-hidden="true">
        <OpenAI className="size-4" />
      </span>
    );
  }
  if (agent.driver === CLAUDE_DRIVER) {
    return (
      <span className="ap-plogo" aria-hidden="true">
        <ClaudeAI className="size-5" />
      </span>
    );
  }
  return (
    <span className="ap-plogo" aria-hidden="true">
      <ProviderInstanceIcon
        driverKind={agent.driver}
        displayName={agent.name}
        acpRegistryAgentId={agent.acpRegistryAgentId}
        acpRegistryIconUrl={agent.iconUrl}
        iconClassName="size-[18px]"
      />
    </span>
  );
}

function statusClassName(status: FirstLightAgentStatus): string {
  if (status === "ready") return "ap-stat ap-ok";
  if (
    status === "signIn" ||
    status === "missing" ||
    status === "attention" ||
    status === "outdated" ||
    status === "failed"
  ) {
    return "ap-stat ap-warn";
  }
  if (status === "checking") return "ap-stat ap-p3-stat-busy";
  return "ap-stat";
}

function ActionIcon({ action }: { readonly action: FirstLightAgentActionKind }) {
  if (action === "continue") {
    return <ArrowRight size={16} strokeWidth={1.8} aria-hidden="true" />;
  }
  if (action === "install") {
    return <Terminal size={16} strokeWidth={1.8} aria-hidden="true" />;
  }
  if (action === "recheck") {
    return <RefreshCw size={16} strokeWidth={1.8} aria-hidden="true" />;
  }
  if (action === "signIn" || action === "setup" || action === "more") {
    return <ExternalLink size={16} strokeWidth={1.8} aria-hidden="true" />;
  }
  return null;
}

/** Pure A3 sign-in view that accepts plain fixtures and callbacks for offline demos. */
export function FirstLightAgentList({
  machine,
  user,
  agents,
  selectedId,
  alternativeId,
  checking = false,
  busy = false,
  notices = [],
  onSelect,
  onPrimary,
  onUseAlternative,
  onSecondaryAction,
  onMore,
}: FirstLightAgentListProps) {
  const gt = useGT();
  const rowButtonRefs = useRef(new Map<ProviderInstanceId, HTMLButtonElement>());
  const resolvedSelectedId = resolveFirstLightSelectedId(agents, selectedId);
  const selectedAgent = agents.find((agent) => agent.instanceId === resolvedSelectedId) ?? null;
  const alternativeAgent = resolveFirstLightAlternative(agents, resolvedSelectedId, alternativeId);
  const trimmedUser = user?.trim() || null;

  const defaultStatusLabel = (status: FirstLightAgentStatus) => {
    switch (status) {
      case "ready":
        return gt`Connected`;
      case "checking":
        return gt`Checking…`;
      case "signIn":
        return gt`Needs sign-in`;
      case "missing":
        return gt`Not installed`;
      case "attention":
        return gt`Needs attention`;
      case "outdated":
        return gt`Update needed`;
      case "failed":
        return gt`Check failed`;
      case "disabled":
        return gt`Turned off`;
      case "unsupported":
        return gt`Not supported here`;
    }
  };

  const defaultSteps = (agent: FirstLightAgentItem, action: FirstLightAgentActionKind) => {
    const shortName = agent.shortName ?? agent.name;
    if (agent.status === "checking") {
      return [
        gt`Checking whether ${{ provider: agent.name }} is ready on ${{ machine }}.`,
        gt`No prompt is sent during this check.`,
      ];
    }
    if (agent.status === "signIn") {
      if (action === "setup") {
        return [
          gt`Choose ChatGPT sign-in or your existing ${{ provider: shortName }} CLI.`,
          gt`Come back here. ${{ provider: agent.name }} uses that session.`,
        ];
      }
      if (action === "more") {
        return [
          gt`Sign in using the ${{ provider: agent.name }} CLI on ${{ machine }}.`,
          gt`Return here and recheck, or open setup options.`,
        ];
      }
      return [
        gt`Your browser opens to sign in with ${{ provider: shortName }}.`,
        gt`Come back here. ${{ provider: agent.name }} uses that session.`,
      ];
    }
    if (agent.status === "missing") {
      if (action === "setup") {
        return [
          gt`Choose ChatGPT sign-in or install your existing ${{ provider: shortName }} CLI.`,
          gt`Come back here once sign-in finishes.`,
        ];
      }
      if (action === "install") {
        return [
          gt`Open the setup terminal to install ${{ provider: agent.name }}.`,
          gt`Press Enter to run the install command, then sign in.`,
        ];
      }
      return [
        gt`Install the ${{ provider: agent.name }} CLI on ${{ machine }} and sign in there.`,
        gt`Return here and recheck, or open setup options.`,
      ];
    }
    if (agent.status === "failed") {
      return [
        gt`The ${{ provider: agent.name }} CLI check did not succeed on ${{ machine }}.`,
        gt`Recheck once ready, or open setup options.`,
      ];
    }
    if (agent.status === "outdated") {
      return [
        gt`This ${{ provider: agent.name }} CLI version needs an update.`,
        gt`Open setup options to update it, or choose another agent.`,
      ];
    }
    if (agent.status === "attention") {
      return [
        gt`Review ${{ provider: agent.name }} sign-in or CLI path details.`,
        gt`Open setup options, or choose another agent.`,
      ];
    }
    if (agent.status === "disabled") {
      return [
        gt`${{ provider: agent.name }} is currently turned off on ${{ machine }}.`,
        gt`Turn it on to check its login, or choose another agent.`,
      ];
    }
    if (agent.status === "unsupported") {
      return [
        gt`${{ provider: agent.name }} is not supported on ${{ machine }}.`,
        gt`Add another provider or choose an available agent.`,
      ];
    }
    return [gt`Ready to use on ${{ machine }}.`];
  };

  const selectedAction: FirstLightAgentActionKind = selectedAgent
    ? (selectedAgent.action ?? defaultFirstLightAction(selectedAgent.status, selectedAgent.driver))
    : "none";
  const selectedShortName = selectedAgent ? (selectedAgent.shortName ?? selectedAgent.name) : "";
  const primaryLabel = selectedAgent
    ? (selectedAgent.actionLabel ??
      (selectedAction === "continue"
        ? gt`Continue with ${{ provider: selectedShortName }}`
        : selectedAction === "signIn"
          ? gt`Sign in with ${{ provider: selectedShortName }}`
          : selectedAction === "install"
            ? gt`Install ${{ provider: selectedShortName }}`
            : selectedAction === "setup"
              ? gt`Set up ${{ provider: selectedShortName }}`
              : selectedAction === "turnOn"
                ? gt`Turn on ${{ provider: selectedShortName }}`
                : selectedAction === "recheck"
                  ? gt`Recheck ${{ provider: selectedShortName }}`
                  : selectedAction === "more"
                    ? gt`Open setup options`
                    : selectedAgent.status === "checking"
                      ? gt`Checking…`
                      : gt`Unavailable`))
    : checking
      ? gt`Checking…`
      : gt`Add a provider`;

  const primaryHint = selectedAgent
    ? selectedAgent.actionHint !== undefined
      ? selectedAgent.actionHint
      : selectedAction === "signIn"
        ? gt`Opens your browser`
        : selectedAction === "install"
          ? gt`Opens setup terminal`
          : selectedAction === "setup"
            ? gt`ChatGPT or CLI`
            : selectedAction === "more"
              ? gt`Opens setup options`
              : null
    : null;

  const primaryDisabled = selectedAgent
    ? busy || selectedAction === "none" || selectedAgent.actionDisabled === true
    : checking || busy;

  const handleRowKeyDown = (instanceId: ProviderInstanceId, key: string) => {
    const nextId = resolveFirstLightKeyboardNextId(agents, instanceId, key);
    if (nextId === null) return;
    onSelect(nextId);
    rowButtonRefs.current.get(nextId)?.focus();
  };

  const handleAlternativeClick = () => {
    if (!alternativeAgent) return;
    if (onUseAlternative) {
      onUseAlternative(alternativeAgent);
      return;
    }
    if (alternativeAgent.status === "ready") {
      onPrimary(alternativeAgent);
    } else {
      onSelect(alternativeAgent.instanceId);
    }
  };

  return (
    <>
      <main className="ap-main">
        <header className="ap-head">
          <p className="ap-kick">{gt`Agents on ${{ machine }}`}</p>
          <h1 className="ap-h">{gt`Sign in with your subscription`}</h1>
          <p className="ap-lede">
            {gt`Sign in through the provider’s own CLI. You won’t need to enter a password or key here.`}
          </p>
        </header>

        {agents.length > 0 ? (
          <ol className="ap-index" role="radiogroup" aria-label={gt`Agents on ${{ machine }}`}>
            {agents.map((agent) => {
              const selected = agent.instanceId === resolvedSelectedId;
              const action = agent.action ?? defaultFirstLightAction(agent.status, agent.driver);
              const steps = agent.steps ?? defaultSteps(agent, action);
              const showBody =
                selected &&
                (agent.account != null ||
                  agent.detail != null ||
                  steps.length > 0 ||
                  agent.secondaryActionLabel != null);
              const statusText = agent.statusLabel ?? defaultStatusLabel(agent.status);

              return (
                <li
                  key={agent.instanceId}
                  role="none"
                  className={selected ? "ap-prov ap-sel" : "ap-prov"}
                >
                  <button
                    ref={(node) => {
                      if (node) rowButtonRefs.current.set(agent.instanceId, node);
                      else rowButtonRefs.current.delete(agent.instanceId);
                    }}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    tabIndex={selected ? 0 : -1}
                    className="ap-pline"
                    onClick={() => onSelect(agent.instanceId)}
                    onKeyDown={(event) => {
                      if (
                        event.key === "ArrowDown" ||
                        event.key === "ArrowRight" ||
                        event.key === "ArrowUp" ||
                        event.key === "ArrowLeft" ||
                        event.key === "Home" ||
                        event.key === "End"
                      ) {
                        event.preventDefault();
                        handleRowKeyDown(agent.instanceId, event.key);
                      }
                    }}
                  >
                    <span className={selected ? "ap-radio ap-on" : "ap-radio"} aria-hidden="true" />
                    <ProviderMark agent={agent} />
                    <span className="ap-pname">{agent.name}</span>
                    {!selected && agent.account ? (
                      <span className="ap-pacct">{agent.account}</span>
                    ) : null}
                    <span className="ap-lead" aria-hidden="true" />
                    <span className={statusClassName(agent.status)}>
                      {agent.status === "ready" ? (
                        <Check size={13} strokeWidth={2.4} aria-hidden="true" />
                      ) : null}
                      {statusText}
                    </span>
                  </button>

                  {showBody ? (
                    <div className="ap-pbody">
                      {agent.account ? (
                        <p className="ap-acct">
                          {gt`Account`} <strong>{agent.account}</strong>
                        </p>
                      ) : null}
                      {agent.detail ? <p className="ap-p3-detail">{agent.detail}</p> : null}
                      {steps.length > 0 ? (
                        <ol className="ap-steps">
                          {steps.map((step, index) => (
                            <li key={step}>
                              <span>{index + 1}</span>
                              {step}
                            </li>
                          ))}
                        </ol>
                      ) : null}
                      {agent.secondaryActionLabel && onSecondaryAction ? (
                        <div className="ap-p3-body-actions">
                          <button
                            type="button"
                            className="ap-p3-inline-btn"
                            disabled={busy || agent.secondaryActionDisabled === true}
                            onClick={() => onSecondaryAction(agent)}
                          >
                            {agent.secondaryActionLabel}
                          </button>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ol>
        ) : (
          <div className="ap-prov" role="status">
            <div className="ap-pline ap-p3-empty">
              <span className="ap-pname">
                {checking
                  ? gt`Checking agents on ${{ machine }}…`
                  : gt`No agents found on ${{ machine }}.`}
              </span>
            </div>
          </div>
        )}

        <div className="ap-prov ap-add ap-p3-add-row">
          <button type="button" className="ap-pline" onClick={onMore}>
            <span className="ap-plus" aria-hidden="true">
              <Plus size={14} strokeWidth={2} />
            </span>
            <span className="ap-pname">{gt`Add a provider`}</span>
            <span className="ap-lead" aria-hidden="true" />
            <span className="ap-stat">{gt`Cursor, OpenCode and more`}</span>
          </button>
        </div>

        <p className="ap-ident">
          <Monitor size={15} strokeWidth={1.7} aria-hidden="true" />
          {trimmedUser
            ? gt`Signing in on ${{ machine }} as ${{ user: trimmedUser }}. Disconnect any provider in Settings.`
            : gt`Signing in on ${{ machine }}. Disconnect any provider in Settings.`}
        </p>

        {notices.length > 0 ? (
          <div className="ap-p3-notices">
            {notices.map((notice) => (
              <div
                key={notice.id}
                role={notice.tone === "problem" ? "alert" : "status"}
                className={
                  notice.tone === "problem" ? "ap-p3-notice ap-p3-notice-problem" : "ap-p3-notice"
                }
              >
                <span className="ap-p3-notice-body">
                  {notice.tone === "problem" ? (
                    <AlertCircle size={15} strokeWidth={1.8} aria-hidden="true" />
                  ) : (
                    <Info size={15} strokeWidth={1.8} aria-hidden="true" />
                  )}
                  <span>{notice.text}</span>
                </span>
                {notice.actionLabel && notice.onAction ? (
                  <button
                    type="button"
                    className="ap-p3-inline-btn"
                    disabled={busy}
                    onClick={notice.onAction}
                  >
                    {notice.actionLabel}
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
      </main>

      <footer className="ap-foot">
        <div className="ap-footl">
          {alternativeAgent ? (
            <button
              type="button"
              className="ap-btn ap-ghost"
              disabled={busy}
              onClick={handleAlternativeClick}
            >
              {gt`Use ${{ provider: alternativeAgent.shortName ?? alternativeAgent.name }} instead`}
            </button>
          ) : null}
        </div>
        <div className="ap-footr">
          {primaryHint ? <span className="ap-hint">{primaryHint}</span> : null}
          <button
            type="button"
            className="ap-btn ap-pri"
            disabled={primaryDisabled}
            onClick={() => {
              if (selectedAgent) onPrimary(selectedAgent);
              else onMore();
            }}
          >
            <span>{primaryLabel}</span>
            {selectedAgent ? <ActionIcon action={selectedAction} /> : null}
          </button>
        </div>
      </footer>
    </>
  );
}
