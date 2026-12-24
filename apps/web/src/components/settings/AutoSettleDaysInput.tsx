import {
  MAX_SIDEBAR_AUTO_SETTLE_AFTER_DAYS,
  MIN_SIDEBAR_AUTO_SETTLE_AFTER_DAYS,
} from "@t3tools/contracts/settings";
import { T, useGT } from "gt-react";
import { useId, useState } from "react";

import { Input } from "../ui/input";
import {
  autoSettleDaysField,
  cancelAutoSettleDaysField,
  commitAutoSettleDaysField,
  editAutoSettleDaysField,
  failAutoSettleDaysField,
  syncAutoSettleDaysField,
} from "./SettingsPanels.logic";

export function AutoSettleDaysInput({
  title,
  value,
  onCommit,
}: {
  title: string;
  value: number;
  onCommit: (days: number, options: { onFailed: () => void }) => void;
}) {
  const gt = useGT();
  const problemId = useId();
  const [stored, setField] = useState(() => autoSettleDaysField(value));
  const field = syncAutoSettleDaysField(stored, value);
  if (field !== stored) setField(field);

  const commit = () => {
    const next = commitAutoSettleDaysField(field);
    setField(next.field);
    if (next.submit === null) return;
    const { revision } = next.field;
    onCommit(next.submit, {
      onFailed: () => setField((current) => failAutoSettleDaysField(current, revision)),
    });
  };

  return (
    <div className="mh-set-general-field">
      <span className="mh-set-general-unit">
        <Input
          size="sm"
          type="number"
          min={MIN_SIDEBAR_AUTO_SETTLE_AFTER_DAYS}
          max={MAX_SIDEBAR_AUTO_SETTLE_AFTER_DAYS}
          className="w-20"
          value={field.draft}
          onChange={(event) => setField(editAutoSettleDaysField(field, event.target.value))}
          onBlur={commit}
          onKeyDown={(event) => {
            // Safari ends the composition before the keydown that closed it, leaving only 229.
            if (event.nativeEvent.isComposing || event.keyCode === 229) {
              if (event.key === "Escape") event.stopPropagation();
              return;
            }
            if (event.key === "Enter") commit();
            if (event.key === "Escape" && field.dirty) {
              // An unhandled Escape closes the settings page, and the blur that follows would save.
              event.preventDefault();
              event.stopPropagation();
              setField(cancelAutoSettleDaysField(field));
            }
          }}
          aria-label={title}
          aria-invalid={field.invalid || undefined}
          aria-describedby={field.invalid ? problemId : undefined}
        />
        <T>days</T>
      </span>
      {field.invalid ? (
        <p id={problemId} role="alert" className="mh-set-general-problem">
          {gt`Enter a whole number from ${{ min: MIN_SIDEBAR_AUTO_SETTLE_AFTER_DAYS }} to ${{ max: MAX_SIDEBAR_AUTO_SETTLE_AFTER_DAYS }}.`}
        </p>
      ) : null}
    </div>
  );
}
