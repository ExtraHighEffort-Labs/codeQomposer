import { executeConnectedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";
import {
  createEnvironmentCommand,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  UsageScope,
  WorkflowUsage,
  WorkflowUsageQuery,
} from "@t3tools/contracts";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";

/** The query for one scope; the server answers exactly one scope per report. */
function usageQuery(scope: UsageScope): WorkflowUsageQuery {
  return scope.kind === "thread"
    ? { threadId: scope.threadId }
    : scope.kind === "project"
      ? { projectId: scope.projectId }
      : { unattributed: "true" };
}

const command = createEnvironmentCommand(connectionAtomRuntime, {
  label: "usage-report",
  execute: (scope: UsageScope) =>
    executeConnectedEnvironmentHttpRequest({
      group: "orchestration",
      method: "GET",
      url: (urls) => urls.usageReport({ query: usageQuery(scope) }),
      timeoutMs: 15_000,
      request: ({ client, headers }) => client.usageReport({ headers, query: usageQuery(scope) }),
    }),
});

/**
 * Recorded usage of a conversation, a project or unattributed helper work: provider-reported
 * counters, request counts and timings. The same report `t3 workflow usage` exports.
 */
export async function requestWorkflowUsage(
  environmentId: EnvironmentId,
  scope: UsageScope,
): Promise<WorkflowUsage> {
  const result = await runAtomCommand(
    appAtomRegistry,
    command,
    { environmentId, input: scope },
    { reportFailure: false },
  );
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  return result.value;
}

/** One read of a report; a failed read resolves too, so the view can offer a retry. */
export type UsageRead =
  | { readonly ok: true; readonly usage: WorkflowUsage }
  | { readonly ok: false };

/** Starts one read. Callers start it from the action that shows the report, never in the background. */
export function readUsage(environmentId: EnvironmentId, scope: UsageScope): Promise<UsageRead> {
  return requestWorkflowUsage(environmentId, scope).then(
    (usage): UsageRead => ({ ok: true, usage }),
    (): UsageRead => ({ ok: false }),
  );
}
