import { useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { SideThreadOpenIntent } from "@t3tools/client-runtime/side-thread";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { threadContextRecord } from "@t3tools/shared/composerContextReferences";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useRightPanelStore } from "../../rightPanelStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useQuietThreadShell } from "../../state/entities";
import { readEnvironmentScope } from "../../state/session";
import { toastManager } from "../ui/toast";
import type { AgentActions, AgentRun } from "./AgentRuns";
import { useAgentFamily } from "./useAgentFamily";
import { useSideChat } from "./useSideChat";

const lastRunAtom = Atom.family((_main: string) =>
  Atom.make<string | null>(null).pipe(Atom.setIdleTTL("30 minutes")),
);

export function useAgentNavigation(input: {
  readonly current: ScopedThreadRef | null;
  readonly parent: ScopedThreadRef | null;
  readonly sheet: boolean;
  readonly sideChats: boolean;
  readonly onOpen: (
    threadId: ThreadId,
    environmentId: EnvironmentId,
    intent?: SideThreadOpenIntent,
  ) => void;
  readonly onFocus: () => void;
}): AgentActions | null {
  const gt = useGT();
  const router = useRouter();
  const family = useAgentFamily(input.current, input.parent);
  const selected = family?.selected;
  const main = family?.main;
  const last = lastRunAtom(main ? scopedThreadKey(main) : "");
  const lastVisitedId = useAtomValue(last);
  const parent = useQuietThreadShell(selected && main ? main : null);
  const child = useQuietThreadShell(selected?.ref ?? null);
  // Side chats inherit the main checkout. A different worktree needs its own panel and terminal.
  const beside =
    !!parent &&
    !!child &&
    child.environmentId === parent.environmentId &&
    child.projectId === parent.projectId &&
    child.worktreePath === parent.worktreePath;
  const about =
    selected?.ref &&
    parent &&
    main &&
    input.sideChats &&
    parent.lineage.relationshipToParent !== "subagent" &&
    !parent.lineage.sideChat &&
    !parent.delegatedFrom &&
    parent.environmentId === selected.ref.environmentId
      ? { ref: selected.ref, title: selected.title, beside }
      : undefined;
  const question = useSideChat({
    threadRef: about && main ? main : null,
    aboutRun: about,
    readSettings: () => ({
      runtimeMode: parent!.runtimeMode,
      modelSelection: parent!.modelSelection,
    }),
    onError: (title) => toastManager.add({ type: "error", title }),
  });
  const openMain = () => {
    if (!main) return;
    if (selected) {
      appAtomRegistry.set(last, selected.agent.id);
      input.onOpen(main.threadId, main.environmentId);
    } else input.onFocus();
  };
  const inspect = () => {
    if (!selected?.ref) return;
    const panels = useRightPanelStore.getState();
    panels.setMaximized(selected.ref, false);
    panels.open(selected.ref, "agent-run");
  };
  const follow = (requested: AgentRun, writing: boolean) => {
    const run = family?.runs.find(
      (candidate) =>
        candidate.agent.id === requested.agent.id &&
        candidate.ref?.threadId === requested.ref?.threadId &&
        candidate.ref?.environmentId === requested.ref?.environmentId,
    );
    if (!main || !run?.ref) return;
    appAtomRegistry.set(last, run.agent.id);
    if (writing && run.agent.origin === "provider_native") {
      if (!readEnvironmentScope(main.environmentId, AuthOrchestrationOperateScope)) return;
      useComposerDraftStore
        .getState()
        .addThreadContexts(main, [threadContextRecord(run.ref, run.title)], {
          insertAtCaret: false,
        });
      toastManager.add({
        type: "info",
        title: gt`Run added to the main draft. Ask the parent agent here.`,
      });
      openMain();
      return;
    }
    const panels = useRightPanelStore.getState();
    panels.setMaximized(run.ref, false);
    if (!input.sheet && !writing) panels.open(run.ref, "agent-run");
    if (input.sheet) panels.close(run.ref);
    input.onOpen(run.ref.threadId, run.ref.environmentId, "main");
  };
  const onMain = useStableCallback(openMain);
  const onInspect = useStableCallback(inspect);
  const onFollow = useStableCallback((run: AgentRun) => follow(run, false));
  const onFollowUp = useStableCallback((run: AgentRun) => follow(run, true));
  const onSideQuestion = useStableCallback(async () => {
    if (!main || !readEnvironmentScope(main.environmentId, AuthOrchestrationOperateScope)) return;
    if (!about) return;
    const location = router.latestLocation;
    const opened = await question.open();
    if (opened && !beside && location === router.latestLocation) openMain();
  });
  if (!family) return null;
  return {
    ...family,
    lastVisitedId,
    onMain,
    onInspect,
    onFollow,
    onFollowUp,
    onSideQuestion: about ? onSideQuestion : null,
  };
}
