import { createContext, use } from "react";
import type { FeedbackReceipt } from "./feedbackTypes";

export const FeedbackReceipts = createContext<readonly FeedbackReceipt[]>([]);

export function useFeedbackReceipts() {
  return use(FeedbackReceipts);
}
