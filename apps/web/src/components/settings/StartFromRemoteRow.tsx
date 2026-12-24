import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { msg, T, useGT, useMessages } from "gt-react";
import { useId } from "react";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

const START_POINTS = [
  {
    fromOrigin: true,
    title: msg("Latest from the remote"),
    note: msg(
      "Begin at the base branch's latest remote commit: its tracked branch, or the one with the same name on origin. Your local branch is used when there is none.",
    ),
  },
  {
    fromOrigin: false,
    title: msg("Local branch"),
    note: msg("The base branch as it is on this machine, including commits you haven't pushed."),
  },
] as const;

export function StartFromRemoteRow() {
  const gt = useGT();
  const messages = useMessages();
  const name = useId();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["newWorktreesStartFromOrigin"]);
  const defaultFromOrigin = DEFAULT_UNIFIED_SETTINGS.newWorktreesStartFromOrigin;
  return (
    <SettingsRow
      serverScoped
      settingKeys={["newWorktreesStartFromOrigin"]}
      {...searchableSetting("start-from-origin")}
      title={gt`New worktrees start from`}
      className="s2-c09-choice-row"
      description={gt`Applies to the next new worktree. Worktrees you already have keep their branch.`}
      resetAction={
        mixed || settings.newWorktreesStartFromOrigin !== defaultFromOrigin ? (
          <SettingResetButton
            ariaLabel={gt`Reset new worktrees start from remote to default`}
            onClick={() => updateSettings({ newWorktreesStartFromOrigin: defaultFromOrigin })}
          />
        ) : null
      }
      control={
        <fieldset className="s2-c09-group" data-stage2="C09">
          <legend className="sr-only">{gt`New worktrees start from`}</legend>
          {START_POINTS.map(({ fromOrigin, title, note }) => {
            const id = `${name}-${fromOrigin ? "remote" : "local"}`;
            return (
              <label key={id} className="s2-c09-choice">
                <input
                  type="radio"
                  name={name}
                  checked={!mixed && settings.newWorktreesStartFromOrigin === fromOrigin}
                  aria-labelledby={`${id}-title`}
                  aria-describedby={`${id}-note`}
                  onChange={() => updateSettings({ newWorktreesStartFromOrigin: fromOrigin })}
                />
                <span className="s2-c09-choice-text">
                  <span className="s2-c09-choice-title">
                    <span id={`${id}-title`}>{messages(title)}</span>
                    {fromOrigin === defaultFromOrigin && (
                      <span className="s2-c09-tag">
                        <T>Default</T>
                      </span>
                    )}
                  </span>
                  <span id={`${id}-note`} className="s2-c09-note">
                    {messages(note)}
                  </span>
                </span>
              </label>
            );
          })}
        </fieldset>
      }
    />
  );
}
