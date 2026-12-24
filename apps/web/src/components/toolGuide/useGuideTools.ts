import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  ToolGuideRule,
  ToolGuideSnapshot,
  ToolGuideTarget,
  ToolGuideTestResult,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { useStableCallback } from "../../hooks/useStableCallback";
import { announce } from "../../lib/announce";
import { toolGuideEnvironment } from "../../state/toolGuide";
import { useAtomCommand } from "../../state/use-atom-command";

interface Session {
  readonly serverId: string;
  readonly revision: string;
  readonly changes: ReadonlyMap<string, ToolGuideRule>;
}
function failureText(reason: unknown, fallback: string) {
  return reason &&
    typeof reason === "object" &&
    "detail" in reason &&
    typeof reason.detail === "string"
    ? reason.detail
    : fallback;
}
export function useGuideTools(
  environmentId: EnvironmentId,
  target: ToolGuideTarget,
  runStatus: string | undefined,
) {
  const gt = useGT();
  const [snapshot, setSnapshot] = useState<ToolGuideSnapshot | null>(null);
  const [selection, setSelection] = useState<{ id: string; tool?: string | undefined } | null>(
    null,
  );
  const [editing, setEditing] = useState<Session | null>(null);
  const [result, setResult] = useState<{ serverId: string; value: ToolGuideTestResult } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const writing = useRef(false);
  const list = useAtomCommand(toolGuideEnvironment.list, { reportFailure: false });
  const runTest = useAtomCommand(toolGuideEnvironment.test, { reportFailure: false });
  const applyChanges = useAtomCommand(toolGuideEnvironment.apply, { reportFailure: false });
  const canRead = useAtomValue(toolGuideEnvironment.list.permissionAtom(environmentId));
  const canApply = useAtomValue(toolGuideEnvironment.apply.permissionAtom(environmentId));
  const canTest = useAtomValue(toolGuideEnvironment.test.permissionAtom(environmentId));
  const servers = canRead ? (snapshot?.servers ?? []) : [];
  const server = servers.find((s) => s.id === selection?.id) ?? servers[0] ?? null;
  const tool = server?.tools.find((t) => t.name === selection?.tool) ?? server?.tools[0] ?? null;
  const session = editing && editing.serverId === server?.id ? editing : null;
  const refresh = useStableCallback(async () => {
    if (!canRead || writing.current) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    const response = await list({ environmentId, input: target }, { signal: controller.signal });
    if (controller.signal.aborted) return;
    setLoading(false);
    if (response._tag === "Failure") {
      setError(
        failureText(
          squashAtomCommandFailure(response),
          gt`Couldn’t load the tools on this machine. Check your connection or update the server.`,
        ),
      );
      return;
    }
    setSnapshot(response.value);
    setError(null);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Re-read provider inventory after the active run changes or the app regains focus.
  useEffect(() => {
    if (!canRead) return;
    if (runStatus !== "preparing" && runStatus !== "starting") void refresh();
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      request.current?.abort();
      window.removeEventListener("focus", onFocus);
    };
  }, [canRead, runStatus, refresh]);

  function selectServer(id: string, name?: string) {
    if (busy) return;
    if (editing && editing.serverId !== id) {
      if (editing.changes.size) {
        setError(gt`Apply or cancel your changes before switching servers.`);
        return;
      }
      setEditing({ serverId: id, revision: snapshot?.revision ?? "", changes: new Map() });
    }
    setSelection({ id, tool: name });
    setError(null);
  }
  function setConfigure(enabled: boolean) {
    if (busy) return;
    setEditing(
      enabled && server && snapshot
        ? { serverId: server.id, revision: snapshot.revision, changes: new Map() }
        : null,
    );
    setError(null);
  }
  function setRule(name: string, rule: ToolGuideRule) {
    const entry = server?.tools.find((item) => item.name === name);
    if (!server?.managed || !canApply || !session || !entry || busy) return;
    const changes = new Map(session.changes);
    if (entry.rule === rule) changes.delete(name);
    else changes.set(name, rule);
    setEditing({
      ...session,
      changes,
      revision: session.changes.size ? session.revision : (snapshot?.revision ?? session.revision),
    });
  }
  async function test() {
    if (!server || !canTest || writing.current) return;
    writing.current = true;
    setBusy(true);
    setError(null);
    const response = await runTest({ environmentId, input: { ...target, serverId: server.id } });
    writing.current = false;
    setBusy(false);
    if (response._tag === "Failure") {
      setResult(null);
      setError(failureText(squashAtomCommandFailure(response), gt`Couldn’t test the connection.`));
      return;
    }
    setResult({ serverId: server.id, value: response.value });
    void refresh();
  }
  async function apply() {
    if (!server?.managed || !session?.changes.size || !canApply || writing.current) return;
    const changes = Array.from(session.changes, ([name, rule]) => ({ tool: name, rule }));
    writing.current = true;
    request.current?.abort();
    setLoading(false);
    setBusy(true);
    setError(null);
    const response = await applyChanges({
      environmentId,
      input: { ...target, serverId: session.serverId, revision: session.revision, changes },
    });
    writing.current = false;
    setBusy(false);
    if (response._tag === "Failure") {
      setError(
        failureText(
          squashAtomCommandFailure(response),
          gt`Couldn’t apply the project rules. Refresh and review them again.`,
        ),
      );
      return;
    }
    setSnapshot(response.value);
    setEditing(null);
    announce(gt`Tool rules updated for this project.`, "tool-guide");
  }
  return {
    refresh,
    loading: loading && !snapshot,
    toolsError: canRead ? error : gt`You don’t have access to tools in this environment.`,
    clearToolsError: () => setError(null),
    busy,
    servers,
    server,
    tool,
    selectServer,
    configure: !!session,
    setConfigure,
    setRule,
    changes: session?.changes ?? new Map<string, ToolGuideRule>(),
    canApply,
    canTest,
    testResult: result?.serverId === server?.id ? (result?.value ?? null) : null,
    test,
    apply,
    events: canRead ? (snapshot?.events ?? []) : [],
    initial: canRead ? (snapshot?.pending ?? []) : [],
  };
}
