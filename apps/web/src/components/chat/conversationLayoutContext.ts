import { createContext } from "react";

export const ConversationLayoutContext = createContext(false);

export const ConversationPreviewContext = createContext<(() => void) | null>(null);
