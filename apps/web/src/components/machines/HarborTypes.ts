import type { AuthSessionId } from "@t3tools/contracts";
import type { MachineWorkspaceProps } from "./types";

export type HarborScreen = "offline" | "routes" | "switch" | "host" | "catchup";

export interface HarborFile {
  readonly path: string;
  readonly line: number | null;
}
export interface HarborRoute {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly note: string;
  readonly tone: "ok" | "pending" | "failed" | "idle";
  readonly latencyMs: number | null;
  readonly usable: boolean;
}
export interface HarborConnection {
  readonly offlineClockMs: number | null;
  readonly routes: readonly HarborRoute[];
  readonly selected: HarborRoute | null;
  readonly select: (id: string) => void;
  readonly useRoute: () => void;
  readonly probe: () => void;
  readonly retry: () => void;
  readonly canRetry: boolean;
  readonly busy: boolean;
  readonly attempt: number | null;
  readonly maxAttempts: number | null;
  readonly retrySeconds: number | null;
  readonly activeLatencyMs: number | null;
  readonly error: string | null;
}
export interface HarborEvidence {
  readonly agent: string;
  readonly activity: string;
  readonly lastFile: HarborFile | null;
  readonly messages: readonly {
    readonly id: string;
    readonly atMs: number;
    readonly text: string;
  }[];
  readonly command: {
    readonly id: string;
    readonly title: string;
    readonly output: string;
    readonly status: string;
    readonly finished: boolean;
    readonly atMs: number | null;
  } | null;
  readonly approval: {
    readonly id: string;
    readonly title: string;
    readonly detail: string;
    readonly atMs: number | null;
    readonly canDecide: boolean;
  } | null;
  readonly decide: (id: string, allow: boolean) => void;
  readonly deciding: boolean;
  readonly error: string | null;
  readonly loaded: boolean;
}
export interface HarborProps extends MachineWorkspaceProps {
  readonly screen: HarborScreen;
  readonly viewer: string;
  readonly hasTimeline: boolean;
  readonly destination: { readonly id: AuthSessionId; readonly label: string } | null;
  readonly connection: HarborConnection;
  readonly evidence: HarborEvidence;
  readonly sinceMs: number;
  readonly lostAtMs: number | null;
  readonly lastSeenMs: number | null;
  readonly receipt: string | null;
  readonly file: HarborFile | null;
  readonly onFile: (file: HarborFile) => void;
  readonly previewTabId: string | null;
  readonly previewName: string | null;
  readonly savedPreviewOnly: boolean;
  readonly previewSrc: string | null;
  readonly draft: string;
  readonly onDraft: (text: string) => void;
  readonly onSend: () => void;
  readonly reviewInChat: boolean;
  readonly canEdit: boolean;
  readonly includeDraft: boolean;
  readonly canIncludeDraft: boolean;
  readonly onIncludeDraft: (value: boolean) => void;
  readonly onTransfer: () => void;
  readonly canTransfer: boolean;
  readonly transferring: boolean;
  readonly transferError: string | null;
  readonly onCancel: () => void;
  readonly onChooseViewer: () => void;
  readonly onScreen: (screen: HarborScreen) => void;
}
