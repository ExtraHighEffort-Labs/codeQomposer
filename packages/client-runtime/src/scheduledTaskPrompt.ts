import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS, scheduledTaskPromptTooLong } from "@t3tools/contracts";
import { msg, type M } from "gt-i18n";

export function scheduledTaskPromptError(prompt: string, resolve: M): string | null {
  if (!prompt.trim()) return resolve(msg("Say what the agent should do."));
  if (scheduledTaskPromptTooLong(prompt)) {
    return resolve(
      msg`Shorten the prompt to ${{ limit: PROVIDER_SEND_TURN_MAX_INPUT_CHARS }} characters or fewer.`,
    );
  }
  return null;
}
