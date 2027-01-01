import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isArtifactNote, noteReferenceLabel } from "@t3tools/client-runtime/state/role-handoffs";
import type {
  EnvironmentId,
  KnowledgeNoteId,
  ProjectId,
  ProjectRole,
  RoleHandoff,
  ThreadId,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  FileTextIcon,
  GitCommitHorizontalIcon,
  ListTreeIcon,
  PaletteIcon,
  ReceiptTextIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { useFeatures } from "~/state/features";
import { openKnowledge } from "../knowledge/openKnowledge";
import { openDesignVersion } from "../preview/openDesign";
import { useNoteReferences } from "../roles/RoleReferences";
import { Badge } from "../ui/badge";

export type OpenStudioThread = (
  threadId: ThreadId,
  /** The Room shows Design, Preview and pull requests beside its chat. Others open in `threadId`. */
  surface?: "swarm" | "design" | "knowledge" | "diff" | "preview" | "pull-request",
) => void;

/** Writes to the Team chat's composer, for the person to read and send. */
export type StudioCompose = (message: {
  readonly role?: ProjectRole;
  readonly text: string;
}) => void;

/** The group chat a post or suggestion belongs to, and how to show it. */
export interface StudioSource {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly onOpenThread: OpenStudioThread;
  readonly compose?: StudioCompose | undefined;
}

function ReferenceChip({
  label,
  onOpen,
  children,
}: {
  readonly label: string;
  /** Absent where the feature that shows it is off. */
  readonly onOpen?: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  return (
    <Badge
      variant="chip-line"
      size="chip"
      {...(onOpen && { render: <button type="button" aria-label={label} onClick={onOpen} /> })}
    >
      {children}
    </Badge>
  );
}

export function StudioReferences({
  source,
  noteIds = [],
  specVersion,
  handoff,
}: {
  readonly source: StudioSource;
  readonly noteIds?: readonly KnowledgeNoteId[] | undefined;
  readonly specVersion?: number | undefined;
  readonly handoff?: RoleHandoff;
}) {
  const gt = useGT();
  const { swarm, design } = useFeatures(source.environmentId);
  const { threadId, onOpenThread } = source;
  const receiptId = handoff?.receiptId;
  const commitSha = receiptId ? undefined : handoff?.commitSha;
  const designId = handoff?.designSnapshotId;
  if (noteIds.length === 0 && specVersion === undefined && !receiptId && !commitSha && !designId) {
    return null;
  }
  const spec = specVersion === undefined ? "" : gt`Spec v${{ version: specVersion }}`;
  return (
    <ul
      role="list"
      aria-label={gt`References`}
      className="flex min-w-0 flex-wrap gap-1.5 pointer-coarse:gap-3"
    >
      {specVersion !== undefined && (
        <li className="flex min-w-0 max-w-full">
          <ReferenceChip
            label={gt`Open ${{ reference: spec }}`}
            onOpen={swarm ? () => onOpenThread(threadId, "swarm") : undefined}
          >
            <ListTreeIcon aria-hidden />
            {`[[${spec}]]`}
          </ReferenceChip>
        </li>
      )}
      {noteIds.length > 0 && <NoteChips source={source} noteIds={noteIds} />}
      {designId && (
        <li className="flex min-w-0 max-w-full">
          <ReferenceChip
            label={gt`Open saved design`}
            onOpen={
              design
                ? () => {
                    openDesignVersion(scopeThreadRef(source.environmentId, threadId), designId);
                    onOpenThread(threadId, "design");
                  }
                : undefined
            }
          >
            <PaletteIcon aria-hidden />
            {gt`Saved design`}
          </ReferenceChip>
        </li>
      )}
      {receiptId && (
        <li className="flex min-w-0 max-w-full">
          <ReferenceChip
            label={gt`Open verified Swarm task ${{ task: receiptId }}`}
            onOpen={
              swarm ? () => onOpenThread(handoff?.receiptLeadId ?? threadId, "swarm") : undefined
            }
          >
            <ReceiptTextIcon aria-hidden />
            <code dir="ltr" className="min-w-0 max-w-48 truncate">
              {handoff?.receiptLeadTitle ? `${handoff.receiptLeadTitle} · ${receiptId}` : receiptId}
            </code>
          </ReferenceChip>
        </li>
      )}
      {commitSha && (
        <li className="flex min-w-0 max-w-full">
          <ReferenceChip
            label={gt`Open changes for commit ${{ commit: commitSha.slice(0, 10) }}`}
            onOpen={() => onOpenThread(threadId, "diff")}
          >
            <GitCommitHorizontalIcon aria-hidden />
            <code dir="ltr">{commitSha.slice(0, 10)}</code>
          </ReferenceChip>
        </li>
      )}
    </ul>
  );
}

/** Apart from its list, so only messages that link notes read the project's Knowledge. */
function NoteChips({
  source: { environmentId, projectId, threadId, onOpenThread },
  noteIds,
}: {
  readonly source: StudioSource;
  readonly noteIds: readonly KnowledgeNoteId[];
}) {
  const gt = useGT();
  const { knowledge } = useFeatures(environmentId);
  const threadRef = scopeThreadRef(environmentId, threadId);
  const notes = useNoteReferences({ threadRef, projectId }, noteIds);
  return notes.map((note) => {
    const label = noteReferenceLabel(note, notes);
    return (
      <li key={note.id} className="flex min-w-0 max-w-full">
        <ReferenceChip
          label={gt`Open note ${{ note: note.title || label }}`}
          onOpen={
            knowledge
              ? () => {
                  openKnowledge(threadRef, note.id);
                  onOpenThread(threadId, "knowledge");
                }
              : undefined
          }
        >
          <FileTextIcon aria-hidden />
          <span dir="auto" className="min-w-0 max-w-56 truncate">
            {isArtifactNote(note) ? `[[${label}]]` : label}
          </span>
        </ReferenceChip>
      </li>
    );
  });
}
