import type { DesignSnapshot } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { type RefObject, useId } from "react";

import { designName } from "../preview/designName";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

/** Under the toolbar while a saved version is being renamed. */
export function DesignRenameForm({
  snapshot,
  original,
  fieldRef,
  disabled,
  onRename,
  onClose,
}: {
  readonly snapshot: DesignSnapshot;
  /** The name when the form opened. */
  readonly original: string;
  readonly fieldRef: RefObject<HTMLInputElement | null>;
  readonly disabled: boolean;
  readonly onRename: (name: string) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const inputId = useId();
  const changed = original !== (snapshot.name ?? "");
  return (
    <form
      className="cq-design-notice"
      onSubmit={(event) => {
        event.preventDefault();
        if (disabled || changed) return;
        const value = String(new FormData(event.currentTarget).get("name")).trim();
        if (value === original) onClose();
        else if (value) onRename(value);
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        if (!disabled) onClose();
      }}
    >
      <label htmlFor={inputId}>{gt`Rename ${{ name: designName(gt, snapshot) }}`}</label>
      <div className="min-w-28 flex-1">
        <Input
          ref={fieldRef}
          id={inputId}
          name="name"
          size="compact"
          autoFocus
          required
          pattern=".*\S.*"
          maxLength={80}
          defaultValue={original}
          readOnly={disabled}
          onFocus={(event) => event.currentTarget.select()}
        />
      </div>
      <Button type="submit" size="xs" disabled={disabled || changed}>{gt`Save`}</Button>
      <Button type="button" size="xs" variant="ghost" disabled={disabled} onClick={onClose}>
        {gt`Cancel`}
      </Button>
      {changed && !disabled ? (
        <span className="w-full wrap-anywhere" role="alert">
          {gt`This version was renamed elsewhere. Cancel and reopen to edit the new name.`}
        </span>
      ) : null}
    </form>
  );
}
