import {
  workEntryDisplayIndicatesToolFailure,
  type WorkLogPresentationEntry,
} from "@t3tools/client-runtime/work-log/presentation";

import { toolOutputIndicatesDenial } from "@t3tools/shared/toolOutput";

export function designActionBlocked(entry: WorkLogPresentationEntry) {
  const item = entry.structuredPayload;
  if (!item) return false;
  switch (item.type) {
    case "error":
      return item.status === "failed" && toolOutputIndicatesDenial(item.failure.message);
    case "command_execution":
    case "dynamic_tool":
      return (
        workEntryDisplayIndicatesToolFailure(entry) &&
        (item.outputIndicatesDenial === true || toolOutputIndicatesDenial(item.output))
      );
    default:
      return false;
  }
}
