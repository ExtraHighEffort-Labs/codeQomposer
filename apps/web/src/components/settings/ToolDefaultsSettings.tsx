import {
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  mcpServerTransportSummary,
  requiredScopesForServerSettingsPatch,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { T, useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Switch } from "../ui/switch";
import type { ScopedSettingsTarget } from "./scopedSettings";
import { SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { mcpServerSwitchPatch, skillRows, skillSwitchPatch } from "./toolDefaults.logic";

/** The MCP servers added to new sessions and the skills hidden from them, per selected machine. */
export function ToolDefaultsSettings() {
  const { targets } = useSettingsScope();
  return targets.map((target, index) => (
    <ToolDefaults
      key={`${target.environmentId}:${target.projectId ?? ""}`}
      target={target}
      anchor={index === 0}
      named={targets.length > 1}
    />
  ));
}

function ToolDefaults({
  target: { environmentId, label, projectId },
  anchor,
  named,
}: {
  readonly target: ScopedSettingsTarget;
  /** The one section that a search result scrolls to. */
  readonly anchor: boolean;
  readonly named: boolean;
}) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const effective = resolveProjectSettings(settings, projectId).settings;
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, "tool defaults update");
  const [saving, setSaving] = useState(false);
  const tools = useEnvironmentQuery(
    serverEnvironment.toolsList({
      environmentId,
      input: projectId === null ? {} : { projectId },
    }),
    useMessages(),
  );
  const servers = Object.entries(effective.mcpServers).toSorted(([left], [right]) =>
    left.localeCompare(right),
  );
  const skills = skillRows(tools.data?.skills ?? [], effective.disabledSkills);
  const hiddenCount = skills.filter((skill) => !skill.enabled).length;
  const ownServers =
    projectId === null ? undefined : settings.projectSettingsOverrides[projectId]?.mcpServers;

  const toggle = (name: string, enabled: boolean, patch: ServerSettingsPatch) => (
    <Switch
      checked={enabled}
      disabled={
        saving ||
        !requiredScopesForServerSettingsPatch(patch).every((scope) =>
          scope === AuthProvidersManageScope ? canManageProviders : canWriteSettings,
        )
      }
      aria-label={gt`Use ${{ name }} in new sessions`}
      onCheckedChange={() => {
        setSaving(true);
        void updateSettings({ environmentId, input: { patch } }).finally(() => setSaving(false));
      }}
    />
  );

  return (
    <SettingsSection
      {...(anchor ? { id: "tools-defaults" } : {})}
      title={named ? gt`Tool defaults on ${{ environment: label }}` : gt`Tool defaults`}
      description={gt`MCP servers codeQomposer adds to agent sessions, and skills it hides from them. A change applies when a session next starts.`}
    >
      {servers.length === 0 ? (
        <div className="mh-set-empty">
          <b>
            <T>No MCP servers added yet</T>
          </b>
          <p>
            <T>
              Add one under MCP servers, or ask an agent to. It asks you for any key in a private
              card.
            </T>
          </p>
        </div>
      ) : (
        servers.map(([name, server]) => (
          <div key={name} className="mh-set-item">
            <div className="mh-set-item-body">
              <h3 className="mh-set-item-title">{name}</h3>
              <span className="mh-set-item-note wrap-anywhere">
                {[
                  ownServers?.[name]?.transport ? gt`This project only` : null,
                  mcpServerTransportSummary(server.transport),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </div>
            <div className="mh-set-item-end">
              {toggle(
                name,
                server.enabled,
                mcpServerSwitchPatch(settings, projectId, name, !server.enabled),
              )}
            </div>
          </div>
        ))
      )}
      <Collapsible>
        <CollapsibleTrigger render={<button type="button" className="mh-set-fold" />}>
          <ChevronRightIcon aria-hidden />
          <span className="shrink-0">
            <T>Skills</T>
          </span>
          <span className="mh-set-fold-summary">
            {tools.error
              ? gt`Could not list the skills on ${{ environment: label }}`
              : tools.data === null
                ? gt`Loading skills…`
                : gt`${{ total: skills.length }} found, ${{ hidden: hiddenCount }} hidden`}
          </span>
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <p className="mh-set-section-note px-4 pb-2">
            {tools.error ?? (
              <T>Only Claude, Codex and OpenCode can hide a skill. Other agents still see it.</T>
            )}
          </p>
          {skills.map((skill) => (
            <div key={skill.name} className="mh-set-item">
              <div className="mh-set-item-body">
                <h3 className="mh-set-item-title">{skill.name}</h3>
                {skill.description ? (
                  <span className="mh-set-item-note line-clamp-2">{skill.description}</span>
                ) : null}
              </div>
              <div className="mh-set-item-end">
                {toggle(
                  skill.name,
                  skill.enabled,
                  skillSwitchPatch(settings, projectId, skill.name, !skill.enabled),
                )}
              </div>
            </div>
          ))}
        </CollapsiblePanel>
      </Collapsible>
    </SettingsSection>
  );
}
