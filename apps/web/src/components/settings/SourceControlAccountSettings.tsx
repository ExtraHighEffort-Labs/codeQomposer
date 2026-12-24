import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId, SourceControlProviderAuth } from "@t3tools/contracts";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { BookMarkedIcon, EyeIcon, EyeOffIcon, PlusIcon, UsersIcon, XIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { T, useGT, Var } from "gt-react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { environmentProjects } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { sourceControlEnvironment } from "../../state/sourceControl";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingsGroup } from "./SettingsGroup";
import {
  accountOverrides,
  accountRuleCandidates,
  effectiveHostAccount,
  emptyHostAccountGroup,
  groupHostAccounts,
  type HostAccountGroup,
  newOverrideAccount,
  nextAccountRules,
  nextHostAccountChoices,
  projectRepositoryOn,
  withSavedRuleHosts,
} from "./SourceControlAccountSettings.logic";
import { SettingsInertControl, SettingsRow } from "./settingsLayout";
import {
  type HostCredentialSettings,
  readHostCredentialSettings,
  sourceControlClients,
  type SourceControlDefinition,
  type SourceControlHostCredentials,
} from "@t3tools/client-runtime/source-control-clients";
import { redactedPlaceholder } from "./RedactedSensitiveText";

type AccountChange = Parameters<typeof nextHostAccountChoices>[2];

/** Sentinel select value for "follow the CLI's active login"; logins never contain spaces. */
const ACTIVE_ACCOUNT = "active cli account";

function RedactedLogin(props: {
  readonly account: string;
  readonly revealed: boolean;
  readonly label?: string;
  readonly onToggle?: () => void;
}) {
  const gt = useGT();
  const content = props.revealed ? (
    <span className="min-w-0 truncate">{props.account}</span>
  ) : (
    <span className="min-w-0 truncate">
      <span className="select-none blur-xs" aria-hidden>
        {redactedPlaceholder(props.account)}
      </span>
      <span className="sr-only">{props.label ?? gt`Hidden account`}</span>
    </span>
  );
  return props.onToggle ? (
    <button
      type="button"
      className="flex min-w-0 cursor-pointer rounded-sm text-start outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      aria-label={
        props.revealed
          ? gt`Toggle source control account visibility: ${{ account: props.account }}`
          : gt`Toggle source control account visibility`
      }
      aria-pressed={props.revealed}
      onClick={props.onToggle}
    >
      {content}
    </button>
  ) : (
    content
  );
}

/** A login picker; with a `defaultLabel`, its first entry follows whatever the next rule picks. */
function HostAccountSelect(props: {
  readonly value: string | undefined;
  readonly accounts: ReadonlyArray<string>;
  readonly defaultLabel?: ReactNode;
  readonly revealed: boolean;
  readonly disabled: boolean;
  readonly ariaLabel: string;
  readonly align?: "start" | "end";
  readonly onChange: (account: string | null) => void;
}) {
  const gt = useGT();
  return (
    <Select
      value={props.value ?? ACTIVE_ACCOUNT}
      disabled={props.disabled}
      onValueChange={(value) => {
        if (typeof value !== "string") return;
        props.onChange(value === ACTIVE_ACCOUNT ? null : value);
      }}
    >
      <SelectTrigger size="sm" className="w-72 max-w-full" aria-label={props.ariaLabel}>
        <SelectValue>
          {(value: string) =>
            value === ACTIVE_ACCOUNT ? (
              props.defaultLabel
            ) : (
              <RedactedLogin revealed={props.revealed} account={value} />
            )
          }
        </SelectValue>
      </SelectTrigger>
      <SelectPopup align={props.align ?? "end"} alignItemWithTrigger={false}>
        {props.defaultLabel === undefined ? null : (
          <SelectItem value={ACTIVE_ACCOUNT}>{props.defaultLabel}</SelectItem>
        )}
        {props.accounts.map((account, index) => (
          <SelectItem key={account} value={account}>
            <RedactedLogin
              revealed={props.revealed}
              account={account}
              label={gt`Account ${{ number: index + 1 }}`}
            />
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function DefaultAccountLabel(props: {
  readonly account: string | null;
  readonly revealed: boolean;
}) {
  return (
    <span className="min-w-0 truncate">
      {props.account ? (
        <T>
          Default (<RedactedLogin revealed={props.revealed} account={props.account} />)
        </T>
      ) : (
        <T>Default</T>
      )}
    </span>
  );
}

function AccountOverrideRow(props: {
  readonly kind: "owner" | "repository";
  readonly name: string;
  readonly account: string;
  readonly accounts: ReadonlyArray<string>;
  readonly revealed: boolean;
  readonly disabled: boolean;
  readonly ariaLabel: string;
  readonly onChange: (account: string | null) => void;
}) {
  const gt = useGT();
  const stale = !props.accounts.includes(props.account);
  const Icon = props.kind === "owner" ? UsersIcon : BookMarkedIcon;
  return (
    <div className="mh-set-item mh-set-source-choice">
      <Icon aria-hidden className="size-3.5 text-muted-foreground" />
      <span className="mh-set-item-body">
        <span className="mh-set-item-title">
          <span className="min-w-0 wrap-anywhere">{props.name}</span>
        </span>
        {stale ? (
          <span className="mh-set-item-note">
            <T>
              This login is no longer signed in, so <Var>{props.name}</Var> uses the default
              account.
            </T>
          </span>
        ) : props.kind === "owner" ? (
          <span className="mh-set-item-note">
            <T>All of this owner&apos;s repositories</T>
          </span>
        ) : null}
      </span>
      <span className="mh-set-item-end">
        <HostAccountSelect
          value={props.account}
          accounts={props.accounts}
          revealed={props.revealed}
          disabled={props.disabled}
          ariaLabel={props.ariaLabel}
          onChange={props.onChange}
        />
        <Button
          size="icon-sm"
          variant="ghost-muted"
          disabled={props.disabled}
          aria-label={gt`Remove override for ${{ name: props.name }}`}
          onClick={() => props.onChange(null)}
        >
          <XIcon />
        </Button>
      </span>
    </div>
  );
}

function AddAccountOverrideMenu(props: {
  readonly owners: ReadonlyArray<string>;
  readonly repositories: ReadonlyArray<string>;
  readonly disabled: boolean;
  readonly onAdd: (kind: "owner" | "repository", name: string) => void;
}) {
  const empty = props.owners.length === 0 && props.repositories.length === 0;
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button type="button" size="xs" variant="outline" disabled={props.disabled || empty} />
        }
      >
        <PlusIcon />
        <T>Add override</T>
      </MenuTrigger>
      <MenuPopup align="end" className="max-h-80">
        {props.owners.length > 0 ? (
          <MenuGroup>
            <MenuGroupLabel>
              <T>Repository owners</T>
            </MenuGroupLabel>
            {props.owners.map((owner) => (
              <MenuItem key={owner} onClick={() => props.onAdd("owner", owner)}>
                <UsersIcon aria-hidden />
                {owner}
              </MenuItem>
            ))}
          </MenuGroup>
        ) : null}
        {props.repositories.length > 0 ? (
          <MenuGroup>
            <MenuGroupLabel>
              <T>Repositories</T>
            </MenuGroupLabel>
            {props.repositories.map((repository) => (
              <MenuItem key={repository} onClick={() => props.onAdd("repository", repository)}>
                <BookMarkedIcon aria-hidden />
                {repository}
              </MenuItem>
            ))}
          </MenuGroup>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

export function SourceControlAccountSettings({
  environmentId,
  environmentLabel,
  definition,
  credentials,
  auth,
  onSaved,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly definition: SourceControlDefinition;
  readonly credentials: SourceControlHostCredentials;
  readonly auth: SourceControlProviderAuth;
  readonly onSaved: () => void;
}) {
  const gt = useGT();
  const headingId = useId();
  const { hosts } = useEnvironmentSettings(environmentId, (settings) =>
    readHostCredentialSettings(settings, definition.kind),
  );
  const { label } = definition;
  const { cliName } = credentials;
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: `save ${label} account settings`,
  });
  const canUpdate = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const groups = withSavedRuleHosts(groupHostAccounts(auth.accounts ?? []), hosts);
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const identities = credentials.accountRules
    ? projects
        .filter((project) => project.environmentId === environmentId)
        .map((project) => project.repositoryIdentity)
    : [];

  const save = async (host: string, change: AccountChange) => {
    setSaving(true);
    setSaveFailed(false);
    const result = await updateSettings({
      environmentId,
      input: {
        patch: {
          sourceControlHosts: {
            [definition.kind]: { hosts: nextHostAccountChoices(hosts, host, change) },
          },
        },
      },
    });
    setSaving(false);
    if (result._tag === "Success") onSaved();
    else setSaveFailed(true);
  };

  return (
    <section aria-labelledby={headingId} className="mh-set-source-part">
      <div className="mh-set-source-head">
        <h4 id={headingId}>
          <T>Accounts</T>
        </h4>
        {groups.length > 0 ? (
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={() => setRevealed((current) => !current)}
            aria-label={revealed ? gt`Hide ${{ label }} accounts` : gt`Show ${{ label }} accounts`}
          >
            {revealed ? (
              <T context="reveal account names">Hide</T>
            ) : (
              <T context="reveal account names">Show</T>
            )}
          </Button>
        ) : null}
      </div>
      {groups.length === 0 ? (
        <p className="mh-set-source-note">
          <T>
            No accounts yet. After{" "}
            <Var>
              <code className="mh-set-source-code">{credentials.loginCommand}</code>
            </Var>{" "}
            on <Var>{environmentLabel}</Var>, choose Rescan to pick the account each host uses.
          </T>
        </p>
      ) : (
        <>
          <p className="mh-set-source-note">
            <T>
              Which{" "}
              <Var>
                <code className="mh-set-source-code">{cliName}</code>
              </Var>{" "}
              login each <Var>{label}</Var> host uses. Turn a host off to stop using it.
            </T>
          </p>
          {saveFailed ? (
            <p role="alert" className="mh-set-source-error">
              <T>The change was not saved. Check the connection and try again.</T>
            </p>
          ) : null}
          <SettingsGroup>
            {groups.map((group) => (
              <HostAccounts
                key={group.host}
                group={group}
                label={label}
                cliName={cliName}
                choice={hosts[group.host]}
                candidates={
                  credentials.accountRules
                    ? accountRuleCandidates(
                        definition.kind,
                        group.host,
                        identities,
                        hosts[group.host],
                      )
                    : null
                }
                disabled={saving || !canUpdate}
                revealed={revealed}
                onToggleRevealed={() => setRevealed((current) => !current)}
                onChange={(change) => void save(group.host, change)}
              />
            ))}
          </SettingsGroup>
        </>
      )}
    </section>
  );
}

function HostAccounts({
  group,
  label,
  cliName,
  choice,
  candidates,
  disabled,
  revealed,
  onToggleRevealed,
  onChange,
}: {
  readonly group: HostAccountGroup;
  readonly label: string;
  readonly cliName: string;
  readonly choice: HostCredentialSettings["hosts"][string] | undefined;
  /** What can still get its own login; null for a host without account rules. */
  readonly candidates: ReturnType<typeof accountRuleCandidates> | null;
  readonly disabled: boolean;
  readonly revealed: boolean;
  readonly onToggleRevealed: () => void;
  readonly onChange: (change: AccountChange) => void;
}) {
  const gt = useGT();
  const enabled = choice?.enabled ?? true;
  const chosen = choice?.account;
  const stalePin = chosen !== undefined && !group.selectable.includes(chosen);
  const [only] = group.selectable;
  const activeLogin = (
    <span className="min-w-0 truncate">
      {group.activeAccount ? (
        <T>
          Active <Var>{cliName}</Var> login (
          <Var>
            <RedactedLogin revealed={revealed} account={group.activeAccount} />
          </Var>
          )
        </T>
      ) : (
        <T>
          Active <Var>{cliName}</Var> login
        </T>
      )}
    </span>
  );

  const overrides = accountOverrides(choice);
  const setRule = (kind: "owner" | "repository", name: string, account: string | null) =>
    onChange(
      kind === "owner"
        ? { owners: nextAccountRules(choice?.owners, name, account) }
        : { repositories: nextAccountRules(choice?.repositories, name, account) },
    );

  return (
    <>
      <div className="mh-set-item">
        <div className="mh-set-item-body gap-1">
          <span className="mh-set-item-title">{group.host}</span>
          {group.selectable.length === 1 && only !== undefined ? (
            <span className="mh-set-item-note flex items-center gap-1">
              <T>
                Signed in as{" "}
                <Var>
                  <RedactedLogin revealed={revealed} account={only} onToggle={onToggleRevealed} />
                </Var>
              </T>
            </span>
          ) : null}
          {group.selectable.length > 1 ? (
            <HostAccountSelect
              value={stalePin ? undefined : chosen}
              accounts={group.selectable}
              defaultLabel={activeLogin}
              revealed={revealed}
              disabled={disabled || !enabled}
              ariaLabel={gt`${{ label }} account for ${{ host: group.host }}`}
              align="start"
              onChange={(account) => onChange({ account })}
            />
          ) : null}
          {stalePin ? (
            <span className="mh-set-source-aside">
              <span>
                <T>
                  The chosen login is no longer signed in, so the active <Var>{cliName}</Var> login
                  is used.
                </T>
              </span>
              <Button
                size="xs"
                variant="outline"
                disabled={disabled}
                onClick={() => onChange({ account: null })}
              >
                <T>Use active login</T>
              </Button>
            </span>
          ) : null}
          {group.broken.map((entry) => (
            <span key={entry.account} className="mh-set-source-aside">
              <RedactedLogin
                revealed={revealed}
                account={entry.account}
                onToggle={onToggleRevealed}
              />
              <span>
                {entry.error ? (
                  <T>
                    cannot be used: <Var>{entry.error}</Var>
                  </T>
                ) : (
                  <T>
                    cannot be used. Sign it in again with <Var>{cliName}</Var>.
                  </T>
                )}
              </span>
            </span>
          ))}
          {group.environmentVariable ? (
            <span className="mh-set-source-aside">
              <span>
                <T>
                  <Var>
                    <code className="mh-set-source-code">{group.environmentVariable}</code>
                  </Var>{" "}
                  is set on the server, so it overrides the account chosen here until it is unset.
                </T>
              </span>
            </span>
          ) : null}
        </div>
        <div className="mh-set-item-end">
          <Switch
            checked={enabled}
            disabled={disabled}
            aria-label={gt`Use ${{ label }} on ${{ host: group.host }}`}
            onCheckedChange={(checked) => onChange({ enabled: checked })}
          />
        </div>
      </div>

      {/* Overrides only matter where there is more than one login; saved ones stay visible. */}
      {candidates !== null && (group.selectable.length > 1 || overrides.length > 0) ? (
        <>
          <div className="mh-set-item mh-set-source-choice">
            <div className="mh-set-item-body">
              <span className="mh-set-item-title">
                <T>Overrides</T>
              </span>
              {overrides.length === 0 ? (
                <span className="mh-set-item-note">
                  <T>
                    Every repository uses the default account. Add an override to use another login
                    for one owner or repository.
                  </T>
                </span>
              ) : null}
            </div>
            <div className="mh-set-item-end">
              <AddAccountOverrideMenu
                owners={candidates.owners}
                repositories={candidates.repositories}
                disabled={disabled || !enabled || group.selectable.length < 2}
                onAdd={(kind, name) => {
                  const account = newOverrideAccount(group, choice, kind, name);
                  if (account !== null) setRule(kind, name, account);
                }}
              />
            </div>
          </div>
          {overrides.map((override) => (
            <AccountOverrideRow
              key={`${override.kind}:${override.name}`}
              kind={override.kind}
              name={override.name}
              account={override.account}
              accounts={group.selectable}
              revealed={revealed}
              disabled={disabled || !enabled}
              ariaLabel={
                override.kind === "owner"
                  ? gt`${{ label }} account for ${{ owner: override.name }} on ${{ host: group.host }}`
                  : gt`${{ label }} account for ${{ repository: override.name }} on ${{ host: group.host }}`
              }
              onChange={(account) => setRule(override.kind, override.name, account)}
            />
          ))}
        </>
      ) : null}
    </>
  );
}

/** A project's own login, in its source control settings, for a forge with account rules. */
export function ProjectSourceControlAccountRow({
  environmentId,
  projectId,
  environmentLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly environmentLabel: string | null;
}) {
  const gt = useGT();
  const project = useAtomValue(
    environmentProjects.projectAtom(scopeProjectRef(environmentId, projectId)),
  );
  const definition =
    project?.repositoryIdentity?.provider === undefined
      ? undefined
      : sourceControlClients.find(project.repositoryIdentity.provider);
  const ruled = definition?.credentials?.accountRules === true ? definition : undefined;
  const discovery = useEnvironmentQuery(
    ruled === undefined ? null : sourceControlEnvironment.discovery({ environmentId, input: {} }),
  );
  const settings = useEnvironmentSettings(environmentId, (value) =>
    ruled === undefined ? null : readHostCredentialSettings(value, ruled.kind),
  );
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "save repository account",
  });
  const [saving, setSaving] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const writable = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const target =
    ruled === undefined ? null : projectRepositoryOn(ruled.kind, project?.repositoryIdentity);
  const auth = discovery.data?.sourceControlProviders.find(
    (provider) => provider.kind === ruled?.kind,
  )?.auth;
  // Until discovery answers nothing is known; after, a host it no longer lists keeps the row so a
  // saved override can still be cleared.
  const group =
    target === null || discovery.data === null
      ? undefined
      : (groupHostAccounts(auth?.accounts ?? []).find((entry) => entry.host === target.host) ??
        emptyHostAccountGroup(target.host));
  if (ruled === undefined || settings === null || target === null || group === undefined) {
    return null;
  }
  const choice = settings.hosts[target.host];
  const rule = choice?.repositories?.[target.repository];
  if (group.selectable.length < 2 && rule === undefined) return null;
  const stale = rule !== undefined && !group.selectable.includes(rule);
  const owner = target.repository.split("/")[0]!;
  const save = async (account: string | null) => {
    setSaving(true);
    await updateSettings({
      environmentId,
      input: {
        patch: {
          sourceControlHosts: {
            [ruled.kind]: {
              hosts: nextHostAccountChoices(settings.hosts, target.host, {
                repositories: nextAccountRules(choice?.repositories, target.repository, account),
              }),
            },
          },
        },
      },
    });
    setSaving(false);
  };
  const label = ruled.label;
  const picker = (
    <div className="flex items-center gap-1">
      <Button
        size="icon-xs"
        variant="ghost-muted"
        onClick={() => setRevealed((current) => !current)}
        aria-label={revealed ? gt`Hide ${{ label }} accounts` : gt`Show ${{ label }} accounts`}
        aria-pressed={revealed}
      >
        {revealed ? <EyeOffIcon /> : <EyeIcon />}
      </Button>
      {stale ? (
        <Button
          size="xs"
          variant="outline"
          disabled={saving || !writable}
          onClick={() => void save(null)}
        >
          <T>Clear override</T>
        </Button>
      ) : null}
      <HostAccountSelect
        value={stale ? undefined : rule}
        accounts={group.selectable}
        defaultLabel={
          <DefaultAccountLabel
            account={effectiveHostAccount(group, choice, owner)}
            revealed={revealed}
          />
        }
        revealed={revealed}
        disabled={saving || !writable || choice?.enabled === false}
        ariaLabel={gt`${{ label }} account for ${{ repository: target.repository }}`}
        onChange={(account) => void save(account)}
      />
    </div>
  );
  return (
    <SettingsRow
      id={`project-source-control-account-${environmentId}-${projectId}`}
      title={
        environmentLabel
          ? gt`${{ label }} account · ${{ environment: environmentLabel }}`
          : gt`${{ label }} account`
      }
      description={
        group.environmentVariable
          ? gt`${{ variable: group.environmentVariable }} is set on the server, so it overrides this choice until it is unset.`
          : stale
            ? gt`The chosen login is no longer signed in, so the default account is used.`
            : gt`The login pull requests in ${{ repository: target.repository }} are read and written as. Default follows the ${{ owner }} owner in Source control settings.`
      }
      control={
        writable ? (
          picker
        ) : (
          <SettingsInertControl
            reason={
              environmentLabel
                ? gt`This connection lacks permission to change settings on ${{ environments: environmentLabel }}.`
                : gt`This connection lacks permission to change settings on the selected environment.`
            }
          >
            {picker}
          </SettingsInertControl>
        )
      }
    />
  );
}
