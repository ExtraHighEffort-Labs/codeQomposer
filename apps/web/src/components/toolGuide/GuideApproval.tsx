import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ToolGuideApproval, ToolGuideTarget } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";
import { useStableCallback } from "../../hooks/useStableCallback";
import { toolGuideEnvironment } from "../../state/toolGuide";
import { useAtomCommand } from "../../state/use-atom-command";
import "./GuideApproval.css";

type Props = {
  environmentId: EnvironmentId;
  target: ToolGuideTarget;
  onDecision?: () => void;
  initial?: readonly ToolGuideApproval[];
};
export function GuideApproval({ environmentId, target, onDecision, initial }: Props) {
  const gt = useGT();
  const list = useAtomCommand(toolGuideEnvironment.list, { reportFailure: false });
  const answer = useAtomCommand(toolGuideEnvironment.answer, { reportFailure: false });
  const canRead = useAtomValue(toolGuideEnvironment.list.permissionAtom(environmentId));
  const canAnswer = useAtomValue(toolGuideEnvironment.answer.permissionAtom(environmentId));
  const [requests, setRequests] = useState<readonly ToolGuideApproval[]>(initial ?? []);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState(false);
  const request = requests[0];
  const refresh = useStableCallback(async (signal: AbortSignal) => {
    const result = await list(
      { environmentId, input: { ...target, onlyPending: true } },
      { signal },
    );
    if (signal.aborted || result._tag === "Failure") return;
    const next = result.value.pending;
    setRequests((current) =>
      next.length === current.length && current.every((x, i) => x.id === next[i]?.id)
        ? current
        : next,
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- MCP approval requests live on the server until answered or expired.
  useEffect(() => {
    if (!canRead) return;
    const controller = new AbortController();
    let active = false;
    const check = () => {
      if (active || document.hidden) return;
      active = true;
      void refresh(controller.signal).finally(() => {
        active = false;
      });
    };
    check();
    const timer = window.setInterval(check, 3500);
    document.addEventListener("visibilitychange", check);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [canRead, refresh]);
  if (!request || !canRead || request.threadId !== target.threadId) return null;
  async function decide(item: ToolGuideApproval, allow: boolean) {
    if (waiting || !canAnswer) return;
    setWaiting(true);
    setError(false);
    const result = await answer({ environmentId, input: { ...target, id: item.id, allow } });
    setWaiting(false);
    if (result._tag === "Failure") {
      setError(true);
      return;
    }
    setRequests((current) => current.filter((entry) => entry.id !== item.id));
    onDecision?.();
  }
  return (
    <div data-guide-approval="" role="status">
      <span>{gt`Allow this conversation to use ${{ tool: request.tool }} once?`}</span>
      {canAnswer ? (
        <>
          <button type="button" disabled={waiting} onClick={() => void decide(request, false)}>
            {gt`Deny`}
          </button>
          <button type="button" disabled={waiting} onClick={() => void decide(request, true)}>
            {gt`Allow once`}
          </button>
        </>
      ) : (
        <span>{gt`Only someone with permission to run agents can answer.`}</span>
      )}
      {error ? <span>{gt`Couldn’t answer. Check the request and try again.`}</span> : null}
    </div>
  );
}
