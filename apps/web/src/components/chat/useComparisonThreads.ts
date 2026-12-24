import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { useAnyEnvironmentHiding, useQuietThreadShells } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { comparisonThreads, type Comparison } from "./modelComparison.logic";

type Members = readonly (readonly [EnvironmentId, readonly ThreadId[]])[];

const memberTitles = Atom.family((key: string) =>
  Atom.make((get) => {
    const titles = new Map<string, string>();
    for (const [environmentId, threadIds] of JSON.parse(key) as Members) {
      const found = AsyncResult.value(
        get(orchestrationEnvironment.threadTitles({ environmentId, input: { threadIds } })),
      );
      for (const [id, title] of Object.entries(Option.getOrElse(found, () => ({}))))
        titles.set(scopedThreadKey(scopeThreadRef(environmentId, ThreadId.make(id))), title);
    }
    return titles;
  }),
);

/** Live conversations plus saved members the shell leaves out: archived or settled long ago. */
export function useComparisonThreads(groups: readonly Comparison[]) {
  const shells = useQuietThreadShells();
  // Titles carry no tags, so while tags hide conversations an unlisted one may be hidden.
  const hiding = useAnyEnvironmentHiding();
  const members = new Map<EnvironmentId, Set<ThreadId>>();
  for (const { environmentId, runs } of hiding ? [] : groups) {
    const ids = members.get(environmentId) ?? new Set();
    for (const run of runs) ids.add(run.threadId);
    members.set(environmentId, ids);
  }
  const key = JSON.stringify(Array.from(members, ([id, ids]) => [id, [...ids]]));
  return comparisonThreads(groups, shells, useAtomValue(memberTitles(key)));
}
