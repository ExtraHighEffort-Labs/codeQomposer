import type { VoiceInputState } from "../voice-input/controller.ts";

export interface MobileComposerLayout {
  /** The composer's controls are in the options sheet, which a phone opens with its add button. */
  readonly sheet: boolean;
  /** The add button, the message and Send share one row. */
  readonly row: boolean;
}

/** A started chat's composer on a phone. Both are false where the wide footer holds the controls. */
export function mobileComposerLayout({
  phoneWidth,
  startedChat,
  answeringQuestion,
  comparingModels,
  pickerInFooter,
  sheetOpen,
}: {
  readonly phoneWidth: boolean;
  /** False before the first message: the start page lays out its own choices. */
  readonly startedChat: boolean;
  readonly answeringQuestion: boolean;
  readonly comparingModels: boolean;
  /** The model picker was opened from the wide footer. */
  readonly pickerInFooter: boolean;
  readonly sheetOpen: boolean;
}): MobileComposerLayout {
  // Turning the phone changes the width. What is open stays where it is, with what was typed in it.
  const sheet = startedChat && !comparingModels && !pickerInFooter && (phoneWidth || sheetOpen);
  // A question brings its own footer. The sheet outlives it, since a message may be half written there.
  return { sheet, row: sheet && !answeringQuestion };
}

/** Dictation starts in the sheet. From then on its Stop, progress or error belongs beside Send. */
export function voiceJoinsMobileRow({
  phase,
  downloadingModel,
  settingUp,
}: {
  readonly phase: VoiceInputState["phase"];
  readonly downloadingModel: boolean;
  readonly settingUp: boolean;
}): boolean {
  return phase !== "idle" || downloadingModel || settingUp;
}

export type MobileComposerNotice = "no-provider" | "permissions" | "design" | "swarm";

/** What the closed sheet would hide about the next message, the most pressing first. */
export function mobileComposerNotice({
  providerUnavailable,
  permissionsChanged,
  designing,
  swarming,
}: {
  readonly providerUnavailable: boolean;
  /** A policy or the agent keeps the chosen permissions from applying. */
  readonly permissionsChanged: boolean;
  readonly designing: boolean;
  readonly swarming: boolean;
}): MobileComposerNotice | null {
  if (providerUnavailable) return "no-provider";
  if (permissionsChanged) return "permissions";
  if (swarming) return "swarm";
  return designing ? "design" : null;
}
