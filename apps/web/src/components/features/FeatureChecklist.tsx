import "./FeatureChecklist.css";

import {
  ALL_FEATURES,
  FOCUSED_FEATURES,
  type EnvironmentId,
  type FeatureKey,
  type FeatureSettings,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { CheckIcon } from "lucide-react";
import { Fragment, useId, type ReactNode } from "react";

import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { FEATURE_OPTIONS } from "./featureOptions";
import { useFeatureControls } from "./useFeatureControls";

function FeatureCheckbox({
  feature,
  checked,
  disabled,
  onCheckedChange,
}: {
  readonly feature: FeatureKey;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
}) {
  const m = useMessages();
  const id = useId();
  const { label, description, icon: Icon } = FEATURE_OPTIONS[feature];
  return (
    <label data-feature-option={feature} data-disabled={disabled || undefined}>
      <Checkbox
        variant="contrast"
        checked={checked}
        disabled={disabled}
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-note`}
        onCheckedChange={onCheckedChange}
      />
      <Icon aria-hidden />
      <span data-feature-text="">
        <span id={`${id}-label`} data-feature-label="">
          {m(label)}
        </span>
        <span id={`${id}-note`} data-feature-note="">
          {m(description)}
        </span>
      </span>
    </label>
  );
}

/** The optional features of one machine, saved as each is ticked. */
export function FeatureChecklist({
  environmentId,
  label,
  wrapOption,
}: {
  readonly environmentId?: EnvironmentId | undefined;
  /** Names the group of checkboxes for screen readers. */
  readonly label: string;
  readonly wrapOption?: (feature: FeatureKey, option: ReactNode) => ReactNode;
}) {
  const gt = useGT();
  const { keys, features, canEdit, canChange, isManaged, organization, pending, save } =
    useFeatureControls(environmentId);
  const managed = keys.some(isManaged);
  const allManaged = keys.every(isManaged);
  const nothingToChange = !keys.some(canChange);
  const total = keys.length;
  const count = keys.filter((feature) => features[feature]).length;
  // Locked features can't follow a preset, so only the open ones say which one is on.
  const presetKeys = nothingToChange ? keys : keys.filter(canChange);
  const presetButton = (preset: FeatureSettings, name: string) => {
    const active = presetKeys.every((feature) => features[feature] === preset[feature]);
    return (
      <Button
        size="sm"
        variant={active ? "secondary" : "outline"}
        aria-pressed={active}
        disabled={nothingToChange}
        onClick={() => save(preset)}
      >
        {active && <CheckIcon aria-hidden />}
        {name}
      </Button>
    );
  };
  return (
    <div data-feature-checklist="" aria-busy={pending || undefined}>
      <div data-feature-bar="">
        <p role="status">
          {count === 0
            ? gt`Focused: just your projects and conversations.`
            : count === total
              ? gt`Every feature is on.`
              : gt`${{ count }} of ${{ total }} features on.`}
        </p>
        <div>
          {presetButton(FOCUSED_FEATURES, gt`Start focused`)}
          {presetButton(ALL_FEATURES, gt`Enable all`)}
        </div>
      </div>
      <div role="group" aria-label={label} data-feature-options="">
        {keys.map((feature) => {
          const option = (
            <FeatureCheckbox
              feature={feature}
              checked={features[feature]}
              disabled={!canChange(feature)}
              onCheckedChange={(checked) => save({ [feature]: checked })}
            />
          );
          return (
            <Fragment key={feature}>{wrapOption ? wrapOption(feature, option) : option}</Fragment>
          );
        })}
      </div>
      <p data-feature-hint="">
        {canEdit
          ? gt`Turning a feature off only hides it. Your work stays, and anything already set up keeps running.`
          : allManaged
            ? gt`Managed by ${{ organization }}.`
            : gt`This connection cannot change features.`}
      </p>
      {canEdit && managed ? (
        <p data-feature-hint="">
          {gt`${{ organization }} manages the features you cannot change here.`}
        </p>
      ) : null}
    </div>
  );
}
