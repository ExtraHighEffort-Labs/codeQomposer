import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  AcpRegistryOperationError,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  type AcpRegistryConfigurableProvider,
  type AcpRegistrySession,
  type EnvironmentId,
  type ProjectId,
  type ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { msg, T, useGT, useMessages, Var, type M } from "gt-react";
import {
  BanIcon,
  CheckIcon,
  CircleAlertIcon,
  CircleHelpIcon,
  DownloadIcon,
  HourglassIcon,
  KeyRoundIcon,
  LockIcon,
  LogOutIcon,
  PowerIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  Trash2Icon,
} from "lucide-react";
import { type FormEvent, type ReactNode, useId, useLayoutEffect, useRef, useState } from "react";
import * as Schema from "effect/Schema";

import { ensureLocalApi } from "../../localApi";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { textDirection } from "../../textDirection";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import {
  baseUrlProblem,
  groupSessions,
  MASKED_HEADERS_EXAMPLE,
  readHeaders,
  type HeaderProblem,
} from "./AcpSessionManagementSection.logic";

interface AcpSessionProject {
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
}

interface AcpSessionManagementProps {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly provider: ServerProvider;
  readonly projects: ReadonlyArray<AcpSessionProject>;
  readonly readOnly: boolean;
}

const isAcpRegistryOperationError = Schema.is(AcpRegistryOperationError);

type SessionOwnership = Pick<AcpRegistrySession, "importedThreadId" | "nativeHistoryPending">;

/** Null when the command was interrupted, so its outcome is unknown. */
function failureMessage(result: AtomCommandResult<unknown, unknown>, m: M): string | null {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return null;
  const error = squashAtomCommandFailure(result);
  return error instanceof Error
    ? (thrownErrorMessage(error, m) ?? error.message)
    : m(msg("The agent did not finish it. Try again."));
}

type RowState =
  | { readonly kind: "queued" | "importing" | "unknown" }
  | { readonly kind: "failed" | "delete-failed"; readonly message: string };

interface ProviderDraft {
  readonly apiType: string;
  readonly baseUrl: string;
  readonly urlTouched: boolean;
}

function savedDraft(provider: AcpRegistryConfigurableProvider): ProviderDraft {
  const current = provider.current?.apiType;
  return {
    apiType:
      current !== undefined && provider.supported.includes(current)
        ? current
        : (provider.supported[0] ?? ""),
    baseUrl: provider.current?.baseUrl ?? "",
    urlTouched: false,
  };
}

function without<V>(record: Readonly<Record<string, V>>, key: string): Record<string, V> {
  const { [key]: _removed, ...rest } = record;
  return rest;
}

export function AcpSessionManagementSection(props: AcpSessionManagementProps) {
  const [chosenProjectId, setChosenProjectId] = useState<ProjectId | null>(null);
  const first = props.projects[0]?.id ?? null;
  // The first project shown is pinned: imports and settings never move to another project unasked.
  if (chosenProjectId === null && first !== null) setChosenProjectId(first);
  const target = props.projects.find((project) => project.id === chosenProjectId) ?? null;

  return (
    <InstanceSessionManagement
      key={JSON.stringify([props.environmentId, props.instanceId])}
      {...props}
      target={target}
      targetGone={chosenProjectId !== null && target === null && props.projects.length > 0}
      onProjectChange={setChosenProjectId}
    />
  );
}

function InstanceSessionManagement(
  props: AcpSessionManagementProps & {
    readonly target: AcpSessionProject | null;
    readonly targetGone: boolean;
    readonly onProjectChange: (projectId: ProjectId) => void;
  },
) {
  const m = useMessages();
  const gt = useGT();
  const domId = useId();
  const canOperate = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const canRead = useEnvironmentScope(props.environmentId, AuthOrchestrationReadScope);
  const canManage = useEnvironmentScope(props.environmentId, AuthProvidersManageScope);
  const { target } = props;
  const projectId = target?.id ?? null;
  const projectGeneration = useRef(0);
  const importingRef = useRef(false);
  const deletionsDuringList = useRef<Set<string> | null>(null);
  const ownershipDuringList = useRef<Map<string, SessionOwnership> | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Late continuations must not act on a replaced project scope.
  useLayoutEffect(() => {
    return () => {
      projectGeneration.current += 1;
      importingRef.current = false;
      deletionsDuringList.current = null;
      ownershipDuringList.current = null;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Retiring a project invalidates its pending operations even when the instance stays mounted.
  }, [projectId]);

  const [sessions, setSessions] = useState<ReadonlyArray<AcpRegistrySession>>([]);
  const [listed, setListed] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [listCaps, setListCaps] = useState<{
    readonly canLoad?: boolean | undefined;
    readonly canResume?: boolean | undefined;
    readonly canDelete?: boolean | undefined;
  } | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [rows, setRows] = useState<Readonly<Record<string, RowState>>>({});
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const [batch, setBatch] = useState<{
    readonly ids: ReadonlyArray<string>;
    readonly running: boolean;
  } | null>(null);
  const [already, setAlready] = useState<ReadonlySet<string>>(() => new Set());
  const [deletingSessionId, setDeletingSessionId] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);
  const [providers, setProviders] = useState<ReadonlyArray<AcpRegistryConfigurableProvider>>([]);
  const [providersListed, setProvidersListed] = useState(false);
  const [providersError, setProvidersError] = useState<string | null>(null);
  const [loadingProviders, setLoadingProviders] = useState(false);
  const [savingProviderId, setSavingProviderId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Readonly<Record<string, ProviderDraft>>>({});
  const [headerProblems, setHeaderProblems] = useState<Readonly<Record<string, HeaderProblem>>>({});
  const [saveErrors, setSaveErrors] = useState<
    Readonly<Record<string, { readonly message: string | null; readonly headersSent: boolean }>>
  >({});
  // Header fields are uncontrolled and never read into state; a new epoch empties one.
  const [formEpochs, setFormEpochs] = useState<Readonly<Record<string, number>>>({});
  const [previousProjectId, setPreviousProjectId] = useState(projectId);
  if (previousProjectId !== projectId) {
    setPreviousProjectId(projectId);
    setSessions([]);
    setListed(false);
    setListError(null);
    setListCaps(null);
    setNextCursor(null);
    setLoading(false);
    setRows({});
    setPicked(new Set());
    setBatch(null);
    setAlready(new Set());
    setDeletingSessionId(null);
    setProviders([]);
    setProvidersListed(false);
    setProvidersError(null);
    setLoadingProviders(false);
    setSavingProviderId(null);
    setDrafts({});
    setHeaderProblems({});
    setSaveErrors({});
  }

  const listSessions = useAtomCommand(serverEnvironment.listAcpRegistrySessions, {
    reportFailure: false,
  });
  const importSession = useAtomCommand(serverEnvironment.importAcpRegistrySession, {
    reportFailure: false,
  });
  const deleteSession = useAtomCommand(serverEnvironment.deleteAcpRegistrySession, {
    reportFailure: false,
  });
  const listProviders = useAtomCommand(serverEnvironment.listAcpRegistryProviders, {
    reportFailure: false,
  });
  const setProvider = useAtomCommand(serverEnvironment.setAcpRegistryProvider, {
    reportFailure: false,
  });
  const disableProvider = useAtomCommand(serverEnvironment.disableAcpRegistryProvider, {
    reportFailure: false,
  });
  const logout = useAtomCommand(serverEnvironment.logoutAcpRegistry, { reportFailure: false });

  const native = props.provider.nativeSessions;
  const canList = native?.canList === true;
  const canImport =
    canList &&
    ((listCaps?.canLoad ?? native?.canLoad) === true ||
      (listCaps?.canResume ?? native?.canResume) === true);
  const canDelete = canList && (listCaps?.canDelete ?? native?.canDelete) === true;
  const canLogout =
    props.provider.auth.canLogout === true && !props.provider.setup?.canAuthenticate;
  const canConfigureProviders = props.provider.configurableProviders === true;
  const projectOperationPending =
    loading ||
    batch?.running === true ||
    deletingSessionId !== null ||
    loadingProviders ||
    savingProviderId !== null;

  if (!canList && !canLogout && !canConfigureProviders) return null;

  const agent =
    props.provider.displayName ?? gt({ context: "an ACP agent, mid-sentence" })`the agent`;
  const projectName = target?.title ?? "";
  const groups = groupSessions(sessions, target?.workspaceRoot ?? null);
  const rowOf = (sessionId: string) => rows[sessionId];
  const importable = (session: AcpRegistrySession) => {
    const state = rowOf(session.sessionId)?.kind;
    return (
      deletingSessionId !== session.sessionId &&
      state !== "queued" &&
      state !== "importing" &&
      state !== "unknown"
    );
  };
  const pickable = canImport && canOperate;
  const choices = groups.available.filter(importable);
  const selected = choices.filter((session) => picked.has(session.sessionId));
  const batchIds = batch?.ids ?? [];
  const failedIds = batch?.running
    ? []
    : batchIds.filter(
        (id) => rowOf(id)?.kind === "failed" && sessions.some((s) => s.sessionId === id),
      );
  const importBlock = !canOperate
    ? gt`This connection can't import. Importing needs permission to run work.`
    : target === null
      ? gt`Choose a project to import into.`
      : null;

  const loadSessions = async (cursor?: string) => {
    const generation = projectGeneration.current;
    if (projectId === null || loading) return;
    const deletedSessionIds = new Set<string>();
    deletionsDuringList.current = deletedSessionIds;
    const ownershipUpdates = new Map<string, SessionOwnership>();
    ownershipDuringList.current = ownershipUpdates;
    setLoading(true);
    setListError(null);
    const result = await listSessions({
      environmentId: props.environmentId,
      input: {
        instanceId: props.instanceId,
        projectId,
        ...(cursor === undefined ? {} : { cursor }),
      },
    });
    if (generation !== projectGeneration.current) return;
    deletionsDuringList.current = null;
    ownershipDuringList.current = null;
    setLoading(false);
    if (result._tag === "Success") {
      // A pending list can return a snapshot taken before a deletion or import completed.
      const listedSessions = result.value.sessions
        .filter((session) => !deletedSessionIds.has(session.sessionId))
        .map((session) => {
          const ownership = ownershipUpdates.get(session.sessionId);
          return ownership === undefined ? session : { ...session, ...ownership };
        });
      setSessions((current) =>
        cursor === undefined ? listedSessions : [...current, ...listedSessions],
      );
      if (cursor === undefined) {
        setRows({});
        setPicked(new Set());
        setBatch(null);
      }
      setListCaps({
        canLoad: result.value.canLoad,
        canResume: result.value.canResume,
        canDelete: result.value.canDelete,
      });
      setNextCursor(result.value.nextCursor ?? result.value.longNextCursor ?? null);
      setListed(true);
      return;
    }
    setListError(failureMessage(result, m) ?? gt`The read stopped before it finished.`);
  };

  const recordOwnership = (sessionId: string, ownership: SessionOwnership) => {
    ownershipDuringList.current?.set(sessionId, ownership);
    setSessions((current) =>
      current.map((candidate) =>
        candidate.sessionId === sessionId ? { ...candidate, ...ownership } : candidate,
      ),
    );
  };

  const importBatch = async (ids: ReadonlyArray<string>) => {
    const generation = projectGeneration.current;
    const queue = sessions.filter((session) => ids.includes(session.sessionId));
    if (
      projectId === null ||
      importingRef.current ||
      queue.length === 0 ||
      !readEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope)
    )
      return;
    importingRef.current = true;
    setBatch({ ids: queue.map((session) => session.sessionId), running: true });
    setPicked(new Set());
    setRows((current) => {
      const next = { ...current };
      for (const session of queue) next[session.sessionId] = { kind: "queued" };
      return next;
    });
    for (const [index, session] of queue.entries()) {
      if (!readEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope)) {
        // Access ended mid-batch: the rest were never started, so they go back to choosable.
        setRows((current) => {
          let next = { ...current };
          for (const rest of queue.slice(index)) next = without(next, rest.sessionId);
          return next;
        });
        break;
      }
      setRows((current) => ({ ...current, [session.sessionId]: { kind: "importing" } }));
      const result = await importSession({
        environmentId: props.environmentId,
        input: {
          instanceId: props.instanceId,
          projectId,
          sessionId: session.sessionId,
          title: session.title,
          updatedAt: session.updatedAt,
        },
      });
      if (generation !== projectGeneration.current) return;
      if (result._tag === "Success") {
        const { threadId, imported } = result.value;
        recordOwnership(session.sessionId, {
          importedThreadId: threadId,
          nativeHistoryPending: false,
        });
        if (!imported) setAlready((current) => new Set(current).add(session.sessionId));
        setRows((current) => without(current, session.sessionId));
      } else {
        const error = squashAtomCommandFailure(result);
        const threadId = isAcpRegistryOperationError(error) ? error.threadId : undefined;
        if (threadId !== undefined) {
          // The conversation now owns the agent's session; only its history copy needs a retry.
          recordOwnership(session.sessionId, {
            importedThreadId: threadId,
            nativeHistoryPending: true,
          });
        }
        const message = failureMessage(result, m);
        setRows((current) => ({
          ...current,
          [session.sessionId]: message === null ? { kind: "unknown" } : { kind: "failed", message },
        }));
      }
    }
    importingRef.current = false;
    setBatch((current) => (current === null ? null : { ...current, running: false }));
  };

  const deleteNativeSession = async (session: AcpRegistrySession) => {
    const generation = projectGeneration.current;
    if (projectId === null || deletingSessionId !== null || session.importedThreadId !== null)
      return;
    const confirmed = await ensureLocalApi().dialogs.confirm(
      gt`Delete “${{ session: session.title ?? session.sessionId }}” from ${{ agent }}? Its own copy is deleted for good and can't be restored here. Nothing in this app is removed. To remove a conversation from the app instead, use that conversation's menu.`,
      { variant: "destructive" },
    );
    if (
      generation !== projectGeneration.current ||
      !confirmed ||
      !readEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope)
    )
      return;
    setDeletingSessionId(session.sessionId);
    setRows((current) => without(current, session.sessionId));
    const result = await deleteSession({
      environmentId: props.environmentId,
      input: { instanceId: props.instanceId, projectId, sessionId: session.sessionId },
    });
    if (generation !== projectGeneration.current) return;
    setDeletingSessionId(null);
    if (result._tag === "Success") {
      deletionsDuringList.current?.add(session.sessionId);
      setSessions((current) =>
        current.filter((candidate) => candidate.sessionId !== session.sessionId),
      );
      setPicked((current) => {
        const next = new Set(current);
        next.delete(session.sessionId);
        return next;
      });
      return;
    }
    const message = failureMessage(result, m);
    if (message !== null) {
      setRows((current) => ({
        ...current,
        [session.sessionId]: { kind: "delete-failed", message },
      }));
    }
  };

  const loadProviders = async (resetProviderId?: string) => {
    const generation = projectGeneration.current;
    if (projectId === null || loadingProviders) return;
    setLoadingProviders(true);
    setProvidersError(null);
    const result = await listProviders({
      environmentId: props.environmentId,
      input: { instanceId: props.instanceId, projectId },
    });
    if (generation !== projectGeneration.current) return;
    setLoadingProviders(false);
    if (result._tag === "Success") {
      const listedProviders = result.value.providers;
      const keepOthers = resetProviderId !== undefined;
      setProviders(listedProviders);
      setProvidersListed(true);
      setDrafts((current) =>
        Object.fromEntries(
          listedProviders.map((provider) => [
            provider.providerId,
            (keepOthers && provider.providerId !== resetProviderId
              ? current[provider.providerId]
              : undefined) ?? savedDraft(provider),
          ]),
        ),
      );
      setHeaderProblems((current) =>
        resetProviderId === undefined ? {} : without(current, resetProviderId),
      );
      setFormEpochs((current) =>
        Object.fromEntries(
          listedProviders.map((provider) => [
            provider.providerId,
            (current[provider.providerId] ?? 0) +
              (keepOthers && provider.providerId !== resetProviderId ? 0 : 1),
          ]),
        ),
      );
      return;
    }
    setProvidersError(failureMessage(result, m) ?? gt`The read stopped before it finished.`);
  };

  const draftOf = (provider: AcpRegistryConfigurableProvider) =>
    drafts[provider.providerId] ?? savedDraft(provider);
  const updateDraft = (provider: AcpRegistryConfigurableProvider, update: Partial<ProviderDraft>) =>
    setDrafts((current) => ({
      ...current,
      [provider.providerId]: {
        ...(current[provider.providerId] ?? savedDraft(provider)),
        ...update,
      },
    }));

  const saveProvider = async (
    event: FormEvent<HTMLFormElement>,
    provider: AcpRegistryConfigurableProvider,
  ) => {
    event.preventDefault();
    const generation = projectGeneration.current;
    if (
      props.readOnly ||
      !readEnvironmentScope(props.environmentId, AuthProvidersManageScope) ||
      projectId === null ||
      savingProviderId !== null ||
      loadingProviders
    )
      return;
    const form = event.currentTarget;
    const headersField = form.elements.namedItem("headers");
    const urlField = form.elements.namedItem("baseUrl");
    const draft = draftOf(provider);
    const urlIssue = baseUrlProblem(draft.baseUrl);
    const headers = readHeaders(headersField instanceof HTMLInputElement ? headersField.value : "");
    if (urlIssue !== null || !headers.ok || !provider.supported.includes(draft.apiType)) {
      updateDraft(provider, { urlTouched: true });
      setHeaderProblems((current) =>
        headers.ok
          ? without(current, provider.providerId)
          : { ...current, [provider.providerId]: headers.problem },
      );
      const field = urlIssue !== null ? urlField : headersField;
      if (field instanceof HTMLInputElement) field.focus();
      return;
    }
    setSavingProviderId(provider.providerId);
    setSaveErrors((current) => without(current, provider.providerId));
    // The typed header values are dropped at once; a retry asks for them again.
    setFormEpochs((current) => ({
      ...current,
      [provider.providerId]: (current[provider.providerId] ?? 0) + 1,
    }));
    const result = await setProvider({
      environmentId: props.environmentId,
      input: {
        instanceId: props.instanceId,
        projectId,
        providerId: provider.providerId,
        apiType: draft.apiType,
        baseUrl: draft.baseUrl.trim(),
        ...(headers.headers === undefined ? {} : { headers: headers.headers }),
      },
    });
    if (generation !== projectGeneration.current) return;
    setSavingProviderId(null);
    if (result._tag === "Success") {
      await loadProviders(provider.providerId);
      return;
    }
    setSaveErrors((current) => ({
      ...current,
      [provider.providerId]: {
        message: failureMessage(result, m),
        headersSent: headers.headers !== undefined,
      },
    }));
  };

  const turnOffProvider = async (provider: AcpRegistryConfigurableProvider) => {
    const generation = projectGeneration.current;
    if (projectId === null || savingProviderId !== null || loadingProviders || provider.required)
      return;
    const confirmed = await ensureLocalApi().dialogs.confirm(
      gt`Turn off ${{ provider: provider.providerId }} for ${{ agent }} in ${{ project: projectName }}? Requests to it stop. Set it up again to turn it back on.`,
      { variant: "destructive" },
    );
    if (
      generation !== projectGeneration.current ||
      !confirmed ||
      !readEnvironmentScope(props.environmentId, AuthProvidersManageScope)
    )
      return;
    setSavingProviderId(provider.providerId);
    setSaveErrors((current) => without(current, provider.providerId));
    const result = await disableProvider({
      environmentId: props.environmentId,
      input: { instanceId: props.instanceId, projectId, providerId: provider.providerId },
    });
    if (generation !== projectGeneration.current) return;
    setSavingProviderId(null);
    if (result._tag === "Success") {
      await loadProviders(provider.providerId);
      return;
    }
    setSaveErrors((current) => ({
      ...current,
      [provider.providerId]: { message: failureMessage(result, m), headersSent: false },
    }));
  };

  const logoutAgent = async () => {
    if (loggingOut || !readEnvironmentScope(props.environmentId, AuthProvidersManageScope)) return;
    setLoggingOut(true);
    const result = await logout({
      environmentId: props.environmentId,
      input: { instanceId: props.instanceId },
    });
    setLoggingOut(false);
    if (result._tag === "Success") {
      setSessions([]);
      setListed(false);
      setNextCursor(null);
      setRows({});
      setPicked(new Set());
      setBatch(null);
      return;
    }
    const message = failureMessage(result, m);
    if (message !== null) {
      toastManager.add({
        type: "error",
        title: gt`Could not log out of ${{ agent }}`,
        description: message,
      });
    }
  };

  const capabilities = [
    canList
      ? { on: true, text: gt`Lists its sessions` }
      : { on: false, text: gt`Doesn't list its sessions` },
    ...(canList
      ? [
          canImport
            ? { on: true, text: gt`Reopens them here` }
            : { on: false, text: gt`Doesn't reopen them here` },
          canDelete
            ? { on: true, text: gt`Deletes its own copies` }
            : { on: false, text: gt`Doesn't delete its copies` },
        ]
      : []),
    canConfigureProviders
      ? { on: true, text: gt`Connects to providers you set` }
      : { on: false, text: gt`Doesn't take provider settings` },
  ];

  const listStatus = loading
    ? gt`Reading the sessions ${{ agent }} kept for ${{ project: projectName }}.`
    : listError !== null
      ? gt`Couldn't list sessions. Nothing else changed. ${{ reason: listError }}`
      : listed
        ? sessions.length === 0
          ? gt`No sessions from ${{ agent }} in ${{ project: projectName }}.`
          : sessions.length === 1
            ? gt`1 session for ${{ project: projectName }}.`
            : gt`${{ count: sessions.length }} sessions for ${{ project: projectName }}.`
        : gt`Not listed yet. Listing only reads; it imports nothing.`;

  const batchStatus = (() => {
    if (batch === null) return null;
    if (batch.running) return gt`Importing into ${{ project: projectName }}…`;
    const done = batch.ids.filter((id) =>
      groups.inApp.some((session) => session.sessionId === id),
    ).length;
    const unknown = batch.ids.filter((id) => rowOf(id)?.kind === "unknown").length;
    return [
      done > 0 ? gt`${{ count: done }} imported.` : null,
      failedIds.length > 0
        ? gt`${{ count: failedIds.length }} didn't import. Retry only those.`
        : null,
      unknown > 0 ? gt`${{ count: unknown }} unknown. Refresh before trying again.` : null,
    ]
      .filter((part) => part !== null)
      .join(" ");
  })();

  const sessionLabel = (session: AcpRegistrySession) => session.title ?? session.sessionId;

  const availableChip = (session: AcpRegistrySession) => {
    const state = rowOf(session.sessionId);
    if (deletingSessionId === session.sessionId)
      return <Chip tone="busy" icon={<HourglassIcon />} text={gt`Deleting`} />;
    if (state?.kind === "importing")
      return <Chip tone="busy" icon={<HourglassIcon />} text={gt`Importing`} />;
    if (state?.kind === "queued")
      return <Chip tone="busy" icon={<HourglassIcon />} text={gt`Waiting to import`} />;
    if (state?.kind === "unknown")
      return (
        <Chip
          tone="wait"
          icon={<CircleHelpIcon />}
          text={gt`Outcome unknown. Refresh the list before trying again.`}
        />
      );
    if (state?.kind === "failed")
      return (
        <Chip
          tone="bad"
          icon={<CircleAlertIcon />}
          text={gt`Didn't import: ${{ reason: state.message }}`}
        />
      );
    if (state?.kind === "delete-failed")
      return (
        <Chip
          tone="bad"
          icon={<CircleAlertIcon />}
          text={gt`Couldn't delete: ${{ reason: state.message }}`}
        />
      );
    if (session.nativeHistoryPending === true)
      return (
        <Chip
          tone="wait"
          icon={<CircleAlertIcon />}
          text={gt`In the app, but its history isn't copied yet.`}
        />
      );
    return null;
  };

  return (
    <div className="s2-b07" data-stage2="B07">
      <div className="s2-b07-lead">
        <p>{gt`What ${{ agent }} reports it can do here. Only those controls appear.`}</p>
        <ul className="s2-b07-caps">
          {capabilities.map((capability) => (
            <li key={capability.text} data-on={capability.on ? "" : undefined}>
              {capability.on ? <CheckIcon aria-hidden /> : <BanIcon aria-hidden />}
              {capability.text}
            </li>
          ))}
        </ul>
      </div>

      {props.targetGone ? (
        <p className="s2-b07-banner" data-tone="wait" role="status">
          <CircleAlertIcon aria-hidden />
          <span>
            <T>The project chosen here is gone. Choose another before going on.</T>
          </span>
        </p>
      ) : null}

      {(canList || canConfigureProviders) && props.projects.length === 0 ? (
        <p className="s2-b07-note">
          {canList
            ? gt`Add a project before importing sessions.`
            : gt`Add a project first. Provider settings belong to one project.`}
        </p>
      ) : null}

      {props.projects.length > 0 &&
      (canList || (canConfigureProviders && props.projects.length > 1)) ? (
        <fieldset className="s2-b07-target" disabled={!canRead || projectOperationPending}>
          <legend>{canList ? gt`Import into` : gt`Settings for`}</legend>
          {props.projects.map((project) => (
            <label key={project.id} className="s2-b07-target-row">
              <input
                type="radio"
                name={`${domId}-target`}
                value={project.id}
                checked={target?.id === project.id}
                onChange={() => props.onProjectChange(project.id)}
              />
              <span className="s2-b07-target-body">
                <span className="s2-b07-target-name" dir={textDirection(project.title)}>
                  {project.title}
                </span>{" "}
                <code>{project.workspaceRoot}</code>
              </span>
            </label>
          ))}
        </fieldset>
      ) : null}

      {canList ? (
        <section className="s2-b07-part" aria-labelledby={`${domId}-sessions`}>
          <div className="s2-b07-part-head">
            <h4 id={`${domId}-sessions`}>{gt`Conversations ${{ agent }} kept`}</h4>
            <p>{gt`Conversations this agent kept on its own. Import one to continue it here.`}</p>
          </div>

          {target !== null ? (
            <div className="s2-b07-bar">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!canRead || loading}
                onClick={() => void loadSessions()}
              >
                {loading ? <HourglassIcon aria-hidden /> : <RefreshCwIcon aria-hidden />}
                {loading ? gt`Loading` : listed ? gt`Refresh` : gt`List sessions`}
              </Button>
              <p className="s2-b07-muted" role="status">
                {listStatus}
              </p>
            </div>
          ) : null}

          {groups.inApp.length > 0 ? (
            <div className="s2-b07-group">
              <h5>
                <T>
                  Already in this app{" "}
                  <span className="s2-b07-count">
                    <Var>{groups.inApp.length}</Var>
                  </span>
                </T>
              </h5>
              <p className="s2-b07-note">
                {gt`Importing again makes no copy. Removing one of these conversations in the app keeps the copy ${{ agent }} has.`}
              </p>
              <ul>
                {groups.inApp.map((session) => (
                  <li key={session.sessionId} className="s2-b07-row">
                    <span className="s2-b07-row-body">
                      <span className="s2-b07-row-title">{sessionLabel(session)}</span>
                      <span className="s2-b07-row-meta">
                        <Chip
                          tone="ok"
                          icon={<CheckIcon />}
                          text={
                            already.has(session.sessionId)
                              ? gt`Already imported, no copy made`
                              : gt`In this app`
                          }
                        />
                        {session.title === null ? null : <code>{session.sessionId}</code>}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {groups.available.length > 0 ? (
            <div className="s2-b07-group">
              <h5>
                <T>
                  Available to import{" "}
                  <span className="s2-b07-count">
                    <Var>{groups.available.length}</Var>
                  </span>
                </T>
              </h5>
              {pickable && choices.length > 1 ? (
                <label className="s2-b07-all">
                  <input
                    type="checkbox"
                    checked={choices.every((session) => picked.has(session.sessionId))}
                    disabled={batch?.running === true}
                    onChange={(event) =>
                      setPicked(
                        new Set(
                          event.currentTarget.checked
                            ? choices.map((session) => session.sessionId)
                            : [],
                        ),
                      )
                    }
                  />
                  <T>Select all</T>
                </label>
              ) : null}
              <ul>
                {groups.available.map((session) => {
                  const titleId = `${domId}-${session.sessionId}`;
                  const pickId = `${titleId}-pick`;
                  const chip = availableChip(session);
                  const body = (
                    <>
                      <span id={titleId} className="s2-b07-row-title">
                        {sessionLabel(session)}
                      </span>
                      <span id={`${titleId}-meta`} className="s2-b07-row-meta">
                        {chip}
                        {session.title === null ? null : <code>{session.sessionId}</code>}
                      </span>
                    </>
                  );
                  return (
                    <li
                      key={session.sessionId}
                      className="s2-b07-row"
                      data-state={rowOf(session.sessionId)?.kind}
                    >
                      {pickable ? (
                        <input
                          type="checkbox"
                          id={pickId}
                          className="s2-b07-pick"
                          aria-labelledby={titleId}
                          aria-describedby={`${titleId}-meta`}
                          checked={picked.has(session.sessionId)}
                          disabled={!importable(session) || batch?.running === true}
                          onChange={(event) => {
                            const on = event.currentTarget.checked;
                            setPicked((current) => {
                              const next = new Set(current);
                              if (on) next.add(session.sessionId);
                              else next.delete(session.sessionId);
                              return next;
                            });
                          }}
                        />
                      ) : null}
                      {pickable ? (
                        <label htmlFor={pickId} className="s2-b07-row-body">
                          {body}
                        </label>
                      ) : (
                        <span className="s2-b07-row-body">{body}</span>
                      )}
                      {canDelete ? (
                        <span className="s2-b07-row-end">
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost-muted"
                            aria-describedby={titleId}
                            disabled={
                              !canOperate ||
                              session.importedThreadId !== null ||
                              deletingSessionId !== null ||
                              !importable(session)
                            }
                            onClick={() => void deleteNativeSession(session)}
                          >
                            <Trash2Icon aria-hidden />
                            {deletingSessionId === session.sessionId
                              ? gt`Deleting`
                              : gt`Delete from ${{ agent }}`}
                          </Button>
                        </span>
                      ) : null}
                    </li>
                  );
                })}
              </ul>

              {canImport ? (
                <div className="s2-b07-bar">
                  {failedIds.length > 0 ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={importBlock !== null}
                      onClick={() => void importBatch(failedIds)}
                    >
                      <RotateCcwIcon aria-hidden />
                      {failedIds.length === 1
                        ? gt`Retry the failed one`
                        : gt`Retry ${{ count: failedIds.length }} failed`}
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    variant="default"
                    disabled={
                      importBlock !== null || selected.length === 0 || batch?.running === true
                    }
                    onClick={() => void importBatch(selected.map((session) => session.sessionId))}
                  >
                    <DownloadIcon aria-hidden />
                    {selected.length === 0
                      ? gt`Import into ${{ project: projectName }}`
                      : gt`Import ${{ count: selected.length }} into ${{ project: projectName }}`}
                  </Button>
                  <p className="s2-b07-muted" role="status">
                    {importBlock ??
                      batchStatus ??
                      gt`Tick the sessions to bring into ${{ project: projectName }}.`}
                  </p>
                </div>
              ) : (
                <p className="s2-b07-note">
                  {gt`Importing is off: ${{ agent }} doesn't report that it can reopen sessions.`}
                </p>
              )}
            </div>
          ) : null}

          {groups.elsewhere.length > 0 ? (
            <div className="s2-b07-group">
              <h5>
                <T>
                  Can't import here{" "}
                  <span className="s2-b07-count">
                    <Var>{groups.elsewhere.length}</Var>
                  </span>
                </T>
              </h5>
              <ul>
                {groups.elsewhere.map((session) => (
                  <li key={session.sessionId} className="s2-b07-row" data-available="false">
                    <span className="s2-b07-row-body">
                      <span className="s2-b07-row-title">{sessionLabel(session)}</span>
                      <span className="s2-b07-row-meta">
                        <Chip
                          tone="quiet"
                          icon={<BanIcon />}
                          text={gt`Started in another folder, outside ${{ project: projectName }}.`}
                        />
                        <code>{session.cwd}</code>
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {nextCursor !== null ? (
            <div className="s2-b07-more">
              <Button
                type="button"
                size="xs"
                variant="ghost-muted"
                disabled={!canRead || loading}
                onClick={() => void loadSessions(nextCursor)}
              >
                {loading ? gt`Loading` : gt`Load more`}
              </Button>
            </div>
          ) : null}
        </section>
      ) : null}

      {canConfigureProviders ? (
        <section className="s2-b07-part" aria-labelledby={`${domId}-providers`}>
          <div className="s2-b07-part-head">
            <h4 id={`${domId}-providers`}>{gt`Connected providers`}</h4>
            <p>
              {target !== null
                ? gt`Where ${{ agent }} sends its own requests in ${{ project: projectName }}. Headers are write-only: saved values are never shown or read back.`
                : gt`Where ${{ agent }} sends its own requests. Headers are write-only: saved values are never shown or read back.`}
            </p>
          </div>
          <div className="s2-b07-bar">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={
                !canRead || loadingProviders || savingProviderId !== null || projectId === null
              }
              onClick={() => void loadProviders()}
            >
              {loadingProviders ? <HourglassIcon aria-hidden /> : <RefreshCwIcon aria-hidden />}
              {loadingProviders
                ? gt`Loading`
                : providers.length === 0
                  ? gt`List providers`
                  : gt`Refresh`}
            </Button>
            {providersError !== null ? (
              <p className="s2-b07-muted" role="status">
                {gt`Couldn't list providers. Nothing else changed. ${{ reason: providersError }}`}
              </p>
            ) : null}
          </div>
          {providersListed && providers.length === 0 && !loadingProviders ? (
            <p className="s2-b07-note">{gt`No providers to set up from ${{ agent }}.`}</p>
          ) : null}
          {providers.map((provider) => {
            const id = provider.providerId;
            const base = `${domId}-p-${id}`;
            const draft = draftOf(provider);
            const saving = savingProviderId === id;
            const urlIssue = draft.urlTouched ? baseUrlProblem(draft.baseUrl) : null;
            const headerProblem = headerProblems[id] ?? null;
            const saveError = saveErrors[id];
            const why = props.readOnly
              ? gt`You can look at these settings here but not change them.`
              : !canManage
                ? gt`This connection can't change provider settings.`
                : provider.supported.length === 0
                  ? gt`The agent reports no protocol this app can set.`
                  : null;
            const locked = why !== null || savingProviderId !== null;
            return (
              <div
                key={id}
                className="s2-b07-provider"
                aria-labelledby={`${base}-name`}
                role="group"
              >
                <div className="s2-b07-provider-head">
                  <h5 id={`${base}-name`}>
                    <KeyRoundIcon aria-hidden />
                    {id}
                  </h5>
                  <Chip
                    tone={provider.current !== null ? "ok" : provider.required ? "wait" : "quiet"}
                    icon={
                      provider.current !== null ? (
                        <CheckIcon />
                      ) : provider.required ? (
                        <CircleAlertIcon />
                      ) : (
                        <PowerIcon />
                      )
                    }
                    text={
                      provider.current === null
                        ? provider.required
                          ? gt`Off, the agent needs it`
                          : gt({ context: "ACP provider status" })`Off`
                        : provider.required
                          ? gt`Set up, the agent needs it`
                          : gt({ context: "ACP provider status" })`Set up`
                    }
                  />
                </div>
                {provider.current !== null ? (
                  <p className="s2-b07-row-meta">
                    {gt`Saved: ${{ protocol: provider.current.apiType }} · ${{ address: provider.current.baseUrl }}`}
                  </p>
                ) : null}
                {saveError !== undefined ? (
                  <p className="s2-b07-reason" data-tone="bad" role="alert">
                    <CircleAlertIcon aria-hidden />
                    <span>
                      {gt`Couldn't save. The saved settings above are unchanged.`}
                      {saveError.message === null ? null : <> {saveError.message}</>}
                      {saveError.headersSent ? <> {gt`Enter the headers again to retry.`}</> : null}
                    </span>
                  </p>
                ) : null}
                {why !== null ? (
                  <p className="s2-b07-reason" data-tone="quiet">
                    <LockIcon aria-hidden />
                    <span>{why}</span>
                  </p>
                ) : null}
                <form
                  key={`${id}:${formEpochs[id] ?? 0}`}
                  className="s2-b07-form"
                  noValidate
                  onSubmit={(event) => void saveProvider(event, provider)}
                >
                  <div className="s2-b07-field">
                    <span>
                      <T>Protocol</T>
                    </span>
                    <Select
                      value={draft.apiType}
                      disabled={locked}
                      onValueChange={(value) => {
                        if (value !== null) updateDraft(provider, { apiType: value });
                      }}
                    >
                      <SelectTrigger aria-label={gt`${{ provider: id }} protocol`} size="sm">
                        <SelectValue>{draft.apiType}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        {provider.supported.map((protocol) => (
                          <SelectItem key={protocol} value={protocol}>
                            {protocol}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  </div>
                  <label className="s2-b07-field">
                    <span>
                      <T>Base URL</T>
                    </span>
                    <Input
                      size="sm"
                      type="url"
                      name="baseUrl"
                      inputMode="url"
                      autoComplete="off"
                      spellCheck={false}
                      aria-label={gt`${{ provider: id }} base URL`}
                      aria-invalid={urlIssue !== null || undefined}
                      aria-describedby={urlIssue !== null ? `${base}-url-error` : undefined}
                      placeholder="https://api.example.com"
                      value={draft.baseUrl}
                      disabled={locked}
                      onValueChange={(value) => updateDraft(provider, { baseUrl: value })}
                      onBlur={() => updateDraft(provider, { urlTouched: true })}
                    />
                    {urlIssue !== null ? (
                      <span id={`${base}-url-error`} className="s2-b07-error" role="alert">
                        {urlIssue === "empty"
                          ? gt`Enter the address the agent should call, like https://api.example.com.`
                          : urlIssue === "protocol"
                            ? gt`Use an address that starts with https:// or http://.`
                            : gt`Enter a full address, like https://api.example.com.`}
                      </span>
                    ) : null}
                  </label>
                  <label className="s2-b07-field" data-wide="">
                    <span>
                      <T>Headers</T>
                    </span>
                    <span id={`${base}-headers-hint`} className="s2-b07-hint">
                      {gt`Optional JSON, like ${{ example: MASKED_HEADERS_EXAMPLE }}. Saving replaces the stored headers, so enter them each time.`}
                    </span>
                    <Input
                      size="sm"
                      type="password"
                      name="headers"
                      autoComplete="off"
                      spellCheck={false}
                      aria-label={gt`${{ provider: id }} write-only headers JSON`}
                      aria-describedby={
                        headerProblem !== null
                          ? `${base}-headers-hint ${base}-headers-error`
                          : `${base}-headers-hint`
                      }
                      aria-invalid={headerProblem !== null || undefined}
                      placeholder={MASKED_HEADERS_EXAMPLE}
                      defaultValue=""
                      disabled={locked}
                      onValueChange={(value) => {
                        if (headerProblem === null) return;
                        const next = readHeaders(value);
                        setHeaderProblems((current) =>
                          next.ok ? without(current, id) : { ...current, [id]: next.problem },
                        );
                      }}
                      onBlur={(event) => {
                        const next = readHeaders(event.currentTarget.value);
                        setHeaderProblems((current) =>
                          next.ok ? without(current, id) : { ...current, [id]: next.problem },
                        );
                      }}
                    />
                    {headerProblem !== null ? (
                      <span id={`${base}-headers-error`} className="s2-b07-error" role="alert">
                        <HeaderProblemText problem={headerProblem} />
                      </span>
                    ) : null}
                  </label>
                  <div className="s2-b07-form-end">
                    {!provider.required && provider.current !== null ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost-muted"
                        disabled={locked || loadingProviders}
                        onClick={() => void turnOffProvider(provider)}
                      >
                        <PowerIcon aria-hidden />
                        {gt`Turn off`}
                      </Button>
                    ) : null}
                    <Button
                      type="submit"
                      size="xs"
                      variant="outline"
                      disabled={locked || loadingProviders}
                    >
                      {saving ? gt`Saving` : gt({ context: "verb" })`Save`}
                    </Button>
                  </div>
                </form>
              </div>
            );
          })}
        </section>
      ) : null}

      {canLogout ? (
        <section className="s2-b07-part" aria-labelledby={`${domId}-account`}>
          <div className="s2-b07-part-head">
            <h4 id={`${domId}-account`}>{gt`Agent account`}</h4>
            <p>{gt`The agent keeps this sign-in itself.`}</p>
          </div>
          <div className="s2-b07-bar">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={props.readOnly || loggingOut}
              onClick={() => void logoutAgent()}
            >
              <LogOutIcon aria-hidden />
              {loggingOut ? gt`Logging out` : gt`Log out`}
            </Button>
          </div>
        </section>
      ) : null}
    </div>
  );
}

function HeaderProblemText({ problem }: { readonly problem: HeaderProblem }) {
  const gt = useGT();
  switch (problem) {
    case "json":
      return <>{gt`Not JSON. Write it like ${{ example: MASKED_HEADERS_EXAMPLE }}.`}</>;
    case "shape":
      return (
        <>
          {gt`Use one object of names and text values, like ${{ example: MASKED_HEADERS_EXAMPLE }}.`}
        </>
      );
    case "count":
      return <T>Use at most 32 headers.</T>;
    case "name":
      return <T>Every header needs a name of up to 128 characters.</T>;
    case "value":
      return <T>Every header value must be text in quotes, up to 8192 characters.</T>;
  }
}

function Chip({
  tone,
  icon,
  text,
}: {
  readonly tone: "ok" | "busy" | "wait" | "bad" | "quiet";
  readonly icon: ReactNode;
  readonly text: string;
}) {
  return (
    <span className="s2-b07-chip" data-tone={tone}>
      <span aria-hidden className="s2-b07-chip-icon">
        {icon}
      </span>
      {text}
    </span>
  );
}
