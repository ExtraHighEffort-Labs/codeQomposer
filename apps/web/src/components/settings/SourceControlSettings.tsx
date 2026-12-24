import { RefreshIcon } from "~/components/ui/refresh-icon";
import { useAtomValue } from "@effect/atom-react";
import { Link, useLocation } from "@tanstack/react-router";
import { ChevronRightIcon } from "lucide-react";
import * as Option from "effect/Option";
import { useState, type ReactNode } from "react";
import type {
  SourceControlDiscoveryResult,
  SourceControlProviderDiscoveryItem,
  SourceControlProviderKind,
  VcsDiscoveryItem,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { sourceControlInstallHintText } from "@t3tools/client-runtime/contract-labels";
import { isSourceControlProviderOffered } from "@t3tools/client-runtime/operations/projects";
import {
  readHostCredentialSettings,
  sourceControlClients,
} from "@t3tools/client-runtime/source-control-clients";

import { useLiveRefresh } from "../../hooks/useLiveRefresh";
import { sourceControlIcon } from "../../sourceControlPresentation";
import type { EnvironmentPresentation } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { sourceControlEnvironment } from "../../state/sourceControl";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Skeleton } from "../ui/skeleton";
import { Switch } from "../ui/switch";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { IssueTrackerSettings } from "./IssueTrackerSettings";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import { DiffsSettingsSections } from "./SettingsPanels";
import { SettingsScopeNotice } from "./SettingsScopeNotice";
import { ProjectDefaultsSettings } from "./ProjectDefaultsSettings";
import { RedactedSensitiveText } from "./RedactedSensitiveText";
import { SettingsGroup } from "./SettingsGroup";
import { useSettingsScope } from "./SettingsScopeContext";
import { SourceControlAccountSettings } from "./SourceControlAccountSettings";
import { SourceControlAppSignInSettings } from "./SourceControlAppSignInSettings";
import { SourceControlHostSettings } from "./SourceControlHostSettings";
import {
  hasSavedCredential,
  hintParts,
  hostIsReady,
  signedOutReason,
  signInCommand,
  splitHosts,
  toolVersion,
} from "./SourceControlSettings.logic";
import { SourceControlTokenSettings } from "./SourceControlTokenSettings";
import { SourceControlWritingSettingsSection } from "./SourceControlWritingSettings";
import {
  SettingsLoadingNotice,
  SettingsPageContainer,
  SettingsSearchTarget,
  SettingsSection,
  useSettingsSearchTargetId,
} from "./settingsLayout";
import { sourceControlHostSettingsSearchId, useSearchableSetting } from "./settingsSearch";

const EMPTY_DISCOVERY_RESULT: SourceControlDiscoveryResult = {
  versionControlSystems: [],
  sourceControlProviders: [],
};

/** A server's hint, with its commands set as commands, its addresses as links and accounts hidden. */
function HintText({
  accounts,
  children,
}: {
  readonly accounts?: ReadonlyArray<string>;
  readonly children: string;
}) {
  return hintParts(children, accounts).map((part) =>
    part.kind === "account" ? (
      <RedactedAccount key={part.at} account={part.value} />
    ) : part.kind === "command" ? (
      <code key={part.at} className="mh-set-source-code">
        {part.value}
      </code>
    ) : part.kind === "link" ? (
      <a
        key={part.at}
        href={part.value}
        target="_blank"
        rel="noreferrer noopener"
        className="mh-set-source-link"
      >
        {part.value.replace(/^https?:\/\//, "").replace(/\/$/, "")}
      </a>
    ) : (
      part.value
    ),
  );
}

function RedactedAccount({ account }: { readonly account: string }) {
  const gt = useGT();
  return (
    <RedactedSensitiveText
      value={account}
      ariaLabel={gt`Toggle source control account visibility`}
      revealTooltip={gt`Click to reveal account`}
      hideTooltip={gt`Click to hide account`}
    />
  );
}

function hostIcon(item: SourceControlProviderDiscoveryItem): ReactNode {
  const definition = sourceControlClients.find(item.kind);
  if (!definition) return null;
  const Icon = sourceControlIcon(definition);
  return <Icon className="size-4.5" />;
}

type SavedHost = Parameters<typeof signedOutReason>[1];

/** Who a host is signed in as, or the next thing it needs, in one sentence. */
function HostStatus({
  item,
  saved,
  environmentLabel,
}: {
  readonly item: SourceControlProviderDiscoveryItem;
  readonly saved: SavedHost;
  readonly environmentLabel: string;
}) {
  const messages = useMessages();
  const definition = sourceControlClients.find(item.kind);
  const { auth, executable } = item;
  const hint = <HintText>{sourceControlInstallHintText(item.installHint, messages)}</HintText>;
  const detailText = Option.getOrNull(auth.detail);
  const accounts = [
    ...Option.toArray(auth.account),
    ...(auth.accounts ?? []).map((entry) => entry.account),
  ];
  const detail = detailText === null ? null : <HintText accounts={accounts}>{detailText}</HintText>;

  if (item.status !== "available") {
    return definition?.credentials ? (
      <T>
        Not set up. <Var>{hint}</Var> Or choose Set up to save a token.
      </T>
    ) : (
      <T>
        Not set up. <Var>{hint}</Var>
      </T>
    );
  }

  if (auth.status === "authenticated") {
    const account = Option.getOrNull(auth.account);
    if (account === null) return detail ?? <T>Signed in.</T>;
    return detail === null ? (
      <T>
        Signed in as{" "}
        <Var>
          <RedactedAccount account={account} />
        </Var>
        .
      </T>
    ) : (
      <T>
        Signed in as{" "}
        <Var>
          <RedactedAccount account={account} />
        </Var>
        . <Var>{detail}</Var>
      </T>
    );
  }

  if (auth.status === "unknown") {
    return (
      <T>
        Could not check the sign in. <Var>{detail ?? hint}</Var>
      </T>
    );
  }

  const reason = signedOutReason(auth, saved);
  if (reason === "hosts-off") {
    return (
      <T>
        Every <Var>{item.label}</Var> host is turned off. Choose Set up to turn one on.
      </T>
    );
  }
  // What the host said about the credential it was given beats advice on how to sign in.
  if (reason === "credential") {
    return (
      <T>
        Not signed in. <Var>{detail}</Var>
      </T>
    );
  }
  if (!executable) {
    return definition?.settings ? (
      <T>Not signed in. Choose Set up to add a token.</T>
    ) : (
      <T>
        Not signed in. <Var>{hint}</Var>
      </T>
    );
  }
  const command = signInCommand(executable);
  if (command === null) {
    return (
      <T>
        Not signed in. Sign in with{" "}
        <Var>
          <code className="mh-set-source-code">{executable}</code>
        </Var>{" "}
        on <Var>{environmentLabel}</Var>.
      </T>
    );
  }
  return definition?.settings ? (
    <T>
      Not signed in. Run{" "}
      <Var>
        <code className="mh-set-source-code">{command}</code>
      </Var>{" "}
      on <Var>{environmentLabel}</Var>, or choose Set up to save a token.
    </T>
  ) : (
    <T>
      Not signed in. Run{" "}
      <Var>
        <code className="mh-set-source-code">{command}</code>
      </Var>{" "}
      on <Var>{environmentLabel}</Var>.
    </T>
  );
}

function HostRow({
  item,
  saved,
  environmentLabel,
  offered,
  children,
}: {
  readonly item: SourceControlProviderDiscoveryItem;
  readonly saved: SavedHost;
  readonly environmentLabel: string;
  /** The switch chooses whether the project pickers offer the host. */
  readonly offered: {
    readonly checked: boolean;
    readonly disabled: boolean;
    readonly onChange: (checked: boolean) => void;
  };
  /** The host's accounts, token and sign in, when this app can set them. */
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const ready = hostIsReady(item);
  const [open, setOpen] = useState(false);
  const searchTargetId = useSettingsSearchTargetId();
  const [seenSearchTargetId, setSeenSearchTargetId] = useState<string | null>(null);
  if (seenSearchTargetId !== searchTargetId) {
    setSeenSearchTargetId(searchTargetId);
    if (searchTargetId === sourceControlHostSettingsSearchId(item.kind)) setOpen(true);
  }

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <div
        className="mh-set-item mh-set-source-row"
        data-quiet={ready || offered.checked ? undefined : ""}
      >
        {hostIcon(item)}
        <div className="mh-set-item-body">
          <h3 className="mh-set-item-title">{item.label}</h3>
          <p className="mh-set-item-note">
            <HostStatus item={item} saved={saved} environmentLabel={environmentLabel} />
          </p>
        </div>
        <div className="mh-set-item-end">
          {children !== undefined ? (
            <CollapsibleTrigger
              render={
                <Button
                  size="xs"
                  variant="ghost-muted"
                  className="group/fold"
                  aria-label={
                    ready ? gt`Manage ${{ host: item.label }}` : gt`Set up ${{ host: item.label }}`
                  }
                />
              }
            >
              {ready ? <T>Manage</T> : <T>Set up</T>}
              <ChevronRightIcon
                aria-hidden
                className="transition-transform group-data-panel-open/fold:rotate-90 motion-reduce:transition-none"
              />
            </CollapsibleTrigger>
          ) : null}
          <SharedTooltipTrigger
            render={
              <Switch
                checked={offered.checked}
                disabled={offered.disabled}
                onCheckedChange={offered.onChange}
                aria-label={gt`Offer ${{ label: item.label }} when adding or publishing a project`}
              />
            }
            label={<T>Offer when adding or publishing a project</T>}
          />
        </div>
      </div>
      {children !== undefined ? <CollapsiblePanel>{children}</CollapsiblePanel> : null}
    </Collapsible>
  );
}

function HostPanel({
  environment,
  item,
  onChanged,
}: {
  readonly environment: EnvironmentPresentation;
  readonly item: SourceControlProviderDiscoveryItem;
  readonly onChanged: () => void;
}) {
  const definition = sourceControlClients.find(item.kind);
  if (!definition?.settings) return null;
  const { environmentId } = environment;
  const { credentials, settings } = definition;
  return (
    <SettingsSearchTarget
      id={sourceControlHostSettingsSearchId(item.kind)}
      className="mh-set-source-panel"
    >
      {credentials ? (
        <>
          {credentials.appSignIn && item.appSignIn === true ? (
            <SourceControlAppSignInSettings
              environmentId={environmentId}
              definition={definition}
              appSignIn={credentials.appSignIn}
              account={Option.getOrNull(item.auth.account)}
              onChanged={onChanged}
            />
          ) : null}
          {item.status === "available" ? (
            <SourceControlAccountSettings
              environmentId={environmentId}
              environmentLabel={environment.label}
              definition={definition}
              credentials={credentials}
              auth={item.auth}
              onSaved={onChanged}
            />
          ) : null}
          <SourceControlTokenSettings
            environmentId={environmentId}
            environmentLabel={environment.label}
            definition={definition}
            credentials={credentials}
            onSaved={onChanged}
          />
        </>
      ) : (
        <SourceControlHostSettings
          environmentId={environmentId}
          environmentLabel={environment.label}
          definition={{ ...definition, settings }}
          onSaved={onChanged}
        />
      )}
    </SettingsSearchTarget>
  );
}

/** Hosts that are neither ready nor switched on, named while folded. */
function OtherHosts({
  items,
  children,
}: {
  readonly items: ReadonlyArray<SourceControlProviderDiscoveryItem>;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const searchTargetId = useSettingsSearchTargetId();
  const [seenSearchTargetId, setSeenSearchTargetId] = useState<string | null>(null);
  const targeted = items.some(
    (item) => sourceControlHostSettingsSearchId(item.kind) === searchTargetId,
  );
  if (seenSearchTargetId !== searchTargetId) {
    setSeenSearchTargetId(searchTargetId);
    if (targeted) setOpen(true);
  }
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger render={<button type="button" className="mh-set-fold" />}>
        <ChevronRightIcon aria-hidden />
        <span className="shrink-0">
          <T>Other hosts</T>
        </span>
        {open ? null : (
          <span className="mh-set-fold-summary">{items.map((item) => item.label).join(", ")}</span>
        )}
      </CollapsibleTrigger>
      {/* A search jump scrolls to a row inside, so it must not land in a panel still growing. */}
      <CollapsiblePanel animate={!targeted}>
        <SettingsGroup className="mh-set-source-others">{children}</SettingsGroup>
      </CollapsiblePanel>
    </Collapsible>
  );
}

function GitHosts({
  environment,
  items,
  onChanged,
}: {
  readonly environment: EnvironmentPresentation;
  readonly items: ReadonlyArray<SourceControlProviderDiscoveryItem>;
  readonly onChanged: () => void;
}) {
  const { environmentId, label } = environment;
  const settings = environment.serverConfig?.settings;
  const offeredProviders = settings?.offeredSourceControlProviders;
  // Set once, so a row does not move from under the pointer when it is switched on or signed in.
  const [first] = useState(() => splitHosts(items, offeredProviders).first);
  const [saveFailed, setSaveFailed] = useState(false);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "save source control providers",
  });
  const canUpdateSettings = useAtomValue(
    serverEnvironment.updateSettings.permissionAtom(environmentId),
  );
  const offer = async (kind: SourceControlProviderKind, checked: boolean) => {
    setSaveFailed(false);
    const saved = await updateSettings({
      environmentId,
      input: { patch: { offeredSourceControlProviders: { [kind]: checked } } },
    });
    if (saved._tag !== "Success") setSaveFailed(true);
  };
  const row = (item: SourceControlProviderDiscoveryItem) => (
    <HostRow
      key={item.kind}
      item={item}
      saved={{
        credential: hasSavedCredential(settings?.sourceControlHosts[item.kind]),
        hosts: settings ? readHostCredentialSettings(settings, item.kind).hosts : {},
      }}
      environmentLabel={label}
      offered={{
        checked: isSourceControlProviderOffered(offeredProviders, item.kind),
        disabled: !canUpdateSettings,
        onChange: (checked) => void offer(item.kind, checked),
      }}
    >
      {sourceControlClients.find(item.kind)?.settings ? (
        <HostPanel environment={environment} item={item} onChanged={onChanged} />
      ) : undefined}
    </HostRow>
  );
  const others = items.filter((item) => !first.includes(item.kind));

  return (
    <>
      {canUpdateSettings ? null : (
        <p className="mh-set-hint">
          <T>
            This connection cannot change settings on <Var>{label}</Var>.
          </T>
        </p>
      )}
      {saveFailed ? (
        <p role="alert" className="mh-set-hint" data-tone="bad">
          <T>The change was not saved. Check the connection and try again.</T>
        </p>
      ) : null}
      {first.flatMap((kind) => items.filter((item) => item.kind === kind)).map(row)}
      {others.length === 0 ? null : first.length === 0 ? (
        others.map(row)
      ) : (
        <OtherHosts items={others}>{others.map(row)}</OtherHosts>
      )}
    </>
  );
}

/** Versions found by the same check that reads the hosts. Nothing here can be changed. */
function MachineTools({
  title,
  environmentLabel,
  result,
}: {
  readonly title: string;
  readonly environmentLabel: string;
  readonly result: SourceControlDiscoveryResult;
}) {
  const gt = useGT();
  const tools = result.sourceControlProviders.filter(
    (item) => item.executable !== undefined && item.status === "available",
  );
  if (result.versionControlSystems.length === 0 && tools.length === 0) return null;
  return (
    <FoldedSettingsSection
      id="source-control-tools"
      title={title}
      summary={gt`What codeQomposer found installed on ${{ environment: environmentLabel }}.`}
    >
      <dl className="mh-set-facts">
        {result.versionControlSystems.map((item) => (
          <MachineTool key={item.kind} item={item}>
            {item.implemented ? null : <T>Support is coming soon.</T>}
          </MachineTool>
        ))}
        {tools.map((item) => (
          <MachineTool key={item.kind} item={item} />
        ))}
      </dl>
    </FoldedSettingsSection>
  );
}

function MachineTool({
  item,
  children,
}: {
  readonly item: VcsDiscoveryItem | SourceControlProviderDiscoveryItem;
  readonly children?: ReactNode;
}) {
  const messages = useMessages();
  const version = Option.getOrNull(item.version);
  const found = item.status === "available";
  return (
    <>
      <dt>{item.label}</dt>
      <dd>
        {found ? (
          <>
            {item.executable ? <code className="mh-set-source-code">{item.executable}</code> : null}{" "}
            {version === null ? <T>Installed</T> : toolVersion(version)}{" "}
          </>
        ) : children ? null : (
          <HintText>{sourceControlInstallHintText(item.installHint, messages)}</HintText>
        )}
        {children ? <span className="mh-set-quiet">{children}</span> : null}
      </dd>
    </>
  );
}

function RescanButton({
  pending,
  onScan,
}: {
  readonly pending: boolean;
  readonly onScan: () => void;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="xs"
          variant="ghost-muted"
          className="-me-2"
          onClick={onScan}
          disabled={pending}
          aria-busy={pending}
        />
      }
      label={<T>Look again for Git, each host's command-line tool and who is signed in</T>}
    >
      <RefreshIcon refreshing={pending} />
      <T>Rescan</T>
    </SharedTooltipTrigger>
  );
}

export function SourceControlSettingsPanel() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const messages = useMessages();
  const { scope, environment, environments, connectedEnvironments, configPending } =
    useSettingsScope();
  const inProject = scope.kind === "project" || scope.kind === "checkout";
  const hash = useLocation({ select: (location) => location.hash });
  const environmentId = environment?.environmentId ?? null;
  // The rows below cover every chosen environment; hosts and trackers show one at a time.
  const aggregate = scope.environmentIds.length !== 1 && connectedEnvironments.length > 1;
  const label = environment?.label ?? "";
  const discovery = useEnvironmentQuery(
    environmentId === null
      ? null
      : sourceControlEnvironment.discovery({
          environmentId,
          input: {},
        }),
    messages,
  );
  const result = discovery.data ?? EMPTY_DISCOVERY_RESULT;
  const handleScan = () => {
    discovery.refresh();
  };
  // A CLI login on the server host changes nothing the client reads, so returning to the window
  // asks again. Discovery runs every hosting CLI, too costly for a timer nobody asked for.
  useLiveRefresh(
    () => {
      if (!discovery.isPending) discovery.refresh();
    },
    {
      enabled: environmentId !== null,
      key: `source-control-discovery:${environmentId}`,
      intervalMs: null,
    },
  );
  const gitMissing = result.versionControlSystems.find(
    (item) => item.kind === "git" && item.status !== "available",
  );

  return (
    <SettingsPageContainer
      title={gt`Source Control`}
      description={gt`Connect Git accounts and set defaults for repositories, reviews and issues.`}
    >
      {environment === null && configPending ? (
        <SettingsSection id={searchableSetting("source-control").id} title={gt`Accounts`}>
          <SettingsLoadingNotice />
        </SettingsSection>
      ) : environment === null ? (
        <SettingsSection
          id={searchableSetting("source-control").id}
          title={gt`Accounts`}
          variant="plain"
        >
          <div className="mh-set-empty">
            <h3>
              <T>Not connected</T>
            </h3>
            <p>
              {environments.length === 1 && environments[0]
                ? gt`Reconnect ${{ environment: environments[0].label }} to see its Git hosts, issue trackers and installed tools.`
                : gt`Connect an environment to see its Git hosts, issue trackers and installed tools.`}
            </p>
            <Button size="sm" variant="outline" render={<Link to="/settings/connections" />}>
              <T>Open Connections</T>
            </Button>
          </div>
        </SettingsSection>
      ) : (
        <SettingsSection
          id={searchableSetting("source-control").id}
          title={gt`Accounts on ${{ environment: label }}`}
          description={gt`Each switch controls whether a Git host is offered when you add or publish a project.`}
          headerAction={<RescanButton pending={discovery.isPending} onScan={handleScan} />}
        >
          {discovery.data === null && discovery.isPending ? <HostsLoading label={label} /> : null}
          {discovery.error !== null ? (
            discovery.data === null ? (
              <div role="alert" className="mh-set-empty">
                <h3>
                  <T>Could not check for Git and its hosts</T>
                </h3>
                <p>{discovery.error}</p>
                <p>
                  <T>Check the connection, then choose Rescan.</T>
                </p>
              </div>
            ) : (
              <p role="alert" className="mh-set-hint" data-tone="bad">
                {gt`The last check failed, so this may be out of date. ${{ reason: discovery.error }}`}
              </p>
            )
          ) : null}
          {gitMissing ? (
            <div className="mh-set-notice">
              <p>
                <T>
                  Git is not ready on <Var>{label}</Var>.{" "}
                  <Var>
                    <HintText>
                      {sourceControlInstallHintText(gitMissing.installHint, messages)}
                    </HintText>
                  </Var>
                </T>
              </p>
            </div>
          ) : null}
          {result.sourceControlProviders.length > 0 ? (
            <GitHosts
              key={environment.environmentId}
              environment={environment}
              items={result.sourceControlProviders}
              onChanged={handleScan}
            />
          ) : discovery.data !== null ? (
            <div className="mh-set-empty">
              <h3>
                <T>No Git hosts found</T>
              </h3>
              <p>
                {gt`Install Git on ${{ environment: label }}, sign in to the hosts you use there, then choose Rescan.`}
              </p>
            </div>
          ) : null}
        </SettingsSection>
      )}

      <div className="divide-y divide-border rounded-xl border border-border bg-card px-4 [&_.mh-set-fold]:min-h-12 [&_.mh-set-fold-words]:gap-x-3 [&_.mh-set-fold-words]:text-sm">
        {inProject ? (
          <SettingsScopeNotice inline target="environment" targetId={hash}>
            {gt`Choose a machine to edit its Source Control defaults.`}
          </SettingsScopeNotice>
        ) : (
          <>
            <FoldedSettingsSection
              id="repository-preferences"
              title={gt`Repositories`}
              summary={gt`Automatic pulls, merge credits and merge method`}
              targetIds={[
                "source-control-defaults",
                "automatic-pull",
                "remove-agent-credits-on-merge",
                "pull-request-merge-method",
              ]}
            >
              <ProjectDefaultsSettings category="source-control" />
            </FoldedSettingsSection>
            <SourceControlWritingSettingsSection />
          </>
        )}
        <FoldedSettingsSection
          id="diff-preferences"
          title={gt`Diffs`}
          summary={gt`This device · Layout, colors and opening changes or pull requests`}
          targetIds={[
            "diffs",
            "diff-layout",
            "default-diff-file-state",
            "hide-whitespace-changes",
            "diff-color-scheme",
            "pull-requests",
            "proactive-panels",
            "pull-request-links-open-in-app",
          ]}
        >
          <DiffsSettingsSections />
        </FoldedSettingsSection>
        {environment !== null && (
          <>
            {environment.serverConfig?.environment.capabilities.issues === true ? (
              <IssueTrackerSettings
                key={environment.environmentId}
                environmentId={environment.environmentId}
                environmentLabel={label}
                named={aggregate}
              />
            ) : (
              <SettingsSearchTarget id="issue-trackers" className="mh-set-hint">
                {gt`Issue trackers are unavailable on ${{ environment: label }}.`}
              </SettingsSearchTarget>
            )}
            <MachineTools
              title={aggregate ? gt`Tools on ${{ environment: label }}` : gt`Tools on this machine`}
              environmentLabel={label}
              result={result}
            />
          </>
        )}
      </div>
    </SettingsPageContainer>
  );
}

function HostsLoading({ label }: { readonly label: string }) {
  const gt = useGT();
  return (
    <>
      <p role="status" className="mh-set-hint">
        {gt`Looking for Git, each host's command-line tool and who is signed in on ${{ environment: label }}`}
      </p>
      {["first", "second"].map((row) => (
        <div key={row} aria-hidden className="mh-set-item">
          <Skeleton className="size-4.5" />
          <span className="mh-set-item-body gap-1.5">
            <Skeleton className="h-3.5 w-24" />
            <Skeleton className="h-3 w-56 max-w-full" />
          </span>
        </div>
      ))}
    </>
  );
}
