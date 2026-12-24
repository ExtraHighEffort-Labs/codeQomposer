import { createFileRoute, Link, useLocation } from "@tanstack/react-router";
import { providerViewSearch, validateProviderSearch } from "../components/settings/UsageNavigation";
import { T, useGT } from "gt-react";

import { Button } from "../components/ui/button";
import { ProviderSettingsPanel } from "../components/settings/ProviderSettingsPanel";
import {
  SettingsLoadingNotice,
  SettingsPageContainer,
} from "../components/settings/settingsLayout";
import { useSettingsScope } from "../components/settings/SettingsScopeContext";
import { UsageLimitsSettingsPanel } from "../components/settings/UsageLimitsSettings";
import { UsageConsole } from "../components/usage/UsageConsole";

function SettingsProvidersRoute() {
  const target = Route.useSearch();
  const { environment, scope, search, configPending } = useSettingsScope();
  const gt = useGT();
  const hash = useLocation({ select: (location) => location.hash });
  const views = [
    [undefined, gt`Accounts`],
    ["usage", gt`Usage`],
    ["limits", gt`Usage limits`],
  ] as const;
  const navigation = (
    <nav data-cq-provider-views="" aria-label={gt`Providers & models`}>
      {views.map(([view, label]) => (
        <Link
          key={view ?? "accounts"}
          to="/settings/providers"
          search={providerViewSearch(search, view)}
          data-selected={target.view === view ? "" : undefined}
          activeOptions={{ exact: true, includeSearch: true }}
          aria-current={target.view === view ? "page" : undefined}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
  if (scope.kind === "unavailable") {
    return (
      <SettingsPageContainer actions={navigation}>
        <p className="mh-set-empty">{scope.message}</p>
      </SettingsPageContainer>
    );
  }
  if (target.view === "usage") {
    return (
      <SettingsPageContainer width="full" actions={navigation}>
        <UsageConsole
          key={JSON.stringify([hash, target.machine, target.instanceId])}
          instanceId={target.instanceId}
        />
      </SettingsPageContainer>
    );
  }
  if (!environment && configPending) {
    return (
      <SettingsPageContainer actions={navigation}>
        <SettingsLoadingNotice />
      </SettingsPageContainer>
    );
  }
  if (target.view === "limits") {
    if (scope.kind === "environment" && !environment) {
      return (
        <SettingsPageContainer actions={navigation}>
          <p className="mh-set-empty">
            {gt`Reconnect ${{ label: scope.label }} to change its settings.`}
          </p>
        </SettingsPageContainer>
      );
    }
    return <UsageLimitsSettingsPanel actions={navigation} />;
  }
  if (!environment) {
    return (
      <SettingsPageContainer width="wide" actions={navigation}>
        <div className="mh-set-empty">
          <b>
            {scope.kind === "environment"
              ? gt`Reconnect ${{ label: scope.label }} to set up its providers`
              : gt`Connect an environment to set up its providers`}
          </b>
          <p>
            <T>
              Providers belong to the machine they run on. Choose another environment above, or
              connect one first.
            </T>
          </p>
          <Button size="sm" variant="outline" render={<Link to="/settings/connections" />}>
            <T>Open Connections</T>
          </Button>
        </div>
      </SettingsPageContainer>
    );
  }
  return (
    <ProviderSettingsPanel
      actions={navigation}
      environmentId={environment.environmentId}
      {...(target.instanceId ? { instanceId: target.instanceId } : {})}
      projectIds={
        scope.kind === "project" || scope.kind === "checkout"
          ? scope.members
              .filter((member) => member.environmentId === environment.environmentId)
              .map((member) => member.id)
          : []
      }
      scoped
    />
  );
}

export const Route = createFileRoute("/_chat/settings/providers")({
  validateSearch: validateProviderSearch,
  component: SettingsProvidersRoute,
});
