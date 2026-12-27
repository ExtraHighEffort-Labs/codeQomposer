import { createTicketAtoms } from "@t3tools/client-runtime/state/tickets";

import { connectionAtomRuntime } from "../connection/runtime";

export const ticketEnvironment = createTicketAtoms(connectionAtomRuntime);
