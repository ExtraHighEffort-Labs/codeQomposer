import { createFileRoute } from "@tanstack/react-router";

import { ProjectOverviewPage } from "../components/project/ProjectOverviewPage";
import { projectKeyFromPath } from "../sidebarProjectGrouping";

export const Route = createFileRoute("/_chat/projects/$projectKey")({
  component: ProjectOverviewRoute,
});

function ProjectOverviewRoute() {
  const { projectKey } = Route.useParams();
  return <ProjectOverviewPage projectKey={projectKeyFromPath(projectKey)} />;
}
