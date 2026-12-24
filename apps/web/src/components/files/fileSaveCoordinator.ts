import type { ProjectReadFileResult } from "@t3tools/contracts";

export type FileSaveResult = "saved" | "conflict" | "failed" | "readonly";

export interface FileSaveOperations {
  canPersist: () => boolean;
  read: () => Promise<ProjectReadFileResult | null>;
  write: (contents: string, expectedContents: string) => Promise<FileSaveResult>;
}

// Never compare against the optimistic editor overlay.
export async function saveFileSnapshot(
  operations: FileSaveOperations,
  original: string,
  contents: string,
): Promise<FileSaveResult> {
  try {
    if (!operations.canPersist()) return "readonly";
    const disk = await operations.read();
    if (!operations.canPersist()) return "readonly";
    if (!disk || disk.truncated || disk.exists === false) return "failed";
    // Reconcile a lost acknowledgement without sending the same write twice.
    if (disk.contents === contents) return "saved";
    if (disk.contents !== original) return "conflict";
    return await operations.write(contents, original);
  } catch {
    return "failed";
  }
}
