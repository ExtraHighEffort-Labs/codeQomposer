import { deepEqual, useMatches } from "@tanstack/react-router";
import { useState } from "react";

import {
  getAppModalReturnThreadTarget,
  isAppModalPage,
} from "../components/sidebar/mainAppLocation";
import { resolveThreadRouteTarget } from "../threadRoutes";

/** Settings and Usage render over the thread that opened them; that thread stays the shown one. */
export function useShownThreadRouteTarget() {
  // The location can already name the next page while these matches still own the screen.
  const route = useMatches({
    structuralSharing: true,
    select: (matches) => {
      const params: Record<string, string | undefined> = matches.at(-1)?.params ?? {};
      return {
        environmentId: params.environmentId,
        threadId: params.threadId,
        draftId: params.draftId,
        modalOpen: matches.some((match) => isAppModalPage(match.pathname)),
      };
    },
  });
  const { modalOpen } = route;
  const routeTarget = resolveThreadRouteTarget(route);
  const [shownTarget, setShownTarget] = useState(() =>
    modalOpen ? getAppModalReturnThreadTarget() : routeTarget,
  );
  // Returning from a modal to the same thread must keep the sidebar's target reference.
  if (!modalOpen && !deepEqual(shownTarget, routeTarget)) {
    setShownTarget(routeTarget);
  }
  return { shownTarget, modalOpen };
}
