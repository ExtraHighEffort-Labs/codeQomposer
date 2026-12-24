import { parseScopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  AuthSettingsWriteScope,
  EnvironmentAuthorizationError,
  isStaticKeybindingCommand,
  type KeybindingCommand,
  type KeybindingRule,
  requiredScopesForServerSettingsPatch,
  type ScopedProjectRef,
} from "@t3tools/contracts";
import {
  applyProjectShortcuts,
  compileResolvedKeybindingRule,
  mergeWithDefaultKeybindings,
} from "@t3tools/shared/keybindings";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { type M, msg, useMessages } from "gt-react";
import { useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { readLastUsedProjectKey } from "../../hooks/useHandleNewThread";
import { useShownThreadRouteTarget } from "../../hooks/useShownThreadRouteTarget";
import { readProject, useQuietThreadShell } from "../../state/entities";
import { readEnvironment } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { toastManager } from "../ui/toast";
import { beginScopedSettingsSave, createPendingSettingsWriter } from "./pendingScopedWrites";
import { isConnectedWithConfig } from "./scopedSettings";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  planProjectShortcutSave,
  projectShortcutRules,
  resolveShortcutProject,
  type ShortcutProject,
  supportsProjectShortcuts,
} from "./useShortcutScope.logic";

const writeProjectShortcuts = createPendingSettingsWriter();

type PersistServer = Parameters<typeof writeProjectShortcuts>[2];

function notSaved(m: M, description?: string): false {
  toastManager.add({
    type: "error",
    title: m(msg("The shortcut was not saved")),
    ...(description === undefined ? {} : { description }),
  });
  return false;
}

async function saveProjectShortcut(
  project: ShortcutProject | null,
  command: KeybindingCommand,
  rule: KeybindingRule | null,
  persistServer: PersistServer,
  m: M,
  restoreFrom?: ReturnType<typeof useSettingsScope>["targets"],
): Promise<boolean> {
  if (
    !isStaticKeybindingCommand(command) ||
    (rule !== null && (rule.command !== command || compileResolvedKeybindingRule(rule) === null))
  ) {
    return notSaved(m);
  }
  // Read now: a save kept for Undo can outlive the project it was made for.
  const members = (project?.members ?? []).flatMap((member) => {
    const ref = scopeProjectRef(member.environmentId, member.id);
    return readProject(ref) === null ? [] : [ref];
  });
  if (members.length === 0) return notSaved(m, m(msg("This project is no longer available.")));
  const environments = [...new Set(members.map((ref) => ref.environmentId))].flatMap(
    (environmentId) => readEnvironment(environmentId) ?? [],
  );
  // An outdated checkout has no rule to clear, but taking a new one there would lose it.
  const outdated =
    rule === null
      ? undefined
      : environments.find(
          (environment) =>
            isConnectedWithConfig(environment) && !supportsProjectShortcuts(environment),
        );
  if (outdated !== undefined) {
    return notSaved(
      m,
      m(
        msg`Could not save on ${{ label: outdated.label }}: ${{
          message: m(
            msg("This environment does not support this setting. Update codeQomposer on it."),
          ),
        }}`,
      ),
    );
  }
  const planner = (current: Parameters<typeof planProjectShortcutSave>[1]) =>
    planProjectShortcutSave(members, current, command, rule, restoreFrom, m);
  const plan = planner(environments);
  if (plan.unavailableReason !== null) return notSaved(m, plan.unavailableReason);

  const { markSent, settle } = beginScopedSettingsSave(plan.serverWrites, planner);
  const { failedEnvironments, savedEnvironments } = await writeProjectShortcuts(
    environments,
    planner,
    async (request) => {
      markSent(request.environmentId, request.input.patch);
      const missing = requiredScopesForServerSettingsPatch(request.input.patch).find(
        (scope) => !readEnvironmentScope(request.environmentId, scope),
      );
      const result = missing
        ? AsyncResult.failure(
            Cause.fail(
              new EnvironmentAuthorizationError({
                requiredScope: missing,
                message: m(msg("This connection lacks permission to change these settings.")),
              }),
            ),
          )
        : await persistServer(request).catch((error: unknown) => {
            settle(request.environmentId);
            throw error;
          });
      settle(request.environmentId, result._tag === "Success" ? result.value : undefined);
      return result;
    },
    () => undefined,
  );
  if (failedEnvironments.length === 0) return true;
  toastManager.add({
    type: "error",
    title:
      savedEnvironments.length > 0
        ? m(msg("Setting saved on some environments"))
        : m(msg("The shortcut was not saved")),
    description: [
      ...failedEnvironments.map(({ label, message }) =>
        m(msg`Could not save on ${{ label }}: ${{ message }}`),
      ),
      ...(savedEnvironments.length > 0
        ? [
            m(
              msg`Saved on ${{ environments: savedEnvironments.map(({ label }) => label).join(", ") }}.`,
            ),
          ]
        : []),
    ].join("\n"),
  });
  return false;
}

/** The chat on screen, or behind Settings; with none, the project of the last chat. */
function useChatProject(): ScopedProjectRef | null {
  const { shownTarget } = useShownThreadRouteTarget();
  const thread = useQuietThreadShell(shownTarget?.kind === "server" ? shownTarget.threadRef : null);
  // Runs on every composer keystroke; a conversation whose shell is here needs no draft.
  const draft = useComposerDraftStore((store) =>
    shownTarget === null || thread !== null
      ? null
      : store.getDraftThread(
          shownTarget.kind === "server" ? shownTarget.threadRef : shownTarget.draftId,
        ),
  );
  // Read once: another window's chat would otherwise move the target while this one edits.
  const [lastUsedProjectKey] = useState(readLastUsedProjectKey);
  if (shownTarget === null) {
    return lastUsedProjectKey === null ? null : parseScopedProjectKey(lastUsedProjectKey);
  }
  const chat = thread ?? draft;
  return chat ? scopeProjectRef(chat.environmentId, chat.projectId) : null;
}

/**
 * Shortcuts for the project the settings scope picks, else for the chat's project. `saveProject`
 * writes to the project of the render it came from, so keep that one for Undo. A rule replaces
 * every rule the project had for its command; null leaves the command to the global shortcuts.
 */
export function useShortcutScope() {
  const m = useMessages();
  const { scope, groups, target, targets, environment, environments, connectedEnvironments } =
    useSettingsScope();
  const project = resolveShortcutProject(scope, groups, useChatProject(), { target, targets });
  const globalBindings = mergeWithDefaultKeybindings(environment?.serverConfig?.keybindings ?? []);
  const shownEnvironmentId = project?.shown.environmentId;
  const projectRules = projectShortcutRules(
    targets.find((candidate) => candidate.environmentId === shownEnvironmentId)?.settings ??
      environments.find((candidate) => candidate.environmentId === shownEnvironmentId)?.serverConfig
        ?.settings,
    project?.shown.id,
  );
  const projectEnvironments = connectedEnvironments.filter(
    (candidate) =>
      project?.members.some((member) => member.environmentId === candidate.environmentId) === true,
  );
  const writable = useEnvironmentsWithScope(projectEnvironments, AuthSettingsWriteScope);
  const persistServer = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  return {
    projectKey: project?.projectKey ?? null,
    projectLabel: project?.label ?? null,
    projectSelected: scope.kind === "project" || scope.kind === "checkout",
    projectRules,
    globalBindings,
    projectBindings: applyProjectShortcuts(globalBindings, projectRules),
    canWriteProject:
      projectEnvironments.length > 0 &&
      projectEnvironments.every(
        (candidate) => writable.has(candidate.environmentId) && supportsProjectShortcuts(candidate),
      ),
    saveProject: (command: KeybindingCommand, rule: KeybindingRule | null, undo = false) =>
      saveProjectShortcut(project, command, rule, persistServer, m, undo ? targets : undefined),
  };
}
