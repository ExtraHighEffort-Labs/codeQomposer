import type { ScopedThreadRef } from "@t3tools/contracts";
import { useRightPanelStore } from "../../rightPanelStore";

export function openTickets(thread: ScopedThreadRef, view: "tickets" | "spec") {
  useRightPanelStore.getState().open(thread, view);
}
