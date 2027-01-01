import type { RoleBinding } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

/**
 * Whether teammates may see a turn or handoff that began in this chat at `time`. A turn began with
 * the message that opened its run, or the run it continues. So work that was queued, interrupted or
 * steered across the change stays private.
 */
export const isSharedAt = (
  { studio, sharedFrom }: Pick<RoleBinding, "studio" | "sharedFrom">,
  time: DateTime.Utc,
) =>
  studio === true &&
  (sharedFrom === undefined || DateTime.toEpochMillis(time) >= Date.parse(sharedFrom));
