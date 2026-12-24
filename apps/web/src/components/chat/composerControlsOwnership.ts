/**
 * Where the permissions chip shows, whether the mode block overflows, and which control answers
 * the composer.mode shortcut. The model picker holds Permissions for writable chats, so the
 * collapsed row only shows the chip while the mode differs from the default.
 */
export function resolveComposerControlsOwnership(input: {
  readonly canOperateThread: boolean;
  readonly matchesDefault: boolean;
  /** The new-thread strip already names the permissions. */
  readonly shownInStrip: boolean;
  readonly collapsed: boolean;
  /** How many trailing blocks the width measurement moved into the overflow menu. */
  readonly measuredHiddenBlockCount: number;
}) {
  const accessDisplay =
    !input.canOperateThread || input.shownInStrip || (input.collapsed && input.matchesDefault)
      ? ("hidden" as const)
      : input.collapsed
        ? ("icon" as const)
        : ("label" as const);
  const showModeBlock = accessDisplay !== "hidden";
  const modeHidden = showModeBlock && input.measuredHiddenBlockCount > 0;
  const hiddenBlockIds = modeHidden ? (["mode"] as const) : ([] as const);
  const overflowShowsPermissions = modeHidden;
  return {
    accessDisplay,
    showModeBlock,
    hiddenBlockCount: hiddenBlockIds.length,
    hiddenBlockIds,
    overflowShowsPermissions,
    /** Without a visible chip or an overflow menu holding it, the model picker answers composer.mode. */
    pickerOwnsModeShortcut: input.canOperateThread && !showModeBlock,
  };
}
