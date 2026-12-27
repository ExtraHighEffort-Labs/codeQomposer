import type { VcsSetStagedInput } from "@t3tools/contracts";
import { createContext } from "react";

export const WorkspaceDiffContext = createContext<{
  readonly refresh: () => void;
  // Changes when the user compares something else, not when the same comparison loads.
  readonly comparison: string;
  readonly shownHash: (path: string) => string | undefined;
  // Undefined means this file isn't part of the comparison. Null means it needs a fresh patch.
  readonly reviewFor: (path: string) => VcsSetStagedInput["review"] | null;
} | null>(null);
