import { WS_METHODS } from "@t3tools/contracts";
import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";

export const toolGuideEnvironment = {
  list: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:tool-guide:list",
    tag: WS_METHODS.toolGuideList,
  }),
  apply: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:tool-guide:apply",
    tag: WS_METHODS.toolGuideApply,
  }),
  test: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:tool-guide:test",
    tag: WS_METHODS.toolGuideTest,
  }),
  answer: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:tool-guide:answer",
    tag: WS_METHODS.toolGuideAnswer,
  }),
};
