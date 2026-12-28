import { type CSSProperties, useState } from "react";
import { commitNumberFieldOnEnter } from "./commitNumberFieldOnEnter";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "../ui/number-field";

/** A stepper that saves on commit and falls back to the saved value when the save fails. */
export function SettingsNumberField({
  labels,
  value,
  min,
  max,
  step,
  slider = false,
  normalize,
  onCommit,
}: {
  labels: { readonly decrease: string; readonly input: string; readonly increase: string };
  value: number;
  min: number;
  max?: number;
  step: number;
  slider?: boolean;
  normalize: (value: number) => number;
  onCommit: (value: number, options: { onFailed: () => void }) => void;
}) {
  const [field, setField] = useState({
    saved: value,
    draft: value as number | null,
    committed: value,
    revision: 0,
  });
  if (field.saved !== value) {
    setField({ ...field, saved: value, draft: value, committed: value });
  }

  function commit(next: number | null) {
    if (next === null) {
      setField((current) => ({ ...current, draft: current.saved }));
      return;
    }
    const committed = normalize(next);
    if (committed === field.committed) {
      setField((current) => ({ ...current, draft: committed }));
      return;
    }
    const revision = field.revision + 1;
    setField((current) => ({ ...current, draft: committed, committed, revision }));
    onCommit(committed, {
      onFailed: () =>
        setField((current) =>
          current.revision !== revision
            ? current
            : {
                ...current,
                committed: current.saved,
                draft: current.draft === committed ? current.saved : current.draft,
              },
        ),
    });
  }

  const shown = field.draft ?? field.saved;
  const progress =
    max === undefined ? 0 : (Math.min(max, Math.max(min, shown)) - min) / (max - min);
  return (
    <>
      {slider && max !== undefined && (
        <input
          aria-label={labels.input}
          className="settings-slider w-24 shrink"
          type="range"
          min={min}
          max={max}
          step={step}
          value={shown}
          style={
            {
              "--settings-slider-progress": `${progress * 100}%`,
              "--settings-slider-fill-offset": `${0.5 - progress}rem`,
            } as CSSProperties
          }
          onChange={(event) => setField({ ...field, draft: event.currentTarget.valueAsNumber })}
          onPointerUp={(event) => commit(event.currentTarget.valueAsNumber)}
          onPointerCancel={() => setField({ ...field, draft: field.committed })}
          onKeyUp={(event) => commit(event.currentTarget.valueAsNumber)}
          onBlur={() => commit(field.draft)}
        />
      )}
      <NumberField
        value={field.draft}
        min={min}
        {...(max === undefined ? {} : { max })}
        step={step}
        size="sm"
        className="w-32"
        onValueChange={(draft) => setField((current) => ({ ...current, draft }))}
        onValueCommitted={commit}
      >
        <NumberFieldGroup>
          <NumberFieldDecrement aria-label={labels.decrease} />
          <NumberFieldInput aria-label={labels.input} onKeyDown={commitNumberFieldOnEnter} />
          <NumberFieldIncrement aria-label={labels.increase} />
        </NumberFieldGroup>
      </NumberField>
    </>
  );
}
