import { RefreshIcon } from "~/components/ui/refresh-icon";
import {
  ArrowLeft,
  ArrowRight,
  Camera,
  Video,
  Square,
  ExternalLink,
  MousePointerClick,
  PictureInPicture2,
} from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useState,
} from "react";
import { T, useGT } from "gt-react";

import { Button } from "~/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import { Tooltip, TooltipTrigger } from "~/components/ui/tooltip";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { useNowSecond } from "~/hooks/useNowSecond";
import "./PreviewWorkspace.css";
import { cn } from "~/lib/utils";
import { preloadThreadPreviewMiniPlayer } from "./ThreadPreviewMiniPlayerHost";

interface Props {
  url: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  refreshDisabled: boolean;
  inputDisabled?: boolean | undefined;
  /** Owned by the caller so its shortcut handler can focus the address bar directly. */
  urlInputRef: RefObject<HTMLInputElement | null>;
  onBack: () => void;
  onForward: () => void;
  onRefresh: () => void;
  onStopLoading: () => void;
  onSubmit: (url: string) => void;
  onOpenInBrowser?: (() => void) | undefined;
  onCapture?: ((action: "record" | "stop" | "screenshot") => void) | undefined;
  captureDisabled?: boolean | undefined;
  startedAt?: string | undefined;
  recording?: boolean | undefined;
  onPictureInPicture?: (() => void) | undefined;
  pictureInPicture?: boolean | undefined;
  pictureInPictureDisabled?: boolean | undefined;
  onPickElement?: (() => void) | undefined;
  pickActive?: boolean | undefined;
  pickDisabled?: boolean | undefined;
  pickDisabledReason?: string | undefined;
  trailingActions?: ReactNode;
  leadingActions?: ReactNode;
  /** Shares this row where there is room, and takes a line below it where there isn't. */
  tools?: ReactNode;
}

function RecordingTime({ startedAt }: { startedAt: string }) {
  const elapsed = Math.max(0, Math.floor((useNowSecond() - Date.parse(startedAt)) / 1000));
  return (
    <span data-cq-record-time>
      {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, "0")}
    </span>
  );
}

const NOOP = () => {};

export function PreviewChromeRow({
  url,
  loading,
  canGoBack,
  canGoForward,
  refreshDisabled,
  inputDisabled,
  urlInputRef: inputRef,
  onBack,
  onForward,
  onRefresh,
  onStopLoading,
  onSubmit,
  onOpenInBrowser,
  onCapture,
  captureDisabled,
  recording,
  startedAt,
  onPictureInPicture,
  pictureInPicture,
  pictureInPictureDisabled,
  onPickElement,
  pickActive,
  pickDisabled,
  pickDisabledReason,
  trailingActions,
  leadingActions,
  tools,
}: Props) {
  const gt = useGT();
  const [draft, setDraft] = useState(url);
  const [inputFocused, setInputFocused] = useState(false);

  const submit = (event?: FormEvent | KeyboardEvent) => {
    event?.preventDefault();
    const next = draft.trim();
    if (next.length === 0) return;
    onSubmit(next);
    inputRef.current?.blur();
  };

  return (
    <div className="relative min-w-0 shrink-0">
      <form
        onSubmit={submit}
        className="flex h-10 min-h-10 shrink-0 items-center gap-1 border-b border-border/60 bg-background px-2 in-data-[preview-panel-mode=inline]:mb-3 in-data-[preview-panel-mode=inline]:h-7 in-data-[preview-panel-mode=inline]:min-h-7 in-data-[preview-panel-mode=inline]:border-b-transparent"
        data-surface-subheader
        data-preview-chrome
      >
        <div className="flex items-center gap-0.5" role="group" aria-label={gt`Navigation`}>
          <SharedTooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={canGoBack ? onBack : NOOP}
                disabled={!canGoBack}
                aria-label={gt({ context: "browser navigation" })`Back`}
                type="button"
              />
            }
            label={
              <>
                <T context="browser navigation">Back</T>
              </>
            }
          >
            <ArrowLeft />
          </SharedTooltipTrigger>
          <SharedTooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={canGoForward ? onForward : NOOP}
                disabled={!canGoForward}
                aria-label={gt({ context: "browser navigation" })`Forward`}
                type="button"
              />
            }
            label={
              <>
                <T context="browser navigation">Forward</T>
              </>
            }
          >
            <ArrowRight />
          </SharedTooltipTrigger>
          <SharedTooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={refreshDisabled ? NOOP : loading ? onStopLoading : onRefresh}
                disabled={refreshDisabled}
                aria-label={loading ? gt({ context: "stop loading the page" })`Stop` : gt`Refresh`}
                type="button"
              />
            }
            label={loading ? gt({ context: "stop loading the page" })`Stop` : gt`Refresh`}
          >
            <RefreshIcon refreshing={loading} />
          </SharedTooltipTrigger>
        </div>

        {leadingActions}

        <InputGroup variant="ghost" className="h-7 flex-1">
          <Tooltip>
            <TooltipTrigger
              render={
                <InputGroupInput
                  ref={inputRef}
                  value={inputFocused ? draft : url}
                  onChange={(event) => setDraft(event.target.value)}
                  onFocus={() => {
                    setDraft(url);
                    setInputFocused(true);
                    queueMicrotask(() => inputRef.current?.select());
                  }}
                  onBlur={() => {
                    setInputFocused(false);
                  }}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || event.keyCode === 229) {
                      // A trusted Enter would still submit the form implicitly.
                      if (event.key === "Enter") event.preventDefault();
                      return;
                    }
                    if (event.key === "Enter") submit(event);
                    if (event.key === "Escape") {
                      event.preventDefault();
                      setDraft(url);
                      inputRef.current?.blur();
                    }
                  }}
                  placeholder={gt`Search or enter URL`}
                  aria-label={gt`Search or enter URL`}
                  data-workspace-focus-default
                  spellCheck={false}
                  disabled={inputDisabled}
                  data-preview-url-input
                  size="sm"
                />
              }
            />
          </Tooltip>
          {onOpenInBrowser && !inputFocused ? (
            <InputGroupAddon align="inline-end">
              <span className="flex">
                <SharedTooltipTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      onClick={onOpenInBrowser}
                      aria-label={gt`Open in system browser`}
                      type="button"
                    />
                  }
                  label={<T>Open in system browser</T>}
                >
                  <ExternalLink />
                </SharedTooltipTrigger>
              </span>
            </InputGroupAddon>
          ) : null}
        </InputGroup>

        {onPickElement ? (
          <SharedTooltipTrigger
            render={
              <Button
                variant={pickActive ? "secondary" : "ghost"}
                size="icon-xs"
                data-preview-action="select"
                onClick={pickDisabled ? undefined : onPickElement}
                aria-disabled={pickDisabled || undefined}
                aria-description={
                  pickDisabled && pickDisabledReason ? pickDisabledReason : undefined
                }
                aria-label={pickActive ? gt`Cancel annotation` : gt`Annotate preview · Select`}
                aria-pressed={pickActive ? "true" : "false"}
                type="button"
              />
            }
            label={
              pickDisabled && pickDisabledReason
                ? pickDisabledReason
                : pickActive
                  ? gt`Cancel annotation (Esc)`
                  : gt`Annotate elements, regions, and drawings`
            }
          >
            <MousePointerClick />
            <span data-cq-preview-label>{pickActive ? gt`Cancel` : gt`Select`}</span>
          </SharedTooltipTrigger>
        ) : null}
        {onCapture ? (
          <>
            <SharedTooltipTrigger
              render={
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  data-preview-action="screenshot"
                  onClick={(event) =>
                    onCapture(event.shiftKey && !recording ? "record" : "screenshot")
                  }
                  disabled={captureDisabled}
                  aria-label={gt`Capture screenshot`}
                />
              }
              label={recording ? gt`Capture screenshot` : gt`Screenshot · Shift-click to record`}
            >
              <Camera />
              <span data-cq-preview-label>{gt`Screenshot`}</span>
            </SharedTooltipTrigger>
            <SharedTooltipTrigger
              render={
                <Button
                  type="button"
                  size="icon-xs"
                  variant={recording ? "secondary" : "ghost"}
                  data-preview-action={recording ? "stop" : "record"}
                  onClick={() => onCapture(recording ? "stop" : "record")}
                  disabled={!recording && captureDisabled}
                  aria-label={recording ? gt`Stop recording` : gt`Start recording`}
                />
              }
              label={recording ? gt`Stop recording` : gt`Start recording`}
            >
              {recording ? (
                <>
                  <Square fill="currentColor" />
                  {startedAt && <RecordingTime startedAt={startedAt} />}
                </>
              ) : (
                <Video />
              )}
              <span data-cq-preview-label>{recording ? gt`Stop` : gt`Record`}</span>
            </SharedTooltipTrigger>
          </>
        ) : null}
        {onPictureInPicture ? (
          <SharedTooltipTrigger
            render={
              <Button
                variant={pictureInPicture ? "secondary" : "ghost"}
                size="icon-xs"
                onPointerEnter={
                  pictureInPictureDisabled ? undefined : preloadThreadPreviewMiniPlayer
                }
                onFocus={pictureInPictureDisabled ? undefined : preloadThreadPreviewMiniPlayer}
                onClick={onPictureInPicture}
                aria-label={
                  pictureInPicture ? gt`Close floating preview` : gt`Float preview over chat`
                }
                aria-pressed={pictureInPicture ? "true" : "false"}
                type="button"
                disabled={pictureInPictureDisabled}
              />
            }
            label={pictureInPicture ? gt`Close floating preview` : gt`Float preview over chat`}
          >
            <PictureInPicture2 className={cn(pictureInPicture && "text-primary")} />
          </SharedTooltipTrigger>
        ) : null}
        {trailingActions}
        {tools}
      </form>
      <div
        aria-hidden
        data-loading={loading}
        className="preview-loading-progress pointer-events-none absolute bottom-0 left-0 z-10 h-0.5 w-full origin-left rounded-r-full bg-primary"
        style={{ boxShadow: "0 0 6px 1px var(--color-ring)" }}
      />
    </div>
  );
}
