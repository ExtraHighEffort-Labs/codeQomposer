import { msg, useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";
import { BranchNamingMode, DEFAULT_SERVER_SETTINGS, ThreadNamingMode } from "@t3tools/contracts";
import { formatGeneratedBranchName } from "@t3tools/shared/git";

import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { SettingsRow, SettingResetButton } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import { cleanBranchPrefix, previewWorktreeBranch } from "./BranchNamingSettings.logic";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

const MODES = {
  static: msg("Static prefix"),
  semantic: msg("Semantic prefix"),
  custom: msg("Custom instructions"),
} satisfies Record<BranchNamingMode, string>;

const NAMING_MODES = {
  ai: msg("AI-assisted"),
  local: msg("Local"),
} satisfies Record<ThreadNamingMode, string>;

/** Stands in for the random code a new worktree's first branch gets. */
const SAMPLE_TOKEN = "4b1e9c07";
/** Words an AI-assisted name might use; the model picks the real ones from the first message. */
const SAMPLE_WORDS = "archive-filter";

/** What a new worktree's branch is called, by the rule ThreadLaunchService uses. Creates nothing. */
function NewWorktreePreview({
  threadNamingMode,
  branchNamingMode,
  prefix,
}: {
  threadNamingMode: ThreadNamingMode;
  branchNamingMode: BranchNamingMode;
  prefix: string;
}) {
  const gt = useGT();
  const message = gt`Where is the archive filter defined?`;
  const preview = previewWorktreeBranch({
    threadNamingMode,
    branchNamingMode,
    prefix,
    message,
    exampleWords: SAMPLE_WORDS,
    token: SAMPLE_TOKEN,
  });
  const usesPrefix = threadNamingMode === "local" || branchNamingMode === "static";
  const clean = cleanBranchPrefix(prefix);
  return (
    <aside className="s2-c09-preview" data-stage2="C09" aria-label={gt`New worktree preview`}>
      <h3 className="s2-c09-preview-title">{gt`New worktree preview`}</h3>
      <p className="s2-c09-note">{gt`From the message “${{ message }}”. Nothing is created.`}</p>
      <dl className="s2-c09-starts">
        <div className="s2-c09-start">
          <dt>{gt`Isolated start · new worktree`}</dt>
          <dd>
            <span className="s2-c09-step">{gt`While it starts`}</span>
            <code className="s2-c09-code" data-preview="first">
              {preview.starting}
            </code>
            <span className="s2-c09-note">{gt`A random code until the first message is in.`}</span>
          </dd>
          <dd>
            <span className="s2-c09-step">{gt`After the first message`}</span>
            {preview.renamed === null ? (
              <span data-preview="renamed">{gt`The name your instructions ask for`}</span>
            ) : (
              <code className="s2-c09-code" data-preview="renamed">
                {preview.renamed}
              </code>
            )}
            <span className="s2-c09-note">
              {preview.certain
                ? gt`The message's words plus a short code, so the same message always gives the same name.`
                : preview.renamed === null
                  ? gt`Your text model writes the whole name, and it is used exactly as written.`
                  : gt`For example. Your text model chooses the words.`}
            </span>
          </dd>
        </div>
        <div className="s2-c09-start">
          <dt>{gt`Local start · this checkout`}</dt>
          <dd>
            <span className="s2-c09-step">{gt`Stays on the checkout's current branch`}</span>
            <span className="s2-c09-note">
              {gt`No branch is created, so the prefix isn't used.`}
            </span>
          </dd>
        </div>
      </dl>
      {usesPrefix && prefix !== "" && clean !== prefix ? (
        <p className="s2-c09-note">
          {clean
            ? gt`Git can't use some of these characters, so branches start with ${{ prefix: `${clean}/` }}.`
            : gt`Git can't use any of these characters, so branches get no prefix.`}
        </p>
      ) : null}
      {preview.numbered && preview.renamed !== null ? (
        <p className="s2-c09-note">
          {gt`If a name is taken, a number is added, such as ${{ example: `${preview.renamed}-1` }}.`}
        </p>
      ) : null}
      <p className="s2-c09-note">{gt`Worktrees you already have keep their branch names.`}</p>
    </aside>
  );
}

export function BranchNamingSettings() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const settings = useScopedSettings();
  const { targets } = useSettingsScope();
  const scopeKey = targets.map((target) => `${target.environmentId}:${target.projectId}`).join(",");
  const prefixEdited = useRef(false);
  // The typed prefix drives the preview until a save changes the stored one.
  const [typedPrefix, setTypedPrefix] = useState<{ base: string; text: string } | null>(null);
  const instructionsEdited = useRef(false);
  const updateSettings = useUpdateScopedSettings();
  const modeMixed = useScopedSettingsMixed(["branchNamingMode"]);
  const namingMixed = useScopedSettingsMixed(["threadNamingMode"]);
  const prefixMixed = useScopedSettingsMixed(["branchNamePrefix"]);
  const instructionsMixed = useScopedSettingsMixed(["branchNameInstructions"]);
  // Local naming takes the prefix whatever the mode below says.
  const local = !namingMixed && settings.threadNamingMode === "local";
  const prefixed = local || (!modeMixed && settings.branchNamingMode === "static");
  const previewPrefix = (
    typedPrefix?.base === settings.branchNamePrefix ? typedPrefix.text : settings.branchNamePrefix
  ).trim();

  return (
    <>
      <SettingsRow
        serverScoped
        settingKeys={["threadNamingMode"]}
        title={gt`Naming`}
        description={gt`AI-assisted asks your text generation model to name a conversation and its branch. Local takes the words of your first message and asks no model.`}
        resetAction={
          settings.threadNamingMode !== DEFAULT_SERVER_SETTINGS.threadNamingMode || namingMixed ? (
            <SettingResetButton
              ariaLabel={gt`Reset naming to default`}
              onClick={() =>
                updateSettings({ threadNamingMode: DEFAULT_SERVER_SETTINGS.threadNamingMode })
              }
            />
          ) : null
        }
        control={
          <Select
            value={namingMixed ? null : settings.threadNamingMode}
            onValueChange={(value) => {
              if (ThreadNamingMode.literals.includes(value as ThreadNamingMode)) {
                updateSettings({ threadNamingMode: value as ThreadNamingMode });
              }
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Naming`}>
              <SelectValue>
                {(value: ThreadNamingMode | null) =>
                  value === null
                    ? gt({ context: "values differ across targets" })`Mixed`
                    : m(NAMING_MODES[value])
                }
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {ThreadNamingMode.literals.map((mode) => (
                <SelectItem key={mode} value={mode}>
                  {m(NAMING_MODES[mode])}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        serverScoped
        settingKeys={["branchNamingMode"]}
        {...searchableSetting("worktree-branch-naming")}
        description={
          modeMixed
            ? gt`How the branch of a new worktree gets its name.`
            : local
              ? gt`Used with AI-assisted naming. Local names always take the prefix below.`
              : settings.branchNamingMode === "semantic"
                ? gt`The model picks a prefix that says what the work is, such as feat/add-search or fix/login-timeout.`
                : settings.branchNamingMode === "custom"
                  ? gt`The model follows your instructions below.`
                  : gt`The branch of a new worktree starts with the prefix below.`
        }
        resetAction={
          settings.branchNamingMode !== DEFAULT_SERVER_SETTINGS.branchNamingMode || modeMixed ? (
            <SettingResetButton
              ariaLabel={gt`Reset branch naming to default`}
              onClick={() =>
                updateSettings({ branchNamingMode: DEFAULT_SERVER_SETTINGS.branchNamingMode })
              }
            />
          ) : null
        }
        control={
          <Select
            value={modeMixed ? null : settings.branchNamingMode}
            onValueChange={(value) => {
              if (BranchNamingMode.literals.includes(value as BranchNamingMode)) {
                updateSettings({ branchNamingMode: value as BranchNamingMode });
              }
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Worktree branch naming`}>
              <SelectValue>
                {(value: BranchNamingMode | null) =>
                  value === null
                    ? gt({ context: "values differ across targets" })`Mixed`
                    : m(MODES[value])
                }
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {BranchNamingMode.literals.map((mode) => (
                <SelectItem key={mode} value={mode}>
                  {m(MODES[mode])}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      {prefixed ? (
        <div className="mh-set-indent">
          <SettingsRow
            serverScoped
            settingKeys={["branchNamePrefix"]}
            title={gt`Branch prefix`}
            description={
              prefixMixed
                ? gt`Goes in front of every branch name. Leave it empty for no prefix.`
                : gt`New branches look like ${{
                    example: formatGeneratedBranchName("add-search", {
                      mode: "static",
                      prefix: settings.branchNamePrefix,
                      instructions: "",
                    }),
                  }}. Leave it empty for no prefix.`
            }
            resetAction={
              prefixMixed ||
              settings.branchNamePrefix !== DEFAULT_SERVER_SETTINGS.branchNamePrefix ? (
                <SettingResetButton
                  ariaLabel={gt`Reset branch prefix to default`}
                  onClick={() =>
                    updateSettings({ branchNamePrefix: DEFAULT_SERVER_SETTINGS.branchNamePrefix })
                  }
                />
              ) : null
            }
            control={
              <div className="mh-set-project-field">
                <Input
                  size="sm"
                  dir="ltr"
                  key={`${scopeKey}:${prefixMixed}:${settings.branchNamePrefix}`}
                  aria-label={gt`Branch prefix`}
                  autoCapitalize="none"
                  spellCheck={false}
                  onChange={(event) => {
                    prefixEdited.current = true;
                    setTypedPrefix({ base: settings.branchNamePrefix, text: event.target.value });
                  }}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                    if (event.key === "Enter") event.currentTarget.blur();
                    else if (event.key === "Escape" && prefixEdited.current) {
                      // Undoes the unsaved edit; an unhandled Escape closes the settings page.
                      event.preventDefault();
                      event.stopPropagation();
                      event.currentTarget.value = prefixMixed ? "" : settings.branchNamePrefix;
                      prefixEdited.current = false;
                      setTypedPrefix(null);
                    }
                  }}
                  placeholder={
                    prefixMixed
                      ? gt({ context: "values differ across targets" })`Mixed`
                      : gt`No prefix`
                  }
                  defaultValue={prefixMixed ? "" : settings.branchNamePrefix}
                  onBlur={(event) => {
                    const value = event.target.value.trim();
                    if (
                      prefixEdited.current &&
                      (prefixMixed || value !== settings.branchNamePrefix)
                    )
                      updateSettings({ branchNamePrefix: value });
                    prefixEdited.current = false;
                    // The stored prefix, optimistic while it saves, drives the preview from here.
                    setTypedPrefix(null);
                  }}
                />
              </div>
            }
          />
        </div>
      ) : null}
      {!modeMixed && settings.branchNamingMode === "custom" ? (
        <div className="mh-set-indent">
          <SettingsRow
            serverScoped
            settingKeys={["branchNameInstructions"]}
            title={gt`Branch naming instructions`}
            description={gt`Added to what the model is asked. It returns the whole branch name, and nothing is put before or after it.`}
            resetAction={
              instructionsMixed || settings.branchNameInstructions !== "" ? (
                <SettingResetButton
                  ariaLabel={gt`Reset branch naming instructions to default`}
                  onClick={() => updateSettings({ branchNameInstructions: "" })}
                />
              ) : null
            }
          >
            <div className="mt-2 pb-2">
              <Textarea
                key={`${scopeKey}:${instructionsMixed}:${settings.branchNameInstructions}`}
                aria-label={gt`Branch naming instructions`}
                onChange={() => {
                  instructionsEdited.current = true;
                }}
                rows={4}
                defaultValue={instructionsMixed ? "" : settings.branchNameInstructions}
                placeholder={
                  instructionsMixed
                    ? gt`Mixed. What you enter replaces the instructions of every selected target.`
                    : gt`Start with the issue ID, then a few words, such as eng-42-add-search.`
                }
                onBlur={(event) => {
                  const value = event.target.value.trim();
                  if (
                    instructionsEdited.current &&
                    (instructionsMixed || value !== settings.branchNameInstructions)
                  )
                    updateSettings({ branchNameInstructions: value });
                  instructionsEdited.current = false;
                }}
              />
            </div>
          </SettingsRow>
        </div>
      ) : null}
      {modeMixed || namingMixed || (prefixed && prefixMixed) ? (
        <p className="mh-set-hint">
          {gt`The selected targets name branches differently, so there is no single preview.`}
        </p>
      ) : (
        <NewWorktreePreview
          threadNamingMode={settings.threadNamingMode}
          branchNamingMode={settings.branchNamingMode}
          prefix={previewPrefix}
        />
      )}
    </>
  );
}
