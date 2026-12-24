import { createContext } from "react";
import type { PreviewVersion, ScopedThreadRef, MessageId, RunId } from "@t3tools/contracts";
import type { indexPreviewVersions } from "./previewVersionIndex";

export type TimelineJump =
  | PreviewVersion
  | { id: string; runId: RunId; assistantMessageId: MessageId | null };

export interface Versions extends ReturnType<typeof indexPreviewVersions> {
  threadRef: ScopedThreadRef;
  assetOrigin: string | null;
  selected: PreviewVersion | null;
  history: { siteKey: string; surfaceId: string | null; backToChat: () => void } | null;
  comparing: boolean;
  jump: TimelineJump | null;
  setJump: (version: TimelineJump | null) => void;
  showHistory: (version: PreviewVersion | null) => void;
  showVersion: (version: PreviewVersion, action?: "compare" | "separate" | "live") => void;
  comparePair: (before: PreviewVersion, after: PreviewVersion) => void;
  loading: boolean;
  error: string | null;
  refresh: () => void;
}

export const PreviewVersionsContext = createContext<Versions | null>(null);
