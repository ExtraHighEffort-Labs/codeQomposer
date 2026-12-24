import { ChevronRightIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

interface SettingsDialogControl {
  readonly id: string;
  readonly "aria-invalid": true | undefined;
  readonly "aria-describedby": string | undefined;
}

/** One field of a settings dialog: its label above it, then help and what is wrong with it below. */
export function SettingsDialogField({
  label,
  help,
  error,
  children,
}: {
  readonly label: ReactNode;
  readonly help?: ReactNode;
  readonly error?: string | null | undefined;
  readonly children: (control: SettingsDialogControl) => ReactNode;
}) {
  const id = useId();
  const helpId = `${id}-help`;
  const errorId = `${id}-error`;
  const described = [error ? errorId : null, help ? helpId : null].filter((part) => part !== null);
  return (
    <div className="mh-set-browser-field">
      <label htmlFor={id}>{label}</label>
      {children({
        id,
        "aria-invalid": error ? true : undefined,
        "aria-describedby": described.length > 0 ? described.join(" ") : undefined,
      })}
      {error ? (
        <p id={errorId} role="alert" className="mh-set-browser-error">
          {error}
        </p>
      ) : null}
      {help ? (
        <p id={helpId} className="mh-set-browser-help">
          {help}
        </p>
      ) : null}
    </div>
  );
}

/** A part of a settings dialog few people need, folded under its name. */
export function SettingsDialogMore({
  title,
  open,
  children,
}: {
  readonly title: ReactNode;
  readonly open?: boolean | undefined;
  readonly children: ReactNode;
}) {
  return (
    <details className="mh-set-browser-more" open={open}>
      <summary>
        <ChevronRightIcon aria-hidden />
        {title}
      </summary>
      <div>{children}</div>
    </details>
  );
}

/** Takes the keyboard to a field of a form by its name, opening the fold it is in. */
export function focusDialogField(form: HTMLFormElement, name: string) {
  const field = form.elements.namedItem(name);
  if (!(field instanceof HTMLElement)) return;
  const fold = field.closest("details");
  if (fold) fold.open = true;
  field.focus();
}

/**
 * Which fields of a form are ready to be judged: one a person edited and left, or every one after
 * they try to save. Editing a field again takes its message away until then.
 */
export function useFieldChecks<Field extends string>() {
  const [fields, setFields] = useState<Partial<Record<Field, "editing" | "checked">>>({});
  return {
    judged: (field: Field) => fields[field] === "checked",
    edited: (field: Field) => setFields((current) => ({ ...current, [field]: "editing" })),
    left: (field: Field) =>
      setFields((current) =>
        current[field] === "editing" ? { ...current, [field]: "checked" } : current,
      ),
    judgeAll: (all: readonly Field[]) =>
      setFields((current) => ({
        ...current,
        ...Object.fromEntries(all.map((field) => [field, "checked"])),
      })),
  };
}
