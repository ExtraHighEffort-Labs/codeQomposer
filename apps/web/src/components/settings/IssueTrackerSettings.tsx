import { useAtomValue } from "@effect/atom-react";
import {
  boundIssueTrackerScopes,
  hasIssueTrackerTeams,
  issueTrackerBindInput,
  issueTrackerBindingFor,
  issueTrackerBindings,
  issueTrackerConnectFailure,
  issueTrackerScopeOptions,
} from "@t3tools/client-runtime/state/issue-trackers";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { T, useGT, Var, plural, part } from "gt-react";
import { ChevronRightIcon, ExternalLinkIcon, PlusIcon } from "lucide-react";
import { useId, useState, type ElementType } from "react";
import type {
  EnvironmentId,
  IssueTrackerConnection,
  IssueTrackerConnectionList,
  ProjectId,
} from "@t3tools/contracts";

import { useEnvironmentQuery } from "../../state/query";
import { issueTrackerEnvironment } from "../../state/issueTrackers";
import { useProjects, useServerConfigs } from "../../state/entities";
import { useAtomCommand } from "../../state/use-atom-command";
import { JiraIcon, LinearIcon } from "../Icons";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button, InlineButton } from "../ui/button";
import { CheckboxMark } from "../ui/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SecretInput } from "./SecretInput";
import { SettingsGroup } from "./SettingsGroup";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import { useSearchableSetting } from "./settingsSearch";

type TrackerIcon = ElementType<{ className?: string }>;

/** Web art per tracker kind; the server supplies everything else about a tracker. */
const TRACKER_ICONS: Partial<Record<string, TrackerIcon>> = {
  jira: JiraIcon,
  linear: LinearIcon,
};

/** Two accounts of one tracker share its name, so labels add the workspace. */
function trackerLabel(tracker: IssueTrackerConnection): string {
  return tracker.workspace ? `${tracker.displayName} ${tracker.workspace}` : tracker.displayName;
}

/**
 * Standalone issue trackers for one environment: connect each with a credential, and bind the
 * environment's projects to the tracker's scopes so their issues list beside the git
 * host's. Generic over the trackers the server reports; nothing here names Linear but its icon.
 */
export function IssueTrackerSettings({
  environmentId,
  environmentLabel,
  named,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  /** The page covers several environments, and these trackers belong to one of them. */
  readonly named: boolean;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const query = useEnvironmentQuery(
    issueTrackerEnvironment.connections({ environmentId, input: {} }),
  );
  const canAddAccounts =
    useServerConfigs().get(environmentId)?.environment.capabilities.issueTrackerAccounts === true;
  const trackers = query.data?.trackers ?? [];
  const accounts = query.data?.accounts ?? [];
  return (
    <FoldedSettingsSection
      id={searchableSetting("issue-trackers").id}
      title={
        named ? gt`Issue trackers on ${{ environment: environmentLabel }}` : gt`Issue trackers`
      }
      summary={gt`Connect trackers and link projects to their issues`}
    >
      {query.data !== null && trackers.length === 0 ? (
        <p className="mh-set-hint">
          <T>
            No standalone issue trackers are available on <Var>{environmentLabel}</Var>. Add a
            project with a supported Git remote to see its issues.
          </T>
        </p>
      ) : query.data !== null ? (
        trackers.flatMap((tracker) => {
          const added = accounts.filter((account) => account.tracker === tracker.tracker);
          // Another account is added from the first one's row, which stays while any is connected.
          const canAddAccount = canAddAccounts && (tracker.connected || added.length > 0);
          return [tracker, ...added].map((account) => (
            <TrackerRow
              // Drafts belong to one environment; switching must not carry them over.
              key={`${tracker.tracker}-${account.accountId ?? ""}-${environmentId}`}
              environmentId={environmentId}
              environmentLabel={environmentLabel}
              tracker={account}
              bindings={issueTrackerBindings(query.data)}
              refreshing={query.isPending}
              refreshFailed={query.error !== null}
              canAddAccount={canAddAccount && account.accountId === undefined}
            />
          ));
        })
      ) : query.error !== null ? (
        <div role="alert" className="mh-set-empty">
          <h3>
            <T>Could not load issue trackers</T>
          </h3>
          <p>{query.error}</p>
          <Button size="sm" variant="outline" onClick={query.refresh}>
            <T>Retry</T>
          </Button>
        </div>
      ) : (
        <p role="status" className="mh-set-hint">
          <T>Loading issue trackers</T>
        </p>
      )}
    </FoldedSettingsSection>
  );
}

/** The line under a tracker's name. A connected tracker lists nothing until a project is linked. */
function TrackerStatus({
  tracker,
  linked,
}: {
  readonly tracker: IssueTrackerConnection;
  readonly linked: number;
}) {
  const gt = useGT();
  if (!tracker.connected) return <T>Not connected.</T>;
  if (tracker.account === null) {
    return (
      <span className="mh-set-source-error">
        {tracker.detail ?? <T>The saved key was refused. Enter a new one.</T>}
      </span>
    );
  }
  return linked === 0
    ? gt`Connected as ${{ account: tracker.account }}. Link a project to list its issues.`
    : gt`${plural(
        { count: linked },
        {
          one: part`Connected as ${{ account: tracker.account }}, ${{ count: linked }} project linked.`,
          other: part`Connected as ${{ account: tracker.account }}, ${{ count: linked }} projects linked.`,
        },
      )}`;
}

function TrackerRow({
  environmentId,
  environmentLabel,
  tracker,
  bindings,
  refreshing,
  refreshFailed,
  canAddAccount,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly tracker: IssueTrackerConnection;
  readonly bindings: IssueTrackerConnectionList["bindings"];
  readonly refreshing: boolean;
  readonly refreshFailed: boolean;
  readonly canAddAccount: boolean;
}) {
  const gt = useGT();
  const Icon = TRACKER_ICONS[tracker.tracker];
  const usable = tracker.connected && tracker.account !== null;
  const linked = Object.values(bindings).filter(
    (binding) => boundIssueTrackerScopes(tracker, binding).length > 0,
  ).length;

  return (
    <Collapsible>
      <div className="mh-set-item mh-set-source-row">
        {Icon ? <Icon className="size-4.5" aria-hidden /> : null}
        <div className="mh-set-item-body">
          <h3 className="mh-set-item-title">
            {tracker.displayName}
            {tracker.workspace ? (
              <span className="mh-set-quiet truncate">{tracker.workspace}</span>
            ) : null}
          </h3>
          <p className="mh-set-item-note">
            <TrackerStatus tracker={tracker} linked={linked} />
          </p>
        </div>
        <div className="mh-set-item-end">
          <CollapsibleTrigger
            render={
              <Button
                size="xs"
                variant="ghost-muted"
                className="group/fold -me-2"
                aria-label={
                  usable
                    ? gt`Manage ${{ host: trackerLabel(tracker) }}`
                    : gt`Set up ${{ host: trackerLabel(tracker) }}`
                }
              />
            }
          >
            {usable ? <T>Manage</T> : <T>Set up</T>}
            <ChevronRightIcon
              aria-hidden
              className="transition-transform group-data-panel-open/fold:rotate-90 motion-reduce:transition-none"
            />
          </CollapsibleTrigger>
        </div>
      </div>
      {/* Kept mounted so a pick awaiting its refresh stays locked when the panel is reopened. */}
      <CollapsiblePanel keepMounted>
        <div className="mh-set-source-panel">
          <TrackerCredential
            environmentId={environmentId}
            environmentLabel={environmentLabel}
            tracker={tracker}
          />
          {usable ? (
            <ProjectBindings
              environmentId={environmentId}
              tracker={tracker}
              bindings={bindings}
              refreshing={refreshing}
              refreshFailed={refreshFailed}
            />
          ) : null}
          {canAddAccount ? (
            <AddAccount
              environmentId={environmentId}
              environmentLabel={environmentLabel}
              tracker={tracker}
            />
          ) : null}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}

function TrackerCredential({
  environmentId,
  environmentLabel,
  tracker,
  onAdded,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly tracker: IssueTrackerConnection;
  /** Set when the key is for another account, which leaves this one's key alone. */
  readonly onAdded?: () => void;
}) {
  const gt = useGT();
  const id = useId();
  const canEdit = useAtomValue(issueTrackerEnvironment.connect.permissionAtom(environmentId));
  const connect = useAtomCommand(issueTrackerEnvironment.connect, {
    label: `connect ${tracker.displayName}`,
  });
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState("");
  // What the tracker needs beside its key, such as a Jira site and email.
  const fields = tracker.credential.fields ?? [];
  const [values, setValues] = useState<Readonly<Record<string, string>>>(
    onAdded ? {} : (tracker.fields ?? {}),
  );
  // `field` names the input that is missing, or null for the key and the request itself.
  const [failure, setFailure] = useState<{
    readonly field: string | null;
    readonly text: string;
  } | null>(null);
  const keyFailure = failure?.field === null ? failure.text : null;
  const replacing = onAdded === undefined && tracker.connected;

  const submit = async (token: string | null) => {
    const missing = fields.find((field) => !values[field.key]?.trim());
    if (token !== null && missing !== undefined) {
      setFailure({
        field: missing.key,
        text: gt`Enter the ${{ field: missing.label.toLowerCase() }} first.`,
      });
      return;
    }
    setBusy(true);
    setFailure(null);
    const result = await connect({
      environmentId,
      input: {
        tracker: tracker.tracker,
        token,
        ...(onAdded ? { addAccount: true } : { accountId: tracker.accountId }),
        ...(token === null || fields.length === 0
          ? {}
          : {
              fields: Object.fromEntries(
                fields.map((field) => [field.key, values[field.key]!.trim()]),
              ),
            }),
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setDraft("");
      onAdded?.();
      return;
    }
    setFailure({
      field: null,
      text:
        issueTrackerConnectFailure(squashAtomCommandFailure(result)) ??
        gt`The request failed. Try again.`,
    });
  };

  return (
    <form
      noValidate
      className="mh-set-source-part"
      onSubmit={(event) => {
        event.preventDefault();
        if (draft.trim()) void submit(draft.trim());
        else setFailure({ field: null, text: gt`Paste a key to connect.` });
      }}
    >
      {/* Locked while saving, so an edit made mid-request is not overwritten by the saved value. */}
      <fieldset disabled={!canEdit || busy} className="mh-set-source-fieldset">
        {fields.map((field) => {
          const invalid = failure?.field === field.key;
          return (
            <div key={field.key} className="mh-set-source-field">
              <label htmlFor={`${id}-${field.key}`}>{field.label}</label>
              <Input
                id={`${id}-${field.key}`}
                size="sm"
                autoComplete="off"
                spellCheck={false}
                placeholder={field.placeholder ?? undefined}
                value={values[field.key] ?? ""}
                aria-invalid={invalid || undefined}
                aria-describedby={invalid ? `${id}-${field.key}-error` : undefined}
                onChange={(event) => {
                  setFailure(null);
                  setValues({ ...values, [field.key]: event.target.value });
                }}
              />
              {invalid ? (
                <p id={`${id}-${field.key}-error`} role="alert" className="mh-set-source-error">
                  {failure.text}
                </p>
              ) : null}
            </div>
          );
        })}
        <div className="mh-set-source-field">
          <label htmlFor={`${id}-key`}>{tracker.credential.label}</label>
          <SecretInput
            id={`${id}-key`}
            size="sm"
            configured={replacing}
            value={draft}
            aria-invalid={keyFailure !== null || undefined}
            aria-describedby={keyFailure === null ? `${id}-help` : `${id}-error`}
            onChange={(event) => {
              setFailure(null);
              setDraft(event.target.value);
            }}
          />
          {keyFailure !== null ? (
            <p id={`${id}-error`} role="alert" className="mh-set-source-error">
              {keyFailure}
            </p>
          ) : (
            <p id={`${id}-help`} className="mh-set-source-help">
              <T>
                Stored on <Var>{environmentLabel}</Var>.
              </T>{" "}
              {tracker.credential.helpUrl ? (
                <InlineButton
                  render={
                    <a
                      href={tracker.credential.helpUrl}
                      target="_blank"
                      rel="noreferrer noopener"
                    />
                  }
                >
                  <T>Create one</T>
                  <ExternalLinkIcon aria-hidden className="size-3" />
                </InlineButton>
              ) : null}
            </p>
          )}
        </div>
        <div className="mh-set-source-actions">
          <Button type="submit" size="sm">
            {busy ? <T>Connecting</T> : replacing ? <T>Replace</T> : <T>Connect</T>}
          </Button>
          {replacing ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => void submit(null)}
              aria-label={gt`Disconnect ${{ tracker: trackerLabel(tracker) }}`}
            >
              <T>Disconnect</T>
            </Button>
          ) : null}
          <p className="mh-set-source-help">
            {!canEdit
              ? gt`This connection cannot change issue trackers on ${{ environment: environmentLabel }}.`
              : replacing
                ? gt`Disconnecting also unlinks its projects.`
                : null}
          </p>
        </div>
      </fieldset>
    </form>
  );
}

/** A key for another account of the tracker, kept beside this one. */
function AddAccount({
  environmentId,
  environmentLabel,
  tracker,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly tracker: IssueTrackerConnection;
}) {
  const gt = useGT();
  const headingId = useId();
  const canEdit = useAtomValue(issueTrackerEnvironment.connect.permissionAtom(environmentId));
  const [adding, setAdding] = useState(false);
  return (
    <section aria-labelledby={headingId} className="mh-set-source-part">
      <div className="mh-set-source-head">
        <h4 id={headingId}>
          <T>Another account</T>
        </h4>
        <Button
          size="xs"
          variant="ghost-muted"
          aria-expanded={adding}
          disabled={!canEdit}
          onClick={() => setAdding((current) => !current)}
        >
          {adding ? (
            <T>Cancel</T>
          ) : (
            <>
              <PlusIcon aria-hidden />
              <T>Add account</T>
            </>
          )}
        </Button>
      </div>
      <p className="mh-set-source-note">
        {gt`Connect a second ${{ tracker: tracker.displayName }} workspace or user. The first one stays connected.`}
      </p>
      {adding ? (
        <TrackerCredential
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          tracker={tracker}
          onAdded={() => setAdding(false)}
        />
      ) : null}
    </section>
  );
}

/** One picker per project of this environment: which of the tracker's scopes it reads, if any. */
function ProjectBindings({
  environmentId,
  tracker,
  bindings,
  refreshing,
  refreshFailed,
}: {
  readonly environmentId: EnvironmentId;
  readonly tracker: IssueTrackerConnection;
  readonly bindings: IssueTrackerConnectionList["bindings"];
  readonly refreshing: boolean;
  readonly refreshFailed: boolean;
}) {
  const gt = useGT();
  const headingId = useId();
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const canEdit = useAtomValue(issueTrackerEnvironment.bindProject.permissionAtom(environmentId));
  const bind = useAtomCommand(issueTrackerEnvironment.bindProject, {
    label: `bind project to ${tracker.displayName}`,
  });
  const [picks, setPicks] = useState<Partial<Record<ProjectId, ReadonlyArray<string>>>>({});
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const held = Object.values(picks).some((scopes) => scopes !== undefined);
  if (held && !saving && !refreshing && !refreshFailed) setPicks({});
  const busy = saving || (held && refreshing);
  const bound = (projectId: ProjectId) =>
    picks[projectId] ?? boundIssueTrackerScopes(tracker, bindings[projectId]);
  if (projects.length === 0 || !hasIssueTrackerTeams(tracker, bindings)) return null;

  const change = async (projectId: ProjectId, scopes: ReadonlyArray<string>) => {
    if (busy) return;
    const binding = issueTrackerBindingFor(tracker, bound(projectId), scopes);
    const before = picks[projectId];
    setSaving(true);
    setFailed(false);
    setPicks((current) => ({
      ...current,
      [projectId]: boundIssueTrackerScopes(tracker, binding ?? undefined),
    }));
    const result = await bind({
      environmentId,
      input: issueTrackerBindInput(projectId, tracker, binding),
    });
    if (result._tag !== "Success") {
      setPicks((current) => ({ ...current, [projectId]: before }));
      setFailed(true);
    }
    setSaving(false);
  };

  return (
    <section aria-labelledby={headingId} className="mh-set-source-part">
      <div className="mh-set-source-head">
        <h4 id={headingId}>
          <T>Projects</T>
        </h4>
      </div>
      <p className="mh-set-source-note">
        {gt`Pick one or more ${{ tracker: tracker.displayName }} ${{ scope: tracker.scopeNoun }}s for each project. Their issues list beside the repository's own, and agents file new issues in the first one unless asked for another.`}
      </p>
      {failed ? (
        <p role="alert" className="mh-set-source-error">
          <T>The link was not saved. Check the connection and choose it again.</T>
        </p>
      ) : null}
      <SettingsGroup>
        {projects.map((project) => {
          // A project bound to another tracker or account keeps that binding; this picker shows it unbound.
          const value = bound(project.id);
          return (
            <div key={project.id} className="mh-set-item mh-set-source-choice">
              <ProjectFavicon project={project} className="size-4 shrink-0" />
              <span className="mh-set-item-body">
                <span className="mh-set-item-title">
                  <span className="truncate">{project.title}</span>
                </span>
              </span>
              <span className="mh-set-item-end">
                <Select
                  multiple
                  value={[...value]}
                  disabled={!canEdit || busy}
                  onValueChange={(next) => void change(project.id, next)}
                >
                  <SelectTrigger
                    aria-label={gt`${{ tracker: trackerLabel(tracker) }} ${{ scope: tracker.scopeNoun }} for ${{ project: project.title }}`}
                    className="w-48 max-w-full"
                    size="sm"
                  >
                    <SelectValue>
                      {value.length === 0
                        ? gt`Not linked`
                        : value
                            .map(
                              (key) =>
                                tracker.scopes.find((scope) => scope.key === key)?.name ?? key,
                            )
                            .join(", ")}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    {issueTrackerScopeOptions(tracker, value).map((scope) => (
                      <SelectItem
                        key={scope.key}
                        value={scope.key}
                        disabled={!scope.addable}
                        // The checkbox marks each pick; Base UI's shading of selected rows reads as a cursor.
                        data-selected={undefined}
                      >
                        <span className="flex items-center gap-2">
                          <CheckboxMark checked={value.includes(scope.key)} />
                          {scope.name} ({scope.key})
                        </span>
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </span>
            </div>
          );
        })}
      </SettingsGroup>
    </section>
  );
}
