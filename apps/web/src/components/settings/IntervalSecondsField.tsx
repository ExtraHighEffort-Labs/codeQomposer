import { SettingsNumberField } from "./SettingsNumberField";
import { normalizeIntervalSeconds } from "./SettingsPanels.logic";

export function IntervalSecondsField({
  labels,
  value,
  min,
  step,
  onCommit,
}: {
  labels: { readonly decrease: string; readonly input: string; readonly increase: string };
  value: number;
  min: number;
  step: number;
  onCommit: (seconds: number, options: { onFailed: () => void }) => void;
}) {
  return (
    <SettingsNumberField
      labels={labels}
      value={value}
      min={min}
      step={step}
      normalize={(next) => normalizeIntervalSeconds(next, min)}
      onCommit={onCommit}
    />
  );
}
