import {
  ACP_REGISTRY_MAX_AGENTS,
  ACP_REGISTRY_SEARCH_QUERY_MAX_LENGTH,
  AuthProvidersManageScope,
  ProviderDriverKind,
} from "@t3tools/contracts";
import { readEnvironmentScope } from "../../state/session";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  AcpRegistryPrepareResult,
  AcpRegistrySearchAgent,
  EnvironmentId,
  ProviderInstanceConfig,
} from "@t3tools/contracts";
import {
  BanIcon,
  CircleAlertIcon,
  CircleSlashIcon,
  ExternalLinkIcon,
  HourglassIcon,
  RotateCcwIcon,
  SearchIcon,
  SearchXIcon,
  SquareTerminalIcon,
} from "lucide-react";
import { msg, T, useGT, useMessages, Var, plural, part, type M } from "gt-react";
import { type FormEvent, type ReactNode, useState } from "react";

import { useDeadlinePassed } from "../../hooks/useDeadline";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { ScrollArea } from "../ui/scroll-area";
import {
  isConfiguredAcpRegistryAgent,
  resolveRegistrySearchOutcome,
} from "./AddProviderInstanceDialog.logic";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { providerClients } from "./providerDriverMeta";

function errorMessage(error: unknown, m: M): string {
  return error instanceof Error && error.message.trim()
    ? error.message
    : m(msg("The agent could not be prepared. Try again."));
}

const ACP_REGISTRY_SEARCH_DEBOUNCE_MS = 300;
const FIRST_CLASS_REGISTRY_AGENT_IDS = new Set(
  providerClients.definitions.flatMap((definition) => definition.acpRegistryAgentIds ?? []),
);
export const ACP_REGISTRY_SEARCH_INPUT_ID = "acp-registry-search-input";

function applyAcpRegistryPrepareResult(
  agent: AcpRegistrySearchAgent,
  prepared: AcpRegistryPrepareResult,
): AcpRegistrySearchAgent {
  return {
    ...agent,
    id: prepared.agentId,
    version: prepared.version,
    distribution: prepared.distribution,
  };
}

/**
 * Registry search and agent preparation. Owned by the dialog, which prepares the chosen agent only
 * when the person confirms the add, and rendered by AcpRegistrySearchStep. Pass `enabled: false`
 * while the step is hidden so the search is not kept subscribed. A stopped search unsubscribes, so
 * its late answer never fills the list.
 */
export function useAcpRegistrySearch(environmentId: EnvironmentId, enabled: boolean) {
  const [input, setInput] = useState<{
    readonly text: string;
    readonly submitted: string;
    readonly typedAt: number | null;
  }>({ text: "", submitted: "", typedAt: null });
  const [stopped, setStopped] = useState(false);
  const typingSettled = useDeadlinePassed(
    input.typedAt === null ? null : input.typedAt + ACP_REGISTRY_SEARCH_DEBOUNCE_MS,
  );
  const submittedQuery = typingSettled ? input.text.trim() : input.submitted;
  const [preparingId, setPreparingId] = useState<string | null>(null);
  const [prepareError, setPrepareError] = useState<{
    readonly agentId: string;
    readonly message: string;
  } | null>(null);
  const m = useMessages();
  const search = useEnvironmentQuery(
    enabled && !stopped
      ? serverEnvironment.searchAcpRegistry({
          environmentId,
          input: submittedQuery
            ? { query: submittedQuery }
            : { query: "", limit: ACP_REGISTRY_MAX_AGENTS },
        })
      : null,
    m,
  );
  const prepareAgent = useAtomCommand(serverEnvironment.prepareAcpRegistryAgent, {
    reportFailure: false,
  });

  return {
    query: input.text,
    submittedQuery,
    search,
    stopped,
    preparingId,
    prepareError,
    type: (text: string) => {
      setPrepareError(null);
      setStopped(false);
      setInput({
        text: text.slice(0, ACP_REGISTRY_SEARCH_QUERY_MAX_LENGTH),
        submitted: submittedQuery,
        typedAt: Date.now(),
      });
    },
    submit: () => {
      const trimmed = input.text.trim();
      setPrepareError(null);
      setInput({ text: trimmed, submitted: trimmed, typedAt: null });
      if (stopped) {
        setStopped(false);
        return;
      }
      if (trimmed === submittedQuery) search.refresh();
    },
    stop: () => setStopped(true),
    clearPrepareError: () => setPrepareError(null),
    /** The prepared agent, or null when it could not be prepared or the grant is gone. */
    prepare: async (agent: AcpRegistrySearchAgent): Promise<AcpRegistrySearchAgent | null> => {
      if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return null;
      setPrepareError(null);
      setPreparingId(agent.id);
      const result = await prepareAgent({ environmentId, input: { agentId: agent.id } });
      setPreparingId(null);
      if (result._tag === "Success") return applyAcpRegistryPrepareResult(agent, result.value);
      if (!isAtomCommandInterrupted(result)) {
        setPrepareError({
          agentId: agent.id,
          message: errorMessage(squashAtomCommandFailure(result), m),
        });
      }
      return null;
    },
  };
}

export type AcpRegistrySearch = ReturnType<typeof useAcpRegistrySearch>;

interface AcpRegistrySearchStepProps {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly registry: AcpRegistrySearch;
  readonly providerInstances: Readonly<Record<string, ProviderInstanceConfig>>;
  readonly selectedId: string | null;
  readonly disabled?: boolean;
  readonly onSelect: (agent: AcpRegistrySearchAgent) => void;
  readonly onManualConfiguration: () => void;
  readonly onLocalConfiguration?: () => void;
  /** A local program entered earlier in this dialog, offered again when the registry can't help. */
  readonly keptLocalPath?: string | undefined;
}

function Outcome({
  tone,
  icon,
  title,
  children,
}: {
  readonly tone: "quiet" | "busy" | "wait" | "bad";
  readonly icon: ReactNode;
  readonly title: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <div className="s2-b02-outcome" data-tone={tone}>
      {icon}
      <div>
        <p className="s2-b02-outcome-title">{title}</p>
        {children}
      </div>
    </div>
  );
}

export function AcpRegistrySearchStep({
  environmentLabel,
  registry,
  providerInstances,
  selectedId,
  disabled = false,
  onSelect,
  onManualConfiguration,
  onLocalConfiguration,
  keptLocalPath,
}: AcpRegistrySearchStepProps) {
  const gt = useGT();
  const { query, search, preparingId, prepareError } = registry;
  const locked = disabled || preparingId !== null;

  const handleSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    registry.submit();
  };

  const results = registry.stopped
    ? null
    : (search.data?.agents.filter((agent) => !FIRST_CLASS_REGISTRY_AGENT_IDS.has(agent.id)) ??
      null);
  const outcome = resolveRegistrySearchOutcome({
    stopped: registry.stopped,
    isPending: search.isPending,
    error: search.error,
    resultCount: results?.length ?? null,
    query: registry.submittedQuery,
  });
  const isRefreshing = search.isPending && results !== null;
  const unpreparable = prepareError
    ? (results?.find((agent) => agent.id === prepareError.agentId) ?? null)
    : null;
  const kept = keptLocalPath?.trim() ? (
    <p className="s2-b02-hint">
      <T>
        Your local program is kept:{" "}
        <code>
          <Var>{keptLocalPath.trim()}</Var>
        </code>
      </T>
    </p>
  ) : null;
  const localAction = onLocalConfiguration ? (
    <Button type="button" size="xs" variant="outline" onClick={onLocalConfiguration}>
      <SquareTerminalIcon aria-hidden />
      {keptLocalPath?.trim() ? gt`Use it instead` : gt`Local ACP command`}
    </Button>
  ) : null;

  return (
    <section className="s2-b02-part" aria-labelledby="acp-registry-search-heading">
      <div className="s2-b02-part-head">
        <h3 id="acp-registry-search-heading">
          <T>Agents from the ACP Registry</T>
        </h3>
        <Button
          disabled={locked}
          onClick={onManualConfiguration}
          size="xs"
          type="button"
          variant="ghost-muted"
        >
          <T>Enter manually</T>
        </Button>
      </div>

      <form className="s2-b02-search" role="search" onSubmit={handleSearch}>
        <InputGroup>
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          {/* Native search inputs clear on Escape even during IME composition. */}
          <InputGroupInput
            id={ACP_REGISTRY_SEARCH_INPUT_ID}
            aria-label={gt`Search ACP Registry`}
            aria-describedby="acp-registry-search-hint"
            maxLength={ACP_REGISTRY_SEARCH_QUERY_MAX_LENGTH}
            disabled={locked}
            onChange={(event) => registry.type(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || event.defaultPrevented) return;
              if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
              const composing = event.nativeEvent.isComposing || event.keyCode === 229;
              if (!composing && !query && !event.repeat) return;
              event.stopPropagation();
              if (composing) return;
              event.preventDefault();
              if (query) registry.type("");
            }}
            placeholder={gt`Search agents…`}
            role="searchbox"
            size="sm"
            type="text"
            enterKeyHint="search"
            value={query}
          />
        </InputGroup>
        <Button type="submit" size="sm" variant="outline" disabled={locked}>
          {gt({ context: "button, searches the ACP Registry" })`Search`}
        </Button>
      </form>
      <p id="acp-registry-search-hint" className="s2-b02-hint">
        <T>
          Agents that cannot run on <Var>{environmentLabel}</Var> are left out.
        </T>
      </p>

      <div className="sr-only" role="status">
        {outcome.kind === "searching"
          ? gt`Searching the ACP Registry.`
          : outcome.kind === "stopped"
            ? gt`Search stopped. Nothing was added.`
            : isRefreshing
              ? gt`Refreshing ACP Registry results.`
              : outcome.kind === "results" || outcome.kind === "none"
                ? gt`${plural(
                    { count: results?.length ?? 0 },
                    {
                      one: part`${{ count: results?.length ?? 0 }} compatible agent found.`,
                      other: part`${{ count: results?.length ?? 0 }} compatible agents found.`,
                    },
                  )}`
                : ""}
      </div>

      {outcome.kind === "searching" ? (
        <Outcome
          tone="busy"
          icon={<HourglassIcon aria-hidden />}
          title={<T>Searching the registry…</T>}
        >
          <p>
            <T>Nothing is added while you look.</T>
          </p>
          <div className="s2-b02-row">
            <Button type="button" size="xs" variant="ghost-muted" onClick={registry.stop}>
              <CircleSlashIcon aria-hidden />
              <T>Stop searching</T>
            </Button>
          </div>
        </Outcome>
      ) : outcome.kind === "stopped" ? (
        <Outcome tone="quiet" icon={<CircleSlashIcon aria-hidden />} title={<T>Search stopped.</T>}>
          <p>
            <T>Nothing was added. A late answer from that search is ignored.</T>
          </p>
          <div className="s2-b02-row">
            <Button type="button" size="xs" variant="outline" onClick={registry.submit}>
              <RotateCcwIcon aria-hidden />
              <T>Search again</T>
            </Button>
          </div>
        </Outcome>
      ) : outcome.kind === "failed" ? (
        <Outcome
          tone="bad"
          icon={<CircleAlertIcon aria-hidden />}
          title={<T>The registry search failed.</T>}
        >
          <p className="[overflow-wrap:anywhere]">
            {outcome.message} <T>Nothing was added.</T>
          </p>
          {kept}
          <div className="s2-b02-row">
            <Button type="button" size="xs" variant="outline" onClick={registry.submit}>
              <RotateCcwIcon aria-hidden />
              <T>Search again</T>
            </Button>
            {localAction}
          </div>
        </Outcome>
      ) : outcome.kind === "none" ? (
        <Outcome tone="quiet" icon={<SearchXIcon aria-hidden />} title={<T>No agent matches</T>}>
          <p>
            <T>Try fewer or other words. Agents that cannot run here are left out.</T>
          </p>
          {kept}
          {localAction ? <div className="s2-b02-row">{localAction}</div> : null}
        </Outcome>
      ) : null}

      {prepareError ? (
        <Outcome
          tone="wait"
          icon={<BanIcon aria-hidden />}
          title={
            unpreparable
              ? gt`${{ name: unpreparable.name }} could not be prepared on ${{ environment: environmentLabel }}.`
              : gt`The agent could not be prepared. Try again.`
          }
        >
          <p role="alert" className="[overflow-wrap:anywhere]">
            {prepareError.message} <T>Nothing was added. Your setup is kept.</T>
          </p>
          {kept}
          {localAction ? <div className="s2-b02-row">{localAction}</div> : null}
        </Outcome>
      ) : null}

      {results && results.length > 0 ? (
        <ScrollArea scrollFade className="max-h-64">
          <ul className="s2-b02-options" aria-label={gt`Agents from the ACP Registry`}>
            {results.map((agent) => (
              <AcpRegistryAgentRow
                agent={agent}
                alreadyAdded={isConfiguredAcpRegistryAgent(providerInstances, agent.id)}
                environmentLabel={environmentLabel}
                disabled={locked}
                isPreparing={preparingId === agent.id}
                selected={selectedId === agent.id}
                key={agent.id}
                onSelect={onSelect}
              />
            ))}
          </ul>
        </ScrollArea>
      ) : null}
    </section>
  );
}

function AcpRegistryAgentRow({
  agent,
  alreadyAdded,
  environmentLabel,
  disabled,
  isPreparing,
  selected,
  onSelect,
}: {
  readonly agent: AcpRegistrySearchAgent;
  readonly alreadyAdded: boolean;
  readonly environmentLabel: string;
  readonly disabled: boolean;
  readonly isPreparing: boolean;
  readonly selected: boolean;
  readonly onSelect: (agent: AcpRegistrySearchAgent) => void;
}) {
  const gt = useGT();
  const aboutUrl = agent.website || agent.repository;
  const inputId = `acp-registry-agent-${agent.id}`;
  return (
    <li className="s2-b02-option" data-off={alreadyAdded || undefined}>
      <input
        id={inputId}
        type="radio"
        name="acp-registry-agent"
        value={agent.id}
        checked={selected}
        disabled={disabled || alreadyAdded}
        aria-describedby={`${inputId}-note`}
        onChange={() => onSelect(agent)}
      />
      <ProviderInstanceIcon
        driverKind={ProviderDriverKind.make("acpRegistry")}
        displayName={agent.name}
        acpRegistryAgentId={agent.id}
        acpRegistryIconUrl={agent.icon ?? undefined}
        iconClassName="size-5 text-muted-foreground"
      />
      <label htmlFor={inputId} className="s2-b02-text">
        <b dir="auto">
          {agent.name} <small>{agent.version}</small>
        </b>
        {agent.description ? (
          <span dir="auto" className="line-clamp-2">
            {agent.description}
          </span>
        ) : null}
        <small id={`${inputId}-note`}>
          {alreadyAdded
            ? gt`Already added`
            : isPreparing
              ? agent.distribution === "binary"
                ? gt`Downloading ${{ name: agent.name }}`
                : gt`Preparing ${{ name: agent.name }}`
              : agent.distribution === "binary"
                ? gt`Downloaded to ${{ environment: environmentLabel }} when you add it`
                : gt`Prepared on ${{ environment: environmentLabel }} when you add it`}
        </small>
      </label>
      {aboutUrl ? (
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`About ${{ name: agent.name }}`}
          render={<a href={aboutUrl} target="_blank" rel="noreferrer" />}
        >
          <ExternalLinkIcon />
        </Button>
      ) : null}
    </li>
  );
}
