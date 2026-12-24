import { useGT } from "gt-react";
import { InfoIcon } from "lucide-react";

import { AdvancedSettings } from "./AdvancedSettings";
import { BranchNamingSettings } from "./BranchNamingSettings";
import { WorktreeSubmodulesRow } from "./ProjectDefaultsSettings";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { StartFromRemoteRow } from "./StartFromRemoteRow";
import {
  useCanSetWorktreesDirectory,
  WorktreeCleanupSection,
  WorktreesDirectoryRow,
} from "./StorageSettings";

export function WorktreesSettingsPanel() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const { scope } = useSettingsScope();
  const canSetDirectory = useCanSetWorktreesDirectory();
  const machineScope = scope.kind !== "project" && scope.kind !== "checkout";
  const showsDirectory = canSetDirectory && machineScope;

  return (
    <SettingsPageContainer>
      <SettingsSection
        id="worktree-creation"
        title={showsDirectory ? gt`Location and start point` : gt`Start point`}
      >
        {showsDirectory && <WorktreesDirectoryRow />}
        {machineScope && !canSetDirectory && (
          <p className="mh-set-hint">
            <InfoIcon aria-hidden />
            {gt`Update the selected machines to choose where their new worktrees go. Until then each keeps its own folder.`}
          </p>
        )}
        <StartFromRemoteRow />
        <AdvancedSettings targetIds={[searchableSetting("worktree-submodules").id]}>
          <WorktreeSubmodulesRow />
        </AdvancedSettings>
      </SettingsSection>
      <SettingsSection id="worktree-branches" title={gt`Branch names`}>
        <BranchNamingSettings />
      </SettingsSection>
      <WorktreeCleanupSection />
    </SettingsPageContainer>
  );
}
