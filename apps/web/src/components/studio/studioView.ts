import * as Schema from "effect/Schema";

import { useLocalStorage } from "~/hooks/useLocalStorage";

export type StudioView = "room" | "overview";

export const STUDIO_VIEW_STORAGE_KEY = "t3code:studio-view:v1";
const StudioViews = Schema.Record(Schema.String, Schema.Literals(["room", "overview"]));
const NO_CHOICES: typeof StudioViews.Type = {};

/** What a project's page shows, by the key its sidebar folder has. The Room until someone chooses. */
export function useStudioView(projectKey: string): [StudioView, (view: StudioView) => void] {
  const [views, setViews] = useLocalStorage(STUDIO_VIEW_STORAGE_KEY, NO_CHOICES, StudioViews);
  return [
    Object.hasOwn(views, projectKey) ? views[projectKey]! : "room",
    (view) => setViews((current) => ({ ...current, [projectKey]: view })),
  ];
}
