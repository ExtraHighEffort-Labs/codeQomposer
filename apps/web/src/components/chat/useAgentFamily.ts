import { useAtomValue } from "@effect/atom-react";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { threadDisplayTitle } from "@t3tools/shared/localNaming";
import { Atom } from "effect/reactivity";
import * as Data from "effect/Data";
import { useEffect } from "react";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
} from "../../providerInstances";

import { providersIgnoringCheckedAtAtom, serverEnvironment } from "../../state/server";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadFamilies,
} from "../../state/threads";
import type { AgentFamily } from "./AgentRuns";
import { deriveAgentFamily } from "./agentFamily.logic";

class FamilyKey extends Data.Class<{ currentKey: string | null; parentKey: string | null }> {}
const hasChildren = Atom.family((key: string | null) =>
  Atom.make((get) => {
    if (!key) return false;
    const main = parseThreadKey(key);
    return (
      get(environmentThreadDetails.quietThreadAtom(main))?.projection.subagents.some(
        (agent) => agent.childThreadId && !agent.workflow,
      ) ?? false
    );
  }),
);
const familyAtom = Atom.family(({ currentKey, parentKey }: FamilyKey) => {
  return Atom.make((get): AgentFamily | null => {
    if (!currentKey) return null;
    const main = parseThreadKey(parentKey ?? currentKey);
    const following = parentKey ? parseThreadKey(currentKey) : null;
    const projection = get(environmentThreadDetails.quietThreadAtom(main))?.projection;
    if (!projection?.subagents.length) return null;
    const shell = (ref: ScopedThreadRef) => get(environmentThreadShells.quietThreadShellAtom(ref));
    const parent = shell(main);
    if (!parent || parent.archivedAt !== null || parent.deletedAt !== null) return null;
    const entries = deriveProviderInstanceEntries(
      get(providersIgnoringCheckedAtAtom(main.environmentId)),
    );
    const settings = get(serverEnvironment.settingsValueAtom(main.environmentId));
    const configured = settings
      ? applyProviderInstanceSettings(entries, settings, parent.projectId)
      : entries;
    return deriveAgentFamily({
      main,
      mainTitle: threadDisplayTitle(parent.source),
      following,
      projection,
      shell,
      hidden: get(environmentThreadShells.hiddenThreadKeysAtom),
      provider: (id, ref) => {
        const providers =
          ref && ref.environmentId !== main.environmentId
            ? deriveProviderInstanceEntries(get(providersIgnoringCheckedAtAtom(ref.environmentId)))
            : configured;
        return providers.find((entry) => entry.instanceId === id)?.displayName ?? id;
      },
      question: (ref) => {
        const id = shell(ref)?.source.pendingRuntimeRequest?.id;
        return (
          get(environmentThreadDetails.pendingRequestsAtom(ref))?.userInputs.find(
            (request) => request.requestId === id,
          )?.questions[0]?.question ?? null
        );
      },
    });
  });
});

export function useAgentFamily(
  current: ScopedThreadRef | null,
  parent: ScopedThreadRef | null,
): AgentFamily | null {
  const currentKey = current && threadKey(current);
  const parentKey = parent && threadKey(parent);
  const mainKey = currentKey && (parentKey ?? currentKey);
  const loadChildren = useAtomValue(hasChildren(mainKey));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the shell omits idle children, so hold their shared family read while this group is on screen
  useEffect(() => {
    if (!mainKey || !loadChildren) return;
    const main = parseThreadKey(mainKey);
    return threadFamilies.mount(appAtomRegistry, main.environmentId, main.threadId);
  }, [mainKey, loadChildren]);
  return useAtomValue(familyAtom(new FamilyKey({ currentKey, parentKey })));
}
