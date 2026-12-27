import { createProjectToolsAtoms } from "@t3tools/client-runtime/state/project-tools";

import { connectionAtomRuntime } from "../connection/runtime";

export const projectToolsEnvironment = createProjectToolsAtoms(connectionAtomRuntime);
