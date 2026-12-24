/** What a click on the composer's primary button does, decided in the order the send path uses. */
export type ComposerSendKind =
  | "resume"
  | "edit"
  | "compact"
  | "models"
  | "queue"
  | "steer"
  | "send";

export function resolveComposerSendKind(input: {
  readonly resume: boolean;
  readonly editingQueued: boolean;
  readonly compactsFirst: boolean;
  readonly running: boolean;
  readonly queuing: boolean;
  /** Models one send starts, each in its own worktree; null when one agent receives it. */
  readonly modelCount: number | null;
}): ComposerSendKind {
  if (input.resume) return "resume";
  // Saving a queued message never reads as a new send.
  if (input.editingQueued) return "edit";
  if (input.compactsFirst) return "compact";
  if (input.modelCount !== null && input.modelCount > 0) return "models";
  if (input.running) return input.queuing ? "queue" : "steer";
  return "send";
}
