import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ArchivedSnapshotEntry } from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId } from "@t3tools/contracts";
import { searchWords } from "@t3tools/shared/searchRanking";
import { normalizeSearchText } from "../../lib/utils";

export function archivedConversationRows({
  snapshots,
  scopedProjectKeys,
  projectNames,
  environments,
  query,
}: {
  snapshots: readonly ArchivedSnapshotEntry[];
  scopedProjectKeys: ReadonlySet<string> | null;
  projectNames: ReadonlyMap<string, string>;
  environments: ReadonlyMap<EnvironmentId, string>;
  query: string;
}) {
  const terms = searchWords(query);
  const rows = snapshots.flatMap(({ environmentId, snapshot }) => {
    const projects = new Map(
      snapshot.projects.map((project) => [project.id, { ...project, environmentId }] as const),
    );
    const environment = environments.get(environmentId) ?? environmentId;
    return snapshot.threads.flatMap((thread) => {
      const projectKey = `${environmentId}:${thread.projectId}`;
      if (scopedProjectKeys && !scopedProjectKeys.has(projectKey)) return [];
      const project = projects.get(thread.projectId);
      const name = projectNames.get(projectKey) ?? project?.title;
      if (terms.length) {
        const text = normalizeSearchText(
          [thread.title, name, environment, thread.branch, thread.latestVisibleMessage?.text].join(
            " ",
          ),
        );
        if (!terms.every((word) => text.includes(word))) return [];
      }
      const ref = scopeThreadRef(environmentId, thread.id);
      return [
        {
          ref,
          key: scopedThreadKey(ref),
          thread,
          project,
          name,
          environment,
          date: thread.archivedAt ?? thread.createdAt,
        },
      ];
    });
  });
  return rows.sort(
    (a, b) => b.date.epochMilliseconds - a.date.epochMilliseconds || a.key.localeCompare(b.key),
  );
}

/** The Archived number: the server's total until the drawer reads rows, then only a whole list. */
export function archiveDrawerCount(input: {
  online: boolean;
  requested: boolean;
  complete: boolean;
  listed: number;
  total: number | null;
}): number | null {
  if (!input.online) return null;
  if (!input.requested) return input.total;
  return input.complete ? input.listed : null;
}
