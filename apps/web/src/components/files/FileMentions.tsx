import { T } from "gt-react";
import { FileCode2Icon } from "lucide-react";

import type { ScopedThreadRef } from "@t3tools/contracts";
import { useQuietThreadProjection } from "~/state/entities";
import { useRightPanelStore } from "~/rightPanelStore";
import { recentFileMentions } from "./FileMentions.logic";

export function FileMentions({
  threadRef,
  cwd,
  selectedPath,
}: {
  threadRef: ScopedThreadRef;
  cwd: string;
  selectedPath: string | null;
}) {
  const messages = useQuietThreadProjection(threadRef)?.projection.messages;
  const mentions = recentFileMentions(messages ?? [], cwd);
  if (!mentions.length) return null;
  return (
    <section
      data-file-mentions
      className="max-h-[32%] shrink-0 overflow-auto border-t border-border/60 p-2 text-xs"
    >
      <h3 className="mb-1 px-1 font-mono text-2xs tracking-widest text-muted-foreground uppercase">
        <T>Mentioned in chat</T>
      </h3>
      {mentions.map(({ path, line }) => (
        <button
          key={path}
          type="button"
          aria-label={line ? `${path}#L${line}` : path}
          aria-current={path === selectedPath ? "true" : undefined}
          className="flex w-full items-center gap-2 rounded px-1 py-1 text-left hover:bg-muted aria-current:bg-muted"
          onClick={() => useRightPanelStore.getState().openFile(threadRef, path, line)}
        >
          <FileCode2Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="flex-1 truncate text-left [direction:rtl]">
            <bdi>{path}</bdi>
          </span>
          {line !== undefined && <span className="font-mono text-2xs">{line}</span>}
        </button>
      ))}
    </section>
  );
}
