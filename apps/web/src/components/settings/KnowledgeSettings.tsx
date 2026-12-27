import { useAtomValue } from "@effect/atom-react";
import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type KnowledgeProject,
  type ProjectId,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import * as Equal from "effect/Equal";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { KnowledgePicker } from "./KnowledgePicker";
import { KnowledgeProjectForm } from "./KnowledgeProjectForm";
import { KnowledgeVaultRoots } from "./KnowledgeVaultRoots";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";

interface SettingsTarget {
  environmentId: EnvironmentId;
  projectId: ProjectId | null;
  compact?: boolean;
}

export function KnowledgeSettingsPanel() {
  const gt = useGT();
  const { target, scope, groups } = useSettingsScope();
  const scoped = scope.kind === "project" || scope.kind === "checkout";
  const [chosen, setChosen] = useState<ProjectId | null>(null);
  const members = scoped ? scope.members : groups.flatMap((group) => group.memberProjects);
  const projects = members
    .filter((member) => member.environmentId === target?.environmentId && !member.isScratch)
    .map((member) => ({
      value: member.id,
      label: member.title,
      detail: member.workspaceRoot,
    }));
  const selected =
    projects.find((item) => item.value === chosen) ??
    (projects.length === 1 && chosen === null ? projects[0] : undefined);
  return (
    <SettingsPageContainer
      title={gt`Knowledge`}
      description={gt`Each project starts with its own built-in Markdown vault. Agents can use it immediately, without linking a folder.`}
    >
      {!target || scope.kind === "unavailable" || (scoped && projects.length === 0) ? (
        <p className="mh-set-hint">
          <T>Connect to this machine to manage Knowledge.</T>
        </p>
      ) : (
        <>
          <SettingsSection id="knowledge-vaults" variant="plain" title={gt`Project vault`}>
            <div className="grid min-w-0 gap-4 pt-4 text-xs">
              {projects.length > 0 ? (
                <div className="grid min-w-0 gap-1.5">
                  <span className="font-medium">
                    <T>Project</T>
                  </span>
                  <KnowledgePicker<ProjectId>
                    items={projects}
                    value={selected?.value ?? null}
                    label={gt`Knowledge project`}
                    placeholder={gt`Choose a project`}
                    search={gt`Search projects and checkouts`}
                    empty={gt`No matching projects.`}
                    onSelect={setChosen}
                  />
                  {selected && (
                    <span dir="ltr" className="truncate text-muted-foreground">
                      {selected.detail}
                    </span>
                  )}
                </div>
              ) : null}
              {selected ? (
                <KnowledgeProjectSettings
                  key={JSON.stringify([target.environmentId, selected.value])}
                  environmentId={target.environmentId}
                  projectId={selected.value}
                />
              ) : (
                <p className="text-muted-foreground">
                  {projects.length
                    ? gt`Choose a project to import notes, allow external folders or change what agents read and write.`
                    : gt`Add a project to start using its built-in vault.`}
                </p>
              )}
            </div>
          </SettingsSection>
          <SettingsSection
            variant="plain"
            title={gt`Linked vaults`}
            description={gt`Optional. Link a Markdown or Obsidian folder to work with the original files. Give each project access under External folders above.`}
          >
            <div className="pt-4">
              <KnowledgeEditor
                key={target.environmentId}
                environmentId={target.environmentId}
                projectId={null}
              />
            </div>
          </SettingsSection>
        </>
      )}
    </SettingsPageContainer>
  );
}

export function KnowledgeProjectSettings(props: SettingsTarget & { projectId: ProjectId }) {
  return <KnowledgeEditor {...props} />;
}

function KnowledgeEditor({ environmentId, projectId, compact }: SettingsTarget) {
  const gt = useGT();
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const update = useAtomCommand(serverEnvironment.updateSettings, {
    label: "save Knowledge settings",
    reportFailure: false,
  });
  const [status, setStatus] = useState<"idle" | "saving" | "failed" | "saved">("idle");
  if (!settings || !canWrite) {
    return compact ? null : (
      <p className="mh-set-hint">
        <T>Connect with permission to change settings to manage Knowledge.</T>
      </p>
    );
  }
  const roots = settings.knowledgeRoots ?? [];
  const current = projectId ? settings.projectSettingsOverrides[projectId]?.knowledge : undefined;
  if (compact && current?.internal === false && !current.mappings.length) return null;
  const saving = status === "saving";
  const save = async (patch: ServerSettingsPatch, expected?: KnowledgeProject) => {
    if (saving) return false;
    setStatus("saving");
    const result = await update({
      environmentId,
      input: { patch: { ...patch, knowledgeRootsBase: roots } },
    });
    const accepted =
      result._tag === "Success" &&
      (projectId
        ? Equal.equals(result.value.projectSettingsOverrides[projectId]?.knowledge, expected)
        : Equal.equals(result.value.knowledgeRoots ?? [], patch.knowledgeRoots));
    setStatus(accepted ? "saved" : "failed");
    return accepted;
  };
  const key = JSON.stringify([environmentId, projectId, roots, current]);
  return (
    <fieldset
      className="min-w-0"
      disabled={saving}
      aria-busy={saving}
      onClickCapture={() => {
        if (status === "saved") setStatus("idle");
      }}
      onChange={() => {
        if (!saving) setStatus("idle");
      }}
    >
      <legend className="sr-only">{projectId ? gt`Project Knowledge` : gt`Linked vaults`}</legend>
      {projectId ? (
        <KnowledgeProjectForm
          key={key}
          environmentId={environmentId}
          projectId={projectId}
          roots={roots}
          compact={compact === true}
          current={current}
          save={(knowledge) =>
            void save(
              {
                projectSettingsBase: { [projectId]: current ? { knowledge: current } : {} },
                projectSettingsOverrides: { [projectId]: { knowledge } },
              },
              knowledge,
            )
          }
        />
      ) : (
        <KnowledgeVaultRoots
          key={key}
          environmentId={environmentId}
          roots={roots}
          save={(knowledgeRoots) => save({ knowledgeRoots })}
        />
      )}
      {status === "failed" ? (
        <p className="mt-2 text-xs text-destructive" role="alert">
          <T>Couldn’t save. Check the connection and current vault access, then try again.</T>
        </p>
      ) : status !== "idle" ? (
        <p className="mt-2 text-xs text-muted-foreground" role="status">
          {saving ? gt`Saving…` : gt`Saved`}
        </p>
      ) : null}
    </fieldset>
  );
}
