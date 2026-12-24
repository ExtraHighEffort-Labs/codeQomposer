import { createModelComparisonEnvironment } from "@t3tools/client-runtime/state/vcs";
import { connectionAtomRuntime } from "../connection/runtime";

export const modelComparisonEnvironment = createModelComparisonEnvironment(connectionAtomRuntime);
