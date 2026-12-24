import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type {
  ModelSelection,
  ScopedThreadRef,
  ThreadId,
  OrchestrationV2ThreadProjection,
  ToolGuideServer,
  ToolGuideTool,
  ToolGuideRule,
  ToolGuideTestResult,
} from "@t3tools/contracts";
import { createContext, useContext } from "react";
export type GuideTab = "tools" | "activity" | "artifacts" | "handoffs";
export interface GuideActivity {
  readonly id: string;
  readonly kind: "tool" | "setting" | "message";
  readonly at: string;
  readonly title: string;
  readonly detail: string;
  readonly status: "working" | "succeeded" | "failed" | "info";
  readonly server: string | null;
  readonly tool: string | null;
  readonly durationMs: number | null;
  readonly request: string | null;
  readonly result: string | null;
  readonly permission: string | null;
  readonly runId: string | null;
}
export interface GuideArtifact {
  readonly originalId?: string;
  readonly id: string;
  readonly group: string;
  readonly version: number;
  readonly title: string;
  readonly kind: "preview" | "image" | "note";
  readonly mime: string;
  readonly at: string;
  readonly author: string;
  readonly runId: string | null;
  readonly attachmentId: string | null;
  readonly previewId: string | null;
  readonly text: string | null;
  readonly bytes: number | null;
}
export interface GuideRecipient {
  readonly id: string;
  readonly name: string;
  readonly model: ModelSelection;
}
export interface GuideDraft {
  readonly id: string;
  readonly at: string;
  readonly recipientId: string;
  readonly instruction: string;
  readonly artifactId: string | null;
  readonly activityId: string | null;
  readonly excerpt: string;
  readonly includeArtifact: boolean;
  readonly includeExcerpt: boolean;
  readonly sentThreadId: ThreadId | null;
}

export interface GuideView {
  readonly ref: ScopedThreadRef;
  readonly shell: EnvironmentThreadShell;
  readonly thread: OrchestrationV2ThreadProjection | null;
  readonly project: string;
  readonly repo: string;
  readonly machine: string;
  readonly agent: string;
  readonly tab: GuideTab;
  readonly openChat: (threadId?: ThreadId) => void;
  readonly showDetail: () => void;
  readonly openTab: (tab: GuideTab, item?: string) => void;
  readonly error: string | null;
  readonly loading: boolean;
  readonly refresh: () => void;
  readonly servers: readonly ToolGuideServer[];
  readonly server: ToolGuideServer | null;
  readonly tool: ToolGuideTool | null;
  readonly selectServer: (id: string, tool?: string) => void;
  readonly configure: boolean;
  readonly setConfigure: (v: boolean) => void;
  readonly changes: ReadonlyMap<string, ToolGuideRule>;
  readonly setRule: (tool: string, rule: ToolGuideRule) => void;
  readonly canApply: boolean;
  readonly canTest: boolean;
  readonly testResult: ToolGuideTestResult | null;
  readonly test: () => void;
  readonly apply: () => void;
  readonly busy: boolean;
  readonly activities: readonly GuideActivity[];
  readonly activity: GuideActivity | null;
  readonly selectActivity: (id: string) => void;
  readonly artifacts: readonly GuideArtifact[];
  readonly artifact: GuideArtifact | null;
  readonly selectArtifact: (id: string) => void;
  readonly restoreArtifact: (item: GuideArtifact) => void;
  readonly drafts: readonly GuideDraft[];
  readonly draft: GuideDraft | null;
  readonly recipients: readonly GuideRecipient[];
  readonly selectDraft: (id: string) => void;
  readonly createDraft: (artifactId?: string, activityId?: string) => void;
  readonly updateDraft: (draft: GuideDraft) => void;
  readonly discardDraft: () => void;
  readonly saveDraft: () => void;
  readonly sendDraft: () => void;
  readonly canSend: boolean;
  readonly draftDirty: boolean;
}
export const ToolGuideContext = createContext<GuideView | null>(null);
export function useToolGuide(): GuideView {
  const view = useContext(ToolGuideContext);
  if (!view) throw new Error("Missing ToolGuideContext");
  return view;
}
