import type {
  EnvironmentId,
  VcsListRefsResult,
  VcsRef as ContractVcsRef,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";

export interface VcsRefTarget {
  readonly environmentId: EnvironmentId | null;
  readonly cwd: string | null;
  readonly query?: string | null;
}

export type VcsRef = ContractVcsRef;

function mergeBranchRefPages(pages: ReadonlyArray<VcsListRefsResult>) {
  const refs = new Map<string, VcsRef>();
  for (const page of pages) {
    for (const ref of page.refs) {
      const previous = refs.get(ref.name);
      // Older servers can return both refs for a short name that checks out the local branch.
      if (!ref.isRemote || previous === undefined || previous.isRemote) {
        refs.set(ref.name, ref);
      }
    }
  }
  return [...refs.values()];
}

/** Overlapping pages keep the first position and the latest value for each ref. */
export function mergeVcsRefPages<E>(
  results: ReadonlyArray<AsyncResult.AsyncResult<VcsListRefsResult, E>>,
): VcsListRefsResult | null {
  const pages = results.flatMap((result) => AsyncResult.getOrElse(result, () => null) ?? []);
  const first = pages[0];
  if (first === undefined) return null;
  return {
    refs: mergeBranchRefPages(pages),
    isRepo: first.isRepo,
    hasPrimaryRemote: first.hasPrimaryRemote,
    nextCursor: pages.at(-1)!.nextCursor,
    totalCount: Math.max(...pages.map((page) => page.totalCount)),
  };
}
