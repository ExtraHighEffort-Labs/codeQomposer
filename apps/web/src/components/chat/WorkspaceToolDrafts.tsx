import { createContext, useContext, useState, type ReactNode } from "react";

type Reply = { body: string; pending: boolean };

function useLocalDrafts() {
  const [dialogCommitMessage, setDialogCommitMessage] = useState("");
  const [excludedFiles, setExcludedFiles] = useState<ReadonlySet<string>>(new Set());
  const [replies, setReplies] = useState<ReadonlyMap<string, Reply>>(new Map());
  const writeReply = (key: string, value: Reply | null) =>
    setReplies((previous) => {
      const next = new Map(previous);
      if (value) next.set(key, value);
      else next.delete(key);
      return next;
    });
  return {
    dialogCommitMessage,
    setDialogCommitMessage,
    excludedFiles,
    setExcludedFiles,
    replies,
    writeReply,
  };
}

const Drafts = createContext<ReturnType<typeof useLocalDrafts> | null>(null);

// Tool panes unmount on every switch. Keep only draft text and selection in the current panel.
export function WorkspaceToolDrafts({ children }: { children: ReactNode }) {
  const value = useLocalDrafts();
  return <Drafts value={value}>{children}</Drafts>;
}

export function useWorkspaceToolDrafts(enabled = true) {
  const local = useLocalDrafts();
  const shared = useContext(Drafts);
  return enabled && shared ? shared : local;
}
