import {
  isModifierPairShortcut,
  type DesktopCaptureConfigApplied,
  type DesktopCaptureConfigPreview,
  type DesktopSnapShotState,
} from "@t3tools/contracts";
import { parseKeybindingShortcut } from "@t3tools/shared/keybindings";
import { FileDiff } from "@pierre/diffs/react";
import { T, useGT, Var } from "gt-react";
import { parseDiffFromFile } from "@pierre/diffs";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import * as Cause from "effect/Cause";
import { useState } from "react";
import { getDesktopSnapShotBridge } from "../../lib/desktopSnapShot";
import { useDiffThemeName } from "../../lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "../../lib/syntaxHighlighting";
import { useRenderedAppearance } from "../../hooks/useTheme";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { shortcutToKeybindingInput } from "./KeybindingsSettings.logic";
import { SettingsDialogMore } from "./SettingsDialogField";
import { useSnapShotShortcutRecorder } from "./useSnapShotShortcutRecorder";

const DEFAULT_SHORTCUT = parseKeybindingShortcut("Ctrl+Shift+2")!;

export function CaptureShortcutConfig({
  state,
  disabled = false,
  onBusyChange,
  onSaved,
  onComplete,
}: {
  state: DesktopSnapShotState;
  disabled?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onSaved?: () => Promise<unknown>;
  onComplete?: () => Promise<void>;
}) {
  const gt = useGT();
  const bridge = getDesktopSnapShotBridge();
  const resolvedTheme = useRenderedAppearance();
  const diffThemeName = useDiffThemeName(resolvedTheme);
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const [preview, setPreview] = useState<DesktopCaptureConfigPreview | null>(null);
  const [result, setResult] = useState<DesktopCaptureConfigApplied | null>(null);
  const [error, setError] = useState<{ message: string; detail?: string } | null>(null);
  const [working, setWorking] = useState<"reading" | "writing" | null>(null);
  const [keys, setKeys] = useState<string | null>(null);
  const [customFile, setCustomFile] = useState(false);
  const busy = disabled || working !== null;
  const changed = preview !== null && preview.before !== preview.after;
  const niri = state.linuxBackend === "niri";
  const desktop = niri ? "Niri" : "Hyprland";
  const shortcutKeys = (keys ?? preview?.shortcut)?.trim();
  const recorder = useSnapShotShortcutRecorder({
    shortcut: shortcutKeys
      ? (parseKeybindingShortcut(shortcutKeys.replace(/super/gi, "meta")) ?? DEFAULT_SHORTCUT)
      : DEFAULT_SHORTCUT,
    disabled: busy,
    allowModifierPairs: false,
    onStart: () => setError(null),
    onError: (message) => setError({ message }),
    onRecord: (shortcut) => {
      if (isModifierPairShortcut(shortcut)) return;
      setKeys(
        shortcutToKeybindingInput({
          ...shortcut,
          ctrlKey: shortcut.ctrlKey || shortcut.modKey,
          modKey: false,
        }),
      );
      setPreview(null);
      setError(null);
    },
  });
  const actionBusy = busy || recorder.recording;
  const diff =
    preview && changed
      ? parseDiffFromFile(
          { name: preview.path, contents: preview.before },
          { name: preview.path, contents: preview.after },
        )
      : null;
  const begin = (phase: "reading" | "writing") => {
    setWorking(phase);
    onBusyChange?.(true);
    setError(null);
  };
  const end = () => {
    setWorking(null);
    onBusyChange?.(false);
  };
  const read = async (chooseFile = customFile, operation: "install" | "remove" = "install") => {
    if (actionBusy || !bridge) return;
    begin("reading");
    setPreview(null);
    setResult(null);
    setCustomFile(chooseFile);
    const previewed = await settlePromise(() =>
      bridge.previewSnapShotConfig({
        operation,
        chooseFile,
        ...(keys?.trim() ? { shortcut: keys.trim() } : {}),
      }),
    );
    if (previewed._tag === "Success") {
      setPreview(previewed.value);
    } else {
      const cause = Cause.squash(previewed.cause);
      setError({
        message: gt`Couldn't prepare the changes. Check Advanced for help.`,
        ...(cause instanceof Error ? { detail: cause.message } : {}),
      });
    }
    end();
  };
  const apply = async () => {
    if (actionBusy || !preview || !bridge) return;
    begin("writing");
    const saved = await settlePromise(async () => {
      const applied = await bridge.applySnapShotConfig(preview.id);
      setResult(applied);
      await onSaved?.();
      if (!applied.warning && preview.operation === "install" && onComplete) {
        toastManager.add({
          type: "success",
          title: gt`Shortcut saved`,
          description: gt`Use ${{ shortcut: preview.shortcut }} from another app.`,
        });
        await onComplete();
      }
    });
    if (saved._tag === "Failure") {
      const cause = Cause.squash(saved.cause);
      setError({
        message: gt`Couldn't save your shortcut. Review the changes and try again.`,
        ...(cause instanceof Error ? { detail: cause.message } : {}),
      });
      setPreview(null);
    }
    end();
  };

  return (
    <div className="mh-set-browser-form">
      {!result ? (
        <div className="mh-set-browser-record" data-inline>
          <span>
            <T>Shortcut</T>
          </span>
          {recorder.input}
        </div>
      ) : null}
      <p role="status" className={recorder.recording ? "mh-set-browser-help" : "sr-only"}>
        {recorder.recording ? (recorder.hint ?? <T>Press your shortcut. Esc cancels.</T>) : null}
      </p>
      {result ? (
        <p role="status">
          {result.warning
            ? gt`Saved, but the shortcut needs attention. Check Advanced for help.`
            : preview?.operation === "remove"
              ? gt`Shortcut removed.`
              : gt`Use ${{ shortcut: preview?.shortcut }} from another app to capture a window.`}
        </p>
      ) : preview ? (
        <>
          <p className="text-muted-foreground">
            {changed
              ? preview.operation === "remove"
                ? gt`Review the change below to remove your shortcut.`
                : gt`Review the change below, then save your shortcut.`
              : preview.operation === "remove"
                ? gt`There's no capture shortcut to remove.`
                : gt`This shortcut is already set up.`}
          </p>
          {diff ? (
            <div
              className="max-h-80 overflow-auto rounded-lg border text-xs"
              aria-label={gt`Shortcut changes`}
            >
              <FileDiff
                fileDiff={diff}
                options={{
                  diffStyle: "unified",
                  theme: diffThemeName,
                  overflow: "wrap",
                  preferredHighlighter: PREFERRED_HIGHLIGHTER,
                }}
              />
            </div>
          ) : null}
          {changed ? (
            <p className="mh-set-browser-help">
              <T>Only these changes will be saved. codeQomposer keeps a backup.</T>
            </p>
          ) : null}
          <div className="mh-set-browser-actions" data-end>
            <Button variant="ghost" disabled={actionBusy} onClick={() => setPreview(null)}>
              <T>Cancel</T>
            </Button>
            {changed || preview.operation === "install" ? (
              <Button
                disabled={
                  actionBusy ||
                  (preview.operation === "install" && state.shortcutActionRegistered === false)
                }
                aria-busy={working === "writing"}
                onClick={() => void apply()}
              >
                {working === "writing"
                  ? gt`Saving…`
                  : changed
                    ? preview.operation === "install"
                      ? gt`Save shortcut`
                      : gt`Remove shortcut`
                    : gt`Done`}
              </Button>
            ) : null}
          </div>
        </>
      ) : (
        <>
          <p className="text-muted-foreground">
            <T>
              Allow codeQomposer to read your desktop settings. You'll review any changes here
              before saving.
            </T>
          </p>
          <Button
            className="justify-self-start"
            disabled={actionBusy || !bridge}
            aria-busy={working === "reading"}
            onClick={() => void read()}
          >
            {working === "reading" ? gt`Preparing changes…` : gt`Review changes`}
          </Button>
        </>
      )}
      {error ? (
        <p role="alert" className="mh-set-browser-error">
          {error.message}
        </p>
      ) : null}
      {state.shortcutActionRegistered === false && state.shortcutMessage ? (
        <p role="status" className="text-muted-foreground">
          {state.shortcutPending
            ? gt`Connecting to your desktop…`
            : gt`Restart codeQomposer to finish connecting your shortcut.`}
        </p>
      ) : null}
      <SettingsDialogMore title={gt`Advanced`}>
        {error?.detail || result?.warning ? (
          <div>
            <b>
              <T>Troubleshooting</T>
            </b>
            <p className="wrap-anywhere">{error?.detail ?? result?.warning}</p>
          </div>
        ) : null}
        <div>
          <b>
            <T>Settings file</T>
          </b>
          <p className="break-all font-mono">
            {preview?.path ??
              state.shortcutConfigPath ??
              (niri ? "~/.config/niri/config.kdl" : "~/.config/hypr/hyprland.conf")}
          </p>
          {niri ? (
            <p>
              <T>codeQomposer also reads any files included by this file.</T>
            </p>
          ) : null}
          {preview && preview.resolvedPath !== preview.path ? (
            <p className="break-all">
              <T>
                Linked to <Var>{preview.resolvedPath}</Var>. The link will be kept.
              </T>
            </p>
          ) : null}
        </div>
        <div className="mh-set-browser-actions">
          <Button
            size="sm"
            variant="outline"
            disabled={actionBusy || !bridge}
            onClick={() => void read(true)}
          >
            <T>Choose a different file…</T>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={actionBusy || !bridge}
            onClick={() => void read(customFile, "remove")}
          >
            <T>Remove shortcut…</T>
          </Button>
          {result ? (
            <Button
              size="sm"
              variant="outline"
              disabled={actionBusy || !bridge}
              onClick={() => void read()}
            >
              <T>Review changes</T>
            </Button>
          ) : null}
        </div>
        <p>
          {niri
            ? gt`Use your desktop's shortcut settings file. A custom --config or NIRI_CONFIG can change its location.`
            : gt`Use your desktop's shortcut settings file. On Omarchy, use your own bindings file, not its defaults.`}
        </p>
        {result?.backupPath ? (
          <p className="break-all">{gt`Backup: ${{ path: result.backupPath }}`}</p>
        ) : null}
        <div>
          <b>
            <T>Manual setup</T>
          </b>
          <p>
            {niri
              ? gt`Paste this inside ${{ block: "binds { … }" }} in your Niri config, then save. Change the keys if needed.`
              : gt`Add this binding to your Hyprland config, then save. Change the keys if needed.`}
          </p>
        </div>
        <pre className="mh-set-browser-code">{state.shortcutBinding}</pre>
        <Button
          size="sm"
          variant="outline"
          disabled={actionBusy || !state.shortcutBinding}
          onClick={() => {
            if (state.shortcutBinding) copyToClipboard(state.shortcutBinding);
          }}
        >
          {isCopied ? gt`Copied` : gt`Copy shortcut`}
        </Button>
        <p>
          <T>
            Turn capture off in codeQomposer to stop it. Remove the shortcut from{" "}
            <Var>{desktop}</Var> to free up the keys.
          </T>
        </p>
        {state.shortcutActionRegistered === false ? (
          <p role="status">{state.shortcutMessage}</p>
        ) : null}
        {onComplete ? (
          <Button
            size="sm"
            variant="outline"
            disabled={actionBusy || state.shortcutActionRegistered === false}
            onClick={() => void onComplete()}
          >
            <T>I've added the shortcut</T>
          </Button>
        ) : null}
      </SettingsDialogMore>
    </div>
  );
}
