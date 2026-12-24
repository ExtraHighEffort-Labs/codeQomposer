export type LinkStep = "intro" | "machine" | "access" | "review";

export function linkRequestProgress({
  step,
  pickMachine,
  asksAddress,
  useExisting,
  machineReady,
  ready,
}: {
  readonly step: LinkStep;
  readonly pickMachine: boolean;
  readonly asksAddress: boolean;
  readonly useExisting: boolean;
  readonly machineReady: boolean;
  readonly ready: boolean;
}) {
  const steps: LinkStep[] = ["intro"];
  if (pickMachine || (asksAddress && !useExisting)) steps.push("machine");
  if (!useExisting) steps.push("access");
  steps.push("review");

  // Discovery can change the available routes while the user reviews a link.
  const current =
    step === "intro"
      ? "intro"
      : !machineReady || (step === "machine" && steps.includes("machine"))
        ? "machine"
        : useExisting || (step === "review" && ready)
          ? "review"
          : "access";
  const index = steps.indexOf(current);
  const blocked = (current === "machine" && !machineReady) || (current === "access" && !ready);
  return {
    current,
    index,
    count: steps.length - 1,
    previous: steps[index - 1] ?? "intro",
    next: blocked ? undefined : steps[index + 1],
  };
}
