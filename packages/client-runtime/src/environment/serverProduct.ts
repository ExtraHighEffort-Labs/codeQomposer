import { codeQomposer, isCodeQomposerBuild } from "@t3tools/shared/releaseResource";

/** Versions do not say which product a server is, so only the product it names counts. */
export const isCodeQomposerServer = (descriptor: object | null | undefined) =>
  !!descriptor && "product" in descriptor && descriptor.product === codeQomposer.packageName;

/** Whether this build's version numbers and releases apply to that server. */
export const serverMatchesBuild = (
  descriptor: object | null | undefined,
  branded = isCodeQomposerBuild,
) => isCodeQomposerServer(descriptor) === branded;
