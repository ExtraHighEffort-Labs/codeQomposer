import { Dialog } from "@base-ui/react/dialog";
import { createContext } from "react";

export const ConversationNavigatorOpen = createContext(false);

export const conversationNavigator = Dialog.createHandle<HTMLElement>();
export const inbox = Dialog.createHandle<HTMLElement>();

export function openConversationNavigator() {
  conversationNavigator.open(null);
}
