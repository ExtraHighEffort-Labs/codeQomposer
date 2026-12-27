import { isPickableProjectMember } from "@t3tools/client-runtime/state/project-grouping";
import { useGT } from "gt-react";
import { lazy, Suspense } from "react";
import type { SidebarProjectGroupMember } from "../../sidebarProjectGrouping";

const AgentSetup = lazy(async () => ({
  default: (await import("./ProjectAgentSetup")).ProjectAgentSetup,
}));
const Production = lazy(async () => ({
  default: (await import("./ProjectProduction")).ProjectProduction,
}));
const Releases = lazy(async () => ({
  default: (await import("./ProjectReleases")).ProjectReleases,
}));

export type ProjectToolSection = "agent-setup" | "production" | "releases";

export function projectToolSection(hash: string): ProjectToolSection | undefined {
  return hash === "agent-setup" || hash === "production" || hash === "releases" ? hash : undefined;
}

export function ProjectTools({
  project,
  section,
  settingsKey,
  worktree,
  canRead,
  canReadFiles,
}: {
  project: SidebarProjectGroupMember;
  section: ProjectToolSection;
  settingsKey: string;
  worktree: boolean;
  canRead: boolean;
  canReadFiles: boolean;
}) {
  const gt = useGT();
  if (!isPickableProjectMember(project) || !canRead) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {canRead
          ? gt`Choose an active checkout to use project tools.`
          : gt`You need permission to read this project.`}
      </p>
    );
  }
  if (section === "agent-setup" && !canReadFiles) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {gt`Agent Setup needs permission to read files on this machine.`}
      </p>
    );
  }
  return (
    <div className="min-w-0">
      {worktree && (
        <p className="mb-4 text-sm wrap-anywhere text-muted-foreground">
          {gt`Project tools use the main checkout`} · <bdi dir="ltr">{project.workspaceRoot}</bdi>
        </p>
      )}
      <Suspense key={section} fallback={<p role="status">{gt`Loading project tools…`}</p>}>
        {section === "agent-setup" ? (
          <AgentSetup project={project} settingsKey={settingsKey} />
        ) : section === "production" ? (
          <Production project={project} />
        ) : (
          <Releases project={project} />
        )}
      </Suspense>
    </div>
  );
}
