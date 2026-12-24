// oxlint-disable-next-line effecttsgo/node-builtin-import -- Windows path rules must apply on every build host.
import * as NodePath from "node:path";
import { myHarnessPreview, myHarnessReleaseName } from "@t3tools/shared/releaseResource";
import { compareSemverVersions } from "@t3tools/shared/semver";

export function validDestination(directory: string) {
  if (
    !/^[a-z]:\\/i.test(directory) ||
    directory.length > 200 ||
    NodePath.win32.normalize(directory) !== directory
  )
    return false;
  return directory
    .slice(3)
    .split("\\")
    .every(
      (part) =>
        part.length > 0 &&
        part.trim() === part &&
        !part.endsWith(".") &&
        !/[<>:"|?*\p{Cc}]/u.test(part) &&
        !/^(?:con|aux|nul|prn|com\d|lpt\d)(?:\.|$)/i.test(part),
    );
}

export function installFolderFor(parent: string) {
  return NodePath.win32.join(parent, myHarnessPreview.displayName);
}

export function serializeChoice(directory: string, input: unknown): string | null {
  if (
    !validDestination(directory) ||
    !input ||
    typeof input !== "object" ||
    !("directory" in input) ||
    input.directory !== directory ||
    !("desktop" in input) ||
    typeof input.desktop !== "boolean" ||
    !("startMenu" in input) ||
    typeof input.startMenu !== "boolean"
  )
    return null;
  const lines = [
    "\ufeff[install]",
    "directory=" + directory,
    "startMenu=" + Number(input.startMenu),
    "desktop=" + Number(input.desktop),
    "",
  ];
  return lines.join("\r\n");
}

export function buildDirection(current: string, target: string) {
  if (!myHarnessReleaseName(current) || !myHarnessReleaseName(target)) return null;
  const diff = compareSemverVersions(target, current);
  return diff > 0 ? "update" : diff < 0 ? "rollback" : null;
}

export function matchesReview(
  reviewed: { version: string; sha256: string },
  checked: { version: string; sha256: string; verified: boolean } | null,
) {
  return (
    checked !== null &&
    checked.verified &&
    checked.version === reviewed.version &&
    checked.sha256 === reviewed.sha256
  );
}
