import { createHeadroomAtoms } from "@t3tools/client-runtime/state/headroom";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";
import { getDocumentActivity, subscribeDocumentActivity } from "../lib/documentActivity";
import { appAtomRegistry, subscribeAtomChanges } from "../rpc/atomRegistry";
import { activeProjectRefAtom } from "./activeProject";
import { environmentPresentations } from "./presentation";
import { environmentProjects } from "./projects";
import { serverEnvironment } from "./server";

export const headroomEnvironment = createHeadroomAtoms(connectionAtomRuntime, {
  activeProjectRefAtom,
  connectionPhaseAtom: environmentPresentations.connectionPhaseAtom,
  configValueAtom: serverEnvironment.configValueAtom,
  environmentProjectRefsAtom: environmentProjects.environmentProjectRefsAtom,
});

/**
 * Tells the server which project the user is looking at. The last focus wins there, so returning to
 * this window sends it again: another device may have claimed it meanwhile.
 */
export function startHeadroomFocus(): () => void {
  const send = () => {
    const activity = getDocumentActivity();
    if (!activity.visible || !activity.focused) return;
    const project = appAtomRegistry.get(headroomEnvironment.focusProjectAtom);
    if (project === null) return;
    const { environmentId, projectId } = project;
    void runAtomCommand(
      appAtomRegistry,
      headroomEnvironment.focus,
      { environmentId, input: { projectId } },
      { label: "headroom focus", reportFailure: false, reportDefect: false },
    );
  };
  const stops = [
    subscribeAtomChanges(headroomEnvironment.focusProjectAtom, send),
    subscribeDocumentActivity(send),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}
