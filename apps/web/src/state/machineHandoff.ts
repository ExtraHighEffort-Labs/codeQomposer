import { createMachineHandoffEnvironment } from "@t3tools/client-runtime/state/machine-handoff";
import { connectionAtomRuntime } from "../connection/runtime";

export const machineHandoffEnvironment = createMachineHandoffEnvironment(connectionAtomRuntime);
