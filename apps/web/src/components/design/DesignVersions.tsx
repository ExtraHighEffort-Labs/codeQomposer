import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  archivedVersions,
  INLINE_VERSIONS,
  inlineVersions,
} from "@t3tools/client-runtime/state/design-versions";
import type { DesignSnapshot, ScopedThreadRef } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { PencilIcon, Trash2Icon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useClientSettings } from "~/hooks/useSettings";
import { formatDayAwareTimestamp } from "~/timestampFormat";
import { designName } from "../preview/designName";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { DesignPreviewAction } from "./DesignPreviewAction";
import { DesignVersionPicker } from "./DesignVersionPicker";

const NONE_ARCHIVED: readonly string[] = [];
const ArchivedIds = Schema.Array(Schema.String);

function revealVersion(button: HTMLButtonElement | null) {
  button?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/** The draft and its recent versions, newest first, with the rest one click away. */
export function DesignVersions({
  threadRef,
  snapshots,
  viewing,
  buildStatus,
  onView,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly snapshots: readonly DesignSnapshot[];
  readonly viewing: DesignSnapshot | null;
  readonly buildStatus: (id: string) => string | null;
  readonly onView: (id: string | null) => void;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [stored, setStored] = useLocalStorage(
    `t3code:design-archived:${scopedThreadKey(threadRef)}`,
    NONE_ARCHIVED,
    ArchivedIds,
  );
  const inBuild = (id: string) => buildStatus(id) !== null;
  const archived = archivedVersions(snapshots, stored, inBuild);
  const inline = inlineVersions(snapshots, viewing?.id ?? null, archived, inBuild);
  const savedLabel = ({ createdAt }: DesignSnapshot) =>
    gt`Saved ${{ time: formatDayAwareTimestamp(createdAt, timestampFormat) }}`;
  const setArchived = (id: string, archive: boolean) =>
    setStored((ids) => {
      const others = ids.filter(
        (entry) => entry !== id && snapshots.some((snapshot) => snapshot.id === entry),
      );
      return archive ? [...others, id] : others;
    });
  return (
    <div className="cq-design-version-bar">
      <ToggleGroup
        className="cq-design-versions"
        aria-label={gt`Design versions`}
        value={[viewing?.id ?? "draft"]}
        onValueChange={([next]) => {
          if (typeof next === "string") onView(next === "draft" ? null : next);
        }}
      >
        <Toggle
          value="draft"
          ref={viewing === null ? revealVersion : null}
          className="cq-design-version"
        >
          {designName(gt, { number: null })}
        </Toggle>
        {inline.map((snapshot) => {
          const saved = savedLabel(snapshot);
          const status = buildStatus(snapshot.id);
          const detail = [snapshot.name, saved, status].filter(Boolean).join(" · ");
          return (
            <SharedTooltipTrigger
              key={snapshot.id}
              label={detail}
              render={
                <Toggle
                  className="cq-design-version"
                  value={snapshot.id}
                  ref={viewing?.id === snapshot.id ? revealVersion : null}
                  aria-description={snapshot.name ? saved : undefined}
                />
              }
            >
              <span className="cq-design-version-number">D{snapshot.number}</span>
              <span className="truncate" dir="auto">
                {snapshot.name ?? saved}
              </span>
              {status ? <span className="cq-design-version-built">{status}</span> : null}
            </SharedTooltipTrigger>
          );
        })}
      </ToggleGroup>
      {snapshots.length > INLINE_VERSIONS || archived.size > 0 ? (
        <DesignVersionPicker
          snapshots={snapshots}
          viewingId={viewing?.id ?? null}
          archived={archived}
          buildStatus={buildStatus}
          savedLabel={savedLabel}
          onView={onView}
          onArchive={setArchived}
        />
      ) : null}
    </div>
  );
}

/** What can be done with the saved version on screen. */
export function DesignVersionActions({
  snapshot,
  draftChanged,
  disabled,
  drawing,
  onImplement,
  onBack,
  onRename,
  onDelete,
  onRestore,
  onDraw,
}: {
  readonly snapshot: DesignSnapshot;
  readonly draftChanged: boolean;
  readonly disabled: boolean;
  readonly drawing: boolean;
  readonly onImplement: (() => void) | null;
  readonly onBack: () => void;
  readonly onRename: ((name: string, done: () => void) => void) | null;
  readonly onDelete: (() => void) | null;
  /** Null where the design can't be changed. */
  readonly onRestore: (() => void) | null;
  /** Null when its pictures exist, or can't be drawn from here. */
  readonly onDraw: (() => void) | null;
}) {
  const gt = useGT();
  const name = designName(gt, snapshot);
  const renameLabel = gt`Rename ${{ name }}`;
  const deleteLabel = gt`Delete ${{ name }}`;
  const protectedReason = onDelete
    ? undefined
    : gt`This version is used by a build and can't be deleted.`;
  const inputId = useId();
  const [original, setOriginal] = useState<string | null>();
  const deleteButton = useRef<HTMLButtonElement>(null);
  const confirmDelete = async () => {
    if (!onDelete || disabled) return;
    const version = snapshot.name ? `${name} · ${snapshot.name}` : name;
    const confirmed = await requestConfirmDialog(
      gt`Delete ${{ version }}?\nThis can't be undone. Your draft and other versions will stay.`,
      { variant: "destructive", confirmLabel: deleteLabel },
    );
    // A remote deletion or a change of chat can remove the target while the dialog is open.
    const button = deleteButton.current;
    if (confirmed && button && !button.disabled && button.ariaDisabled !== "true") onDelete();
  };
  if (typeof original === "string" && onRename) {
    const changed = original !== (snapshot.name ?? "");
    const close = () => setOriginal(null);
    return (
      <form
        className="cq-design-notice"
        onSubmit={(event) => {
          event.preventDefault();
          if (disabled || changed) return;
          const value = String(new FormData(event.currentTarget).get("name")).trim();
          if (value === original) close();
          else if (value) onRename(value, close);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.stopPropagation();
          if (!disabled) close();
        }}
      >
        <label htmlFor={inputId}>{renameLabel}</label>
        <div className="min-w-28 flex-1">
          <Input
            id={inputId}
            name="name"
            size="compact"
            autoFocus
            required
            pattern=".*\S.*"
            maxLength={80}
            defaultValue={original}
            readOnly={disabled}
            onFocus={(event) => event.currentTarget.select()}
          />
        </div>
        <Button type="submit" size="xs" disabled={disabled || changed}>{gt`Save`}</Button>
        <Button type="button" size="xs" variant="ghost" disabled={disabled} onClick={close}>
          {gt`Cancel`}
        </Button>
        {changed && !disabled ? (
          <span className="w-full wrap-anywhere" role="alert">
            {gt`This version was renamed elsewhere. Cancel and reopen to edit the new name.`}
          </span>
        ) : null}
      </form>
    );
  }
  return (
    <div className="cq-design-notice">
      <p dir="auto" role="status">
        {draftChanged
          ? gt`You are looking at ${{ name }}. The draft has changed since.`
          : onDraw
            ? gt`${{ name }} was saved without a picture.`
            : (snapshot.name ?? gt`You are looking at ${{ name }}.`)}
      </p>
      {onRename ? (
        <div className="flex items-center gap-0.5">
          <SharedTooltipTrigger
            label={renameLabel}
            render={
              <Button
                size="icon-sm"
                variant="ghost-muted"
                aria-label={renameLabel}
                autoFocus={original === null}
                disabled={disabled}
                onClick={() => setOriginal(snapshot.name ?? "")}
              />
            }
          >
            <PencilIcon aria-hidden="true" />
          </SharedTooltipTrigger>
          <SharedTooltipTrigger
            label={protectedReason ?? deleteLabel}
            render={
              <Button
                ref={deleteButton}
                size="icon-sm"
                variant="ghost-destructive"
                aria-label={deleteLabel}
                aria-description={protectedReason}
                aria-disabled={!onDelete || undefined}
                disabled={disabled}
                onClick={() => void confirmDelete()}
              />
            }
          >
            <Trash2Icon aria-hidden="true" />
          </SharedTooltipTrigger>
        </div>
      ) : null}
      <DesignPreviewAction snapshot={snapshot} fromVersion />
      {onImplement ? (
        <Button type="button" size="xs" variant="outline" disabled={disabled} onClick={onImplement}>
          {gt`Implement D${{ number: snapshot.number }}`}
        </Button>
      ) : null}
      {onDraw ? (
        <Button size="xs" variant="outline" disabled={drawing} onClick={onDraw}>
          {drawing ? gt`Drawing…` : gt`Try the picture again`}
        </Button>
      ) : null}
      {onRestore ? (
        <Button size="xs" variant="outline" disabled={disabled} onClick={onRestore}>
          {gt`Restore ${{ name }}`}
        </Button>
      ) : null}
      <Button size="xs" variant={draftChanged ? "default" : "ghost"} onClick={onBack}>
        {gt`Back to draft`}
      </Button>
    </div>
  );
}
