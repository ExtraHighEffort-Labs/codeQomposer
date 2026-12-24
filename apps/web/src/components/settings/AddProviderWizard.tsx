import { useGT } from "gt-react";
import { CheckIcon, CircleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Spinner } from "../ui/spinner";
import { WizardHeader, WizardSteps } from "../ui/wizard";

/** The header of every Add provider step: what is being added, where, and the step it is on. */
export function AddProviderWizardHeader({
  title,
  icon,
  name,
  environmentLabel,
  steps,
  currentStep,
}: {
  readonly title: string;
  readonly icon: ReactNode;
  readonly name: string;
  readonly environmentLabel: string;
  readonly steps: ReadonlyArray<string>;
  readonly currentStep: number;
}) {
  const gt = useGT();
  return (
    <WizardHeader
      title={title}
      description={
        <span className="s2-b02-identity">
          <span aria-hidden>{icon}</span>
          <span>
            <b>{name}</b>
            {environmentLabel ? <span>{gt`On ${{ environment: environmentLabel }}`}</span> : null}
          </span>
        </span>
      }
    >
      <WizardSteps steps={steps} currentStep={currentStep} />
    </WizardHeader>
  );
}

/** A sign-in step that is still loading, has finished, or cannot go on. Place it in `s2-b02`. */
export function SignInStage({
  tone,
  title,
  children,
}: {
  readonly tone: "busy" | "good" | "bad";
  readonly title: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <div className="s2-b02-stage" data-tone={tone} role={tone === "bad" ? "alert" : "status"}>
      {tone === "busy" ? (
        <Spinner size="lg" tone="muted" aria-hidden />
      ) : tone === "good" ? (
        <CheckIcon aria-hidden />
      ) : (
        <CircleAlertIcon aria-hidden />
      )}
      <p className="s2-b02-stage-title">{title}</p>
      {children}
    </div>
  );
}
