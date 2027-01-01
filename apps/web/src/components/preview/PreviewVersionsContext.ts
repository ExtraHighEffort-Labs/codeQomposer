import { createContext } from "react";
import type { PreviewVersion, ScopedThreadRef, MessageId, RunId } from "@t3tools/contracts";
import type { DesignReference } from "./designReference.logic";
import type { indexPreviewVersions } from "./previewVersionIndex";

export type TimelineJump =
  | PreviewVersion
  | { id: string; runId: RunId; assistantMessageId: MessageId | null };

/** A saved version of a page, or a tab whose page is not saved yet. */
export type ComparedPage = PreviewVersion | { readonly tabId: string; readonly id?: undefined };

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
  /** The design being built in the project, which Preview can be compared with. */
  design?: DesignReference | null;
  /**
   * Compares a design with a page of the app: the one a saved version shows, or the one on screen in
   * a tab, which is saved first. Without either, the page saved last.
   */
  compareDesign?: (snapshotId: string, page?: ComparedPage) => void;
  /** Leaves any comparison, for something else opened outside it. */
  endCompare?: () => void;
  loading: boolean;
  error: string | null;
  refresh: () => void;
}

export const PreviewVersionsContext = createContext<Versions | null>(null);
