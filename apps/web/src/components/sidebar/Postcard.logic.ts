import type { Project } from "@t3tools/contracts";

type Illustrated = Pick<Project, "illustration">;
export function groupPostcard(
  group: Illustrated & { readonly memberProjects: readonly Illustrated[] },
) {
  if (group.illustration) return group.illustration.artwork;
  return (
    group.memberProjects.find((member) => member.illustration?.artwork)?.illustration?.artwork ??
    null
  );
}

const SCENES = ["shop", "glasshouse", "pottery", "fjord"] as const;

/** Only the key counts, so a project keeps its scene while the list around it changes. */
export function postcardScene(projectKey: string) {
  let seed = 0x811c9dc5;
  for (let index = 0; index < projectKey.length; index++) {
    seed = Math.imul(seed ^ projectKey.charCodeAt(index), 0x01000193);
  }
  return SCENES[(seed >>> 0) % SCENES.length]!;
}
