import type {
  DesignSnapshot,
  DesignState,
  RunId,
  ScopedThreadRef,
  ThreadDesign,
} from "@t3tools/contracts";
import { createContext } from "react";
import { create } from "zustand";

export type DesignMode = ThreadDesign["mode"];

/** One chat's design: its mode, its files' state and what the Design tab shows. */
export interface DesignStudio {
  readonly threadRef: ScopedThreadRef;
  /** False before the first message, when there is no conversation to keep a design in. */
  readonly started: boolean;
  /** False when the Design feature is off and this chat has never used it. */
  readonly available: boolean;
  /** What the next message runs as. */
  readonly mode: DesignMode;
  /** Why Design can't be chosen; null when it can. */
  readonly blocked: string | null;
  /** Why neither mode can be chosen. */
  readonly locked: string | null;
  /**
   * How the picked agent keeps the project unchanged in a Design turn. "enforced": it cannot write
   * there. "checked": its changes are refused when it asks, and the project is compared afterwards.
   */
  readonly protection?: "enforced" | "checked" | null;
  /** False when no folder here has Git, so "checked" has nothing to compare after a turn. */
  readonly comparable?: boolean;
  /** The server's own words on why the picked agent is only checked. */
  readonly protectionDetail?: string | null;
  /** The mode and the design can be seen here, but not changed. */
  readonly viewOnly: "device" | "access" | null;
  /** The executing turn's mode. A question or approval pauses it. */
  readonly running: DesignMode | null;
  /** A Design tool is running, even if the agent opened Design from Code. */
  readonly designing: boolean;
  /** A new implementation must wait for this turn to settle, even while it is paused. */
  readonly turnPending: boolean;
  readonly builtSnapshotId?: string | null;
  /** The latest turn that builds a saved design in the project. */
  readonly build: {
    readonly runId: RunId;
    readonly snapshotId: string;
    /** The turn now running is this build, not a later message. */
    readonly running: boolean;
    readonly finished: boolean;
    /** It failed or was stopped, and nothing has run since. */
    readonly stopped: boolean;
  } | null;
  readonly setMode: (mode: DesignMode) => void;
  /** Browsing a version leaves the next message in its current mode. */
  readonly open: () => void;
  readonly beginCode: () => {
    readonly switchToCode: () => Promise<boolean>;
    readonly finish: (accepted: boolean) => void;
  } | null;
  readonly startingCode: boolean;
  readonly retryRunId: RunId | null;
  /** Shows the working draft in the Design tab, and switches to Design where that is possible. */
  readonly backToDesign: () => void;
  readonly state: DesignState | null;
  readonly error: string | null;
  readonly refresh: () => void;
  /** The saved version on screen; null shows the working draft. */
  readonly viewing: DesignSnapshot | null;
  /** The draft changed while a saved version was on screen. */
  readonly draftChanged: boolean;
  readonly view: (snapshotId: string | null) => void;
}

/** What the Design tab needs from the chat around it. */
export interface DesignChat {
  readonly maximized: boolean;
  /** An approval or a question waits in the chat, which a maximized tab covers. */
  readonly waiting: boolean;
  /** Why the chat takes no message until something in it is dealt with. */
  readonly needsChat: string | null;
  /** Puts text in the main composer. `send` also sends it, along with anything drafted there. */
  readonly ask: (text: string, send: boolean) => boolean;
  readonly returnToChat: () => void;
  /** Why a design can't be built right now; null when it can. */
  readonly buildBlock: string | null;
  /** Why this chat can't build it from here, where only a teammate can be sent it. */
  readonly buildHereBlock?: string | undefined;
  readonly implement: (
    source: DesignSnapshot | (() => Promise<DesignSnapshot | null>),
  ) => Promise<void>;
  readonly retry: (runId: RunId) => Promise<void>;
  /** Opens Changes, with its commit, push and pull request controls. Null without Git changes. */
  readonly review: (() => void) | null;
}

/** Null where this server or conversation has no Design Mode. */
export const DesignStudioContext = createContext<(DesignStudio & DesignChat) | null>(null);

export interface DesignTimeline {
  readonly threadRef: ScopedThreadRef;
  readonly snapshots: readonly DesignSnapshot[];
  readonly byRun: ReadonlyMap<RunId, readonly DesignSnapshot[]>;
  readonly show: (snapshotId: string) => void;
  /** The design the latest build finished, by its turn. */
  readonly built: ReadonlyMap<RunId, readonly DesignSnapshot[]> | null;
  readonly backToDesign: (() => void) | null;
  readonly review: (() => void) | null;
}

/** Apart from the studio's context, so the conversation renders only for a new version. */
export const DesignTimelineContext = createContext<DesignTimeline | null>(null);
export const DesignRetryRunContext = createContext<RunId | null>(null);

/**
 * A saved version another chat or panel asked to show. Its own chat takes it once the design is
 * loaded, since what the Design tab shows is that chat's state.
 */
export const useDesignViewRequest = create<{
  readonly request: { readonly threadKey: string; readonly snapshotId: string } | null;
}>(() => ({ request: null }));

/** The main chat's studio, for the command palette, which is drawn outside it. */
export const useMainDesignStudio = create<{ readonly studio: DesignStudio | null }>(() => ({
  studio: null,
}));
