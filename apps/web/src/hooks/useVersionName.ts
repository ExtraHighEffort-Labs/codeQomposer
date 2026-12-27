import { codeQomposerVersionName } from "@t3tools/shared/releaseResource";
import { useGT } from "gt-react";

/** Names another build's version inside a sentence, such as a machine's server. */
export function useVersionName() {
  const gt = useGT();
  return (version: string, branded: boolean) =>
    codeQomposerVersionName(version, branded) ?? gt`based on T3 Code ${{ version }}`;
}
