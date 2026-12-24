import { useAtomValue } from "@effect/atom-react";
import { EnvironmentId, resolveEnvironmentMachineKind } from "@t3tools/contracts";
import { fileBasename } from "@t3tools/shared/path";
import { Link } from "@tanstack/react-router";
import { T, useGT, plural, part } from "gt-react";
import { ChevronRightIcon, CloudOffIcon, FolderIcon, LayersIcon, PlusIcon } from "lucide-react";

import { openAddProject } from "../AddProjectToMachineDialog";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { useEnvironments } from "../../state/environments";
import { unsettledShellEnvironmentIdsAtom } from "../../state/shell";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { textDirection } from "~/textDirection";
import { ProjectActionsSettings } from "./ProjectActionsSettings";
import { ProjectSettingsPanel } from "./ProjectSettingsPanel";
import { projectListing } from "./ProjectsSettings.logic";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { PreferenceSection } from "./AdvancedSettings";
import { WorkspacePreferences } from "./WorkspacePreferences";
import {
  ALL_ENVIRONMENTS_VALUE,
  ALL_PROJECTS_VALUE,
  projectScopeMenuGroups,
  selectCheckoutAxis,
  selectEnvironmentAxis,
  selectProjectAxis,
  settingsScopeEnvironmentLabel,
  settingsScopeProjectMachines,
} from "./settingsScopeAxis";

/** Whether the shown machines have listed their projects, from the live connections. */
function useProjectListing(machine: string | undefined) {
  const { environments } = useEnvironments();
  const unsettled = useAtomValue(unsettledShellEnvironmentIdsAtom);
  return projectListing(environments, unsettled, machine);
}

export function ProjectsSettings() {
  const { search: value, scope, selectScope } = useSettingsScope();
  const listing = useProjectListing(value.machine);
  // A selection that is gone stays explicit: nothing else is chosen in its place.
  const unavailable =
    scope.kind === "unavailable" ? (
      <SettingsPageContainer>
        {listing.loading && scope.reason !== "project-required" ? (
          <p className="mh-set-empty" role="status">
            <T>Loading projects</T>
          </p>
        ) : (
          <div className="mh-set-empty">
            <b role="status">{scope.message}</b>
            <p>
              {listing.offline.length > 0 ? (
                <T>Reconnect the environment to see its projects.</T>
              ) : (
                <T>Choose another project or environment above to see its settings.</T>
              )}
            </p>
            <div className="s2-c07-actions">
              {scope.reason === "checkout-missing" && value.checkout ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => selectScope(selectCheckoutAxis(value, null))}
                >
                  <FolderIcon />
                  <T>Show all checkouts</T>
                </Button>
              ) : null}
              {value.machine || value.checkout ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => selectScope(selectEnvironmentAxis(value, ALL_ENVIRONMENTS_VALUE))}
                >
                  <LayersIcon />
                  <T>Show all environments</T>
                </Button>
              ) : null}
              {scope.reason === "project-missing" ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => selectScope(selectProjectAxis(value, ALL_PROJECTS_VALUE))}
                >
                  <T>Show all projects</T>
                </Button>
              ) : null}
              {listing.offline.length > 0 ? (
                <Button size="sm" variant="outline" render={<Link to="/settings/connections" />}>
                  <T>Open Connections</T>
                </Button>
              ) : null}
            </div>
          </div>
        )}
      </SettingsPageContainer>
    ) : null;
  // Keep the panel mounted so it can follow members when regrouping changes the project key.
  const projectScope =
    scope.kind === "project" ||
    scope.kind === "checkout" ||
    (scope.kind === "unavailable" &&
      (scope.reason === "project-missing" || scope.reason === "checkout-missing"));
  if (value.project && projectScope) {
    return (
      <ProjectSettingsPanel
        projectKey={value.project}
        environmentId={value.machine ? EnvironmentId.make(value.machine) : null}
        checkoutKey={value.checkout ?? null}
        unavailable={unavailable}
        scope={
          <>
            <ProjectScopeSummary />
            <WorkspacePreferences />
          </>
        }
      />
    );
  }
  return unavailable ?? <ProjectList />;
}

/**
 * The environment, project and checkout the settings below apply to, with each environment's
 * connection, so a value read from an offline machine is never taken for a current one.
 */
function ProjectScopeSummary() {
  const gt = useGT();
  const { scope } = useSettingsScope();
  const { environments } = useEnvironments();
  if (scope.kind !== "project" && scope.kind !== "checkout") return null;
  const places = [...new Set(scope.members.map((member) => member.environmentId))].map((id) => {
    const environment = environments.find((entry) => entry.environmentId === id) ?? null;
    const member = scope.members.find((entry) => entry.environmentId === id)!;
    return {
      id,
      environment,
      label: environment
        ? settingsScopeEnvironmentLabel(environment, environments)
        : (member.environmentLabel ?? id),
      phase: environment?.connection.phase ?? "disconnected",
    };
  });
  const offline = places.filter(
    (place) =>
      place.phase !== "connected" && place.phase !== "connecting" && place.phase !== "reconnecting",
  );
  const lone = scope.kind === "project" && scope.members.length === 1 ? scope.members[0] : null;
  return (
    <section className="s2-c07" aria-label={gt`Applies to`}>
      <dl className="s2-c07-scope">
        <div>
          <dt>{gt`Environment`}</dt>
          <dd>
            {places.map((place) => (
              <span key={place.id} className="s2-c07-name">
                <EnvironmentMachineIcon
                  aria-hidden
                  kind={resolveEnvironmentMachineKind(place.environment?.serverConfig ?? null)}
                  className="size-4 shrink-0"
                />
                <span dir={textDirection(place.label)}>{place.label}</span>
                <span
                  className="s2-c07-chip"
                  data-tone={
                    place.phase === "connected"
                      ? "ok"
                      : offline.includes(place)
                        ? "wait"
                        : undefined
                  }
                >
                  {place.phase === "connected" ? (
                    gt`Connected`
                  ) : offline.includes(place) ? (
                    <T>Offline</T>
                  ) : (
                    gt`Connecting`
                  )}
                </span>
              </span>
            ))}
          </dd>
        </div>
        <div>
          <dt>{gt`Project`}</dt>
          <dd>
            <span className="s2-c07-name">
              <b dir={textDirection(scope.group.displayName)}>{scope.group.displayName}</b>
              {lone ? <code>{lone.workspaceRoot}</code> : null}
            </span>
          </dd>
        </div>
        <div>
          <dt>{gt`Checkout`}</dt>
          <dd>
            {scope.kind === "checkout" ? (
              <span className="s2-c07-name">
                <FolderIcon aria-hidden className="size-4 shrink-0" />
                <b>{fileBasename(scope.checkout.workspaceRoot)}</b>
                <code>{scope.checkout.workspaceRoot}</code>
              </span>
            ) : (
              <span className="s2-c07-name">
                <b>{gt`All checkouts`}</b>
                <span className="s2-c07-muted">
                  {gt`${plural(
                    { count: scope.members.length },
                    {
                      one: part`${{ count: scope.members.length }} checkout`,
                      other: part`${{ count: scope.members.length }} checkouts`,
                    },
                  )}`}
                </span>
              </span>
            )}
          </dd>
        </div>
      </dl>
      {offline.length > 0 ? (
        <p className="s2-c07-banner" data-tone="wait">
          <CloudOffIcon aria-hidden />
          <span>
            {gt`${{ environment: offline.map((place) => place.label).join(", ") }} is offline. These are the settings it last reported; reconnect it to change them.`}
          </span>
          <Link to="/settings/connections" className="s2-c07-link">
            <T>Open Connections</T>
          </Link>
        </p>
      ) : null}
      <p className="s2-c07-note">
        <T>
          New conversations here start with this project's defaults. Existing conversations keep
          their own choices.
        </T>
      </p>
    </section>
  );
}

/** Every project of the chosen environments. Opening one narrows Settings to it. */
function ProjectList() {
  const gt = useGT();
  const { groups, search } = useSettingsScope();
  const projects = projectScopeMenuGroups(groups, search);
  const current = projects.filter((group) => !group.archived);
  const archived = projects.filter((group) => group.archived);
  return (
    <SettingsPageContainer
      actions={
        <Button size="sm" variant="outline" onClick={() => openAddProject()}>
          <PlusIcon />
          <T>Add project</T>
        </Button>
      }
    >
      <WorkspacePreferences />
      <PreferenceSection
        id="workspace-projects"
        icon={FolderIcon}
        title={gt`Projects`}
        summary={gt`${plural(
          { count: projects.length },
          {
            one: part`${{ count: projects.length }} project`,
            other: part`${{ count: projects.length }} projects`,
          },
        )} · Names, icons, checkouts and actions`}
        targetIds={["project-import"]}
        defaultOpen
      >
        <div data-cq-workspace-links="">
          <Link to="/settings/general" hash="project-grouping">
            <T>Combine matching projects</T>
          </Link>
          <Link to="/settings/general" hash="project-order">
            <T>Project order</T>
          </Link>
          <Link to="/settings/threads" hash="project-defaults">
            <T>Conversations</T>
          </Link>
        </div>
        {projects.length === 0 ? <NoProjects /> : null}
        {[...current]
          .sort((a, b) => Number(b.pinned) - Number(a.pinned))
          .map((group) => (
            <ProjectItem key={group.projectKey} group={group} />
          ))}
        <ProjectImports />
        {archived.length > 0 ? (
          <SettingsSection
            title={gt`Archived projects`}
            description={gt`Hidden from project pickers. Their conversations and files are kept.`}
          >
            {archived.map((group) => (
              <ProjectItem key={group.projectKey} group={group} />
            ))}
          </SettingsSection>
        ) : null}
      </PreferenceSection>
      <ProjectActionsSettings />
    </SettingsPageContainer>
  );
}

/** Opens Welcome's import step for each connected machine, to bring in projects agents worked on. */
function ProjectImports() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const { connectedEnvironments } = useSettingsScope();
  const { environments } = useEnvironments();
  const setting = searchableSetting("project-import");
  return connectedEnvironments.map((environment, index) => (
    <SettingsRow
      key={environment.environmentId}
      title={setting.title}
      {...(index === 0 ? { id: setting.id } : {})}
      description={
        environments.length > 1
          ? gt`From the folders and past conversations of the agents on ${{ environment: settingsScopeEnvironmentLabel(environment, environments) }}.`
          : gt`From the folders and past conversations of your installed agents.`
      }
      control={
        <Button
          size="sm"
          variant="outline"
          render={<Link to="/welcome" hash={`projects:${environment.environmentId}`} />}
        >
          <T context="verb, opens a page">Open</T>
        </Button>
      }
    />
  ));
}

function ProjectItem({ group }: { group: SidebarProjectSnapshot }) {
  const gt = useGT();
  const { search, selectScope } = useSettingsScope();
  const { environments } = useEnvironments();
  const members = group.memberProjects.filter(
    (member) => search.machine === undefined || member.environmentId === search.machine,
  );
  const places = [
    ...(group.pinned ? [gt({ context: "project state" })`Pinned`] : []),
    ...(environments.length > 1 ? settingsScopeProjectMachines(group, environments) : []),
  ].join(", ");
  return (
    <button
      type="button"
      className="mh-set-item"
      onClick={() => selectScope(selectProjectAxis(search, group.projectKey))}
    >
      <ProjectFavicon project={group} className="size-5 shrink-0" />
      <span className="mh-set-item-body">
        <span className="mh-set-item-title">
          <span className="truncate" dir={textDirection(group.displayName)}>
            {group.displayName}
          </span>
          {places ? <span className="mh-set-quiet truncate">{places}</span> : null}
        </span>
        <span className="mh-set-item-note">
          {members.length > 1
            ? gt`${plural(
                { count: members.length },
                {
                  one: part`${{ count: members.length }} checkout`,
                  other: part`${{ count: members.length }} checkouts`,
                },
              )}`
            : (members[0] ?? group).workspaceRoot}
        </span>
      </span>
      <span className="mh-set-item-end">
        <ChevronRightIcon aria-hidden />
      </span>
    </button>
  );
}

function NoProjects() {
  const { search } = useSettingsScope();
  const listing = useProjectListing(search.machine);
  if (listing.loading) {
    return (
      <p className="mh-set-empty" role="status">
        <T>Loading projects</T>
      </p>
    );
  }
  if (listing.offline.length > 0 && !listing.connected) {
    return (
      <div className="mh-set-empty">
        <b>
          <T>Not connected</T>
        </b>
        <p>
          <T>Reconnect the environment to see its projects.</T>
        </p>
        <Button size="sm" variant="outline" render={<Link to="/settings/connections" />}>
          <T>Open Connections</T>
        </Button>
      </div>
    );
  }
  return (
    <div className="mh-set-empty">
      <b>
        <T>No projects yet</T>
      </b>
      <p>
        <T>Add a folder or clone a repository, and its settings appear here.</T>
      </p>
    </div>
  );
}
