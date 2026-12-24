export type PocketLayout = "phone" | "tablet" | "desktop";
export type PocketTool = "preview" | "files" | "changes" | "terminal";
export type PocketView = "home" | "chats" | "inbox" | "chat" | "workspace";
export interface PocketFile {
  readonly path: string;
  readonly added: number | null;
  readonly removed: number | null;
  readonly line: number | null;
}
export interface PocketLine {
  readonly number: number | null;
  readonly kind: "add" | "remove" | "context";
  readonly text: string;
}
export interface PocketFacts {
  readonly messages: readonly {
    id: string;
    role: "user" | "assistant";
    text: string;
    atMs: number | null;
  }[];
  readonly checks: { passed: number; total: number; detail: string | null } | null;
  readonly decision: {
    command: string;
    atMs: number | null;
    approved: boolean;
    once: boolean;
  } | null;
  readonly files: readonly PocketFile[];
  readonly path: string | null;
  readonly line: number | null;
  readonly lines: readonly PocketLine[];
  readonly loading: boolean;
  readonly error: string | null;
}
