import { type ManagedPolicySummary, type ResponseStreamingMode } from "@t3tools/contracts";
import * as Equal from "effect/Equal";
import { msg, T, useGT, useMessages } from "gt-react";
import { CheckIcon, PlusIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { readLocalStorageValue, useLocalStorage } from "../../hooks/useLocalStorage";
import { runtimeModeConfig } from "../chat/runtimeModeConfig";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  AgentProfiles,
  previewAgentProfile,
  profileValues,
  type AgentProfile,
} from "./InstructionsSettings.logic";
import type { ScopedSettingsTarget } from "./scopedSettings";
import { SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useScopedSettingsWriteAllowed, useUpdateScopedSettings } from "./useScopedSettings";

export const replyLabels: Record<ResponseStreamingMode, string> = {
  turn: msg("Wait for the full response"),
  paragraph: msg("Show finished paragraphs"),
};

export function AgentProfilesSection() {
  const gt = useGT();
  const { scope, target, targets, environment } = useSettingsScope();
  const writable = useScopedSettingsWriteAllowed();
  const single =
    target !== null &&
    environment !== null &&
    targets.length === 1 &&
    scope.environmentIds.length === 1 &&
    scope.members.length <= 1 &&
    environment.environmentId === target.environmentId;
  return (
    <SettingsSection id="agent-profiles" title={gt`Reusable profiles`} variant="plain">
      {!single ? (
        <p className="mh-set-hint">
          <T>Choose one connected machine and one checkout or all projects to use profiles.</T>
        </p>
      ) : !writable ? (
        <p className="mh-set-hint">
          <T>This connection can only view agent defaults.</T>
        </p>
      ) : (
        <ProfileLibrary
          key={JSON.stringify([target.environmentId, target.projectId])}
          target={target}
          destination={
            target.projectId === null
              ? gt`All projects on ${{ machine: target.label }}`
              : scope.label
          }
          policy={environment.serverConfig?.managedPolicy}
        />
      )}
    </SettingsSection>
  );
}

function ProfileLibrary({
  target,
  destination,
  policy,
}: {
  target: ScopedSettingsTarget;
  destination: string;
  policy: ManagedPolicySummary | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const update = useUpdateScopedSettings();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const key = `t3code:agent-profiles:v1:${target.environmentId}`;
  const [profiles, setProfiles] = useLocalStorage(key, [], AgentProfiles);
  const [name, setName] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const profile = profiles.find((item) => item.name === selected);
  const current = profileValues(target.settings);
  const preview = profile && previewAgentProfile(profile, current, policy);
  const isProject = target.projectId !== null;
  const pinned =
    !isProject ||
    (target.sources.defaultRuntimeMode === "project" &&
      target.sources.responseStreamingMode === "project");
  const describe = (values: ReturnType<typeof profileValues>) =>
    [
      m(runtimeModeConfig[values.defaultRuntimeMode].label),
      m(replyLabels[values.responseStreamingMode]),
    ].join(" · ");
  const save = (next: readonly AgentProfile[]) => {
    setProfiles(next);
    const saved = readLocalStorageValue(key, [], AgentProfiles);
    if (!Equal.equals(saved, next)) {
      setError(gt`Could not save profiles on this device.`);
      return false;
    }
    setError(null);
    return true;
  };

  return (
    <div data-agent-library="">
      <p>
        {gt`Save the current permissions and reply behavior on this device for ${{ machine: target.label }}. Applying a profile copies both values once.`}
      </p>
      <form
        aria-label={gt`Save current defaults`}
        onSubmit={(event) => {
          event.preventDefault();
          const trimmed = name.trim();
          if (
            !trimmed ||
            profiles.some((item) => item.name.toLowerCase() === trimmed.toLowerCase())
          ) {
            setError(gt`Enter a unique profile name.`);
            input.current?.focus();
            return;
          }
          if (save([...profiles, { name: trimmed, ...current }])) {
            setSelected(trimmed);
            setRemoving(false);
            setName("");
          }
        }}
      >
        <label htmlFor={id}>
          <T>Profile name</T>
        </label>
        <div data-agent-actions="">
          <div className="min-w-0 flex-1 basis-40">
            <Input
              id={id}
              ref={input}
              name="profile"
              required
              maxLength={40}
              autoComplete="off"
              aria-describedby={`${id}-current`}
              value={name}
              onChange={(event) => {
                setName(event.currentTarget.value);
                setError(null);
              }}
            />
          </div>
          <Button type="submit" variant="outline" size="sm">
            <PlusIcon aria-hidden />
            <T>Save current</T>
          </Button>
        </div>
        <span id={`${id}-current`}>{gt`Current · ${{ values: describe(current) }}`}</span>
      </form>
      {error && <p role="alert">{error}</p>}
      {profiles.length > 0 && (
        <div data-agent-cards="" role="group" aria-label={gt`Preview a profile`}>
          {profiles.map((item) => {
            const Icon = runtimeModeConfig[item.defaultRuntimeMode].icon;
            return (
              <button
                type="button"
                key={item.name}
                aria-pressed={item.name === selected}
                aria-controls={item.name === selected ? `${id}-preview` : undefined}
                onClick={() => {
                  setSelected(selected === item.name ? null : item.name);
                  setRemoving(false);
                }}
              >
                <Icon aria-hidden />
                <strong>{item.name}</strong>
                {item.name === selected && <CheckIcon aria-hidden />}
                <span>{describe(item)}</span>
              </button>
            );
          })}
        </div>
      )}
      {profile && preview && (
        <div data-agent-preview="" id={`${id}-preview`}>
          <strong>{destination}</strong>
          <p>{gt`Current · ${{ values: describe(current) }}`}</p>
          <p>{gt`${{ name: profile.name }} · ${{ values: describe(profile) }}`}</p>
          <p>
            {isProject
              ? gt`Both values override the machine defaults here. Reset either below to inherit it again.`
              : gt`Projects with overrides keep them. Existing conversations keep their permissions.`}
          </p>
          {!preview.patch ? (
            <p>
              {gt`This profile conflicts with settings managed by ${{ organization: policy?.organization ?? "" }}.`}
            </p>
          ) : (
            preview.raises && (
              <strong>
                {gt`This grants more access to new conversations. ${{ detail: m(runtimeModeConfig[profile.defaultRuntimeMode].description) }}`}
              </strong>
            )
          )}
          <div data-agent-actions="">
            {removing ? (
              <>
                <span>
                  <T>Remove this saved copy? Applied values stay in place.</T>
                </span>
                <Button size="sm" variant="outline" onClick={() => setRemoving(false)}>
                  <T>Cancel</T>
                </Button>
                <Button
                  size="sm"
                  variant="destructive"
                  onClick={() => {
                    if (save(profiles.filter((item) => item.name !== profile.name))) {
                      input.current?.focus();
                      setSelected(null);
                      setRemoving(false);
                    }
                  }}
                >
                  <T>Remove profile</T>
                </Button>
              </>
            ) : (
              <>
                <Button
                  size="sm-multiline"
                  disabled={!preview.patch || (preview.matches && pinned)}
                  onClick={() => {
                    if (preview.patch) update(preview.patch);
                  }}
                >
                  {preview.matches && pinned
                    ? gt`Matches current values`
                    : preview.raises
                      ? gt`Apply and increase permissions`
                      : isProject
                        ? gt`Apply overrides`
                        : gt`Apply to machine`}
                </Button>
                <Button size="sm" variant="ghost-destructive" onClick={() => setRemoving(true)}>
                  <T>Remove</T>
                </Button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
