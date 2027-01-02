import { useAtomValue } from "@effect/atom-react";
import { atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import {
  newestRole,
  type StudioBrowseSurface,
  studioBrowseSurfaces,
  studioRoleModes,
  studioRoleSave,
} from "@t3tools/client-runtime/state/studio-composer-layout";
import type { EnvironmentId, ProjectId, ProjectRole } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { AppWindowIcon, PaletteIcon } from "lucide-react";
import { type ReactNode, type RefObject, useId, useRef, useState } from "react";

import { useFeatures } from "~/state/features";
import { roleEnvironment } from "~/state/roles";
import { useAtomCommand } from "~/state/use-atom-command";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { WORKSPACE_LABELS } from "../roles/RoleFields";
import { RoleModelPicker } from "../roles/RoleModelPicker";
import { RolePermissionControl } from "../roles/RolePermissionControl";
import { Button } from "../ui/button";
import { Sheet, SheetDescription, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import { toastManager } from "../ui/toast";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { StudioHandoffMode } from "./StudioHandoffMode";

interface StudioComposerSheetProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** The button that opens it, which takes focus back. */
  readonly opener: RefObject<HTMLButtonElement | null>;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  /** Where the work happens: the project, its machine and its branch. */
  readonly place: ReactNode;
  readonly roomControls?: ReactNode;
  /** Runs after Room has shown or hidden the picture. */
  readonly onRoomToggle: () => void;
  /** Who answers, and what the message does to a turn in progress. */
  readonly route: ReactNode;
  readonly role: ProjectRole | null;
  /** Runs before a new permission is saved, while the role still has its old one. */
  readonly onBeforeSave: () => void;
  readonly onBrowse?: ((surface: StudioBrowseSurface) => void) | undefined;
  /** What can go into the message. */
  readonly children: ReactNode;
}

/** Everything the one-row composer has no room for. Each choice applies at once. */
export function StudioComposerSheet({
  open,
  onOpenChange,
  opener,
  environmentId,
  projectId,
  place,
  roomControls,
  onRoomToggle,
  route,
  role,
  onBeforeSave,
  onBrowse,
  children,
}: StudioComposerSheetProps) {
  const gt = useGT();
  const id = useId();
  const popup = useRef<HTMLDivElement>(null);

  function returnFocus() {
    const button = opener.current;
    const active = button?.ownerDocument.activeElement;
    // What a choice here opened has the focus by now.
    return active && active !== button?.ownerDocument.body && !popup.current?.contains(active)
      ? false
      : button;
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(next, details) => {
        // Holding Escape closes a menu in here, and its repeats would close this as well.
        if (!next && details.reason === "escape-key" && details.event.repeat) {
          return details.cancel();
        }
        onOpenChange(next);
      }}
    >
      <SheetPopup
        ref={popup}
        side="bottom"
        data-studio-options=""
        // Its first control would open a tooltip, or a phone's keyboard, as it takes focus.
        initialFocus={popup}
        finalFocus={returnFocus}
      >
        <SheetHeader>
          <SheetTitle>{gt`Team chat options`}</SheetTitle>
          <SheetDescription>{place}</SheetDescription>
        </SheetHeader>
        <div
          data-studio-options-body=""
          className="flex min-h-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto overscroll-contain px-4 pt-1 text-sm"
        >
          {/* The sheet covers the picture that Room's `aria-expanded` button shows, so that one closes
              it. Stop team stays, to say that it is stopping. */}
          <div
            role="group"
            aria-label={gt`Studio Room`}
            className="flex min-h-11 min-w-0 flex-wrap items-center gap-2 empty:hidden"
            onClick={({ target }) => {
              if (target instanceof Element && target.closest("[aria-expanded]")) onRoomToggle();
            }}
          >
            {roomControls}
          </div>
          {onBrowse && <BrowseButtons environmentId={environmentId} onBrowse={onBrowse} />}
          <StudioHandoffMode environmentId={environmentId} projectId={projectId} />
          <div data-studio-recipient="" className="grid grid-cols-1 gap-3 border-t pt-4">
            {route && <OptionRow label={gt`Send to`}>{route}</OptionRow>}
            {role && (
              <RoleSetup
                key={role.id}
                environmentId={environmentId}
                role={role}
                onBeforeSave={onBeforeSave}
              />
            )}
          </div>
          <section aria-labelledby={`${id}-add`} className="grid grid-cols-1 gap-2 border-t pt-4">
            <h3 id={`${id}-add`} className="text-muted-foreground">{gt`Add to message`}</h3>
            <div className="flex min-w-0 flex-wrap gap-2">{children}</div>
          </section>
        </div>
      </SheetPopup>
    </Sheet>
  );
}

function BrowseButtons({
  environmentId,
  onBrowse,
}: {
  readonly environmentId: EnvironmentId;
  readonly onBrowse: (surface: StudioBrowseSurface) => void;
}) {
  const gt = useGT();
  const surfaces = {
    design: {
      label: gt({ context: "saved visual designs of the project" })`Designs`,
      Icon: PaletteIcon,
    },
    preview: { label: gt`Preview`, Icon: AppWindowIcon },
    pr: {
      label: gt({ context: "short for pull requests" })`PRs`,
      Icon: PullRequestGlyph.pullRequest,
    },
  };
  return (
    <div
      role="group"
      aria-label={gt`Browse project work`}
      className="flex min-w-0 flex-wrap gap-2 *:grow"
    >
      {studioBrowseSurfaces(useFeatures(environmentId)).map((surface) => {
        const { label, Icon } = surfaces[surface];
        return (
          <Button key={surface} size="sm-touch" variant="outline" onClick={() => onBrowse(surface)}>
            <Icon aria-hidden />
            {label}
          </Button>
        );
      })}
    </div>
  );
}

function OptionRow({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  const id = useId();
  return (
    <div
      role="group"
      aria-labelledby={id}
      className="grid min-w-0 grid-cols-[5.5rem_minmax(0,1fr)] items-center gap-x-3"
    >
      <span id={id} className="text-muted-foreground">
        {label}
      </span>
      <div className="flex min-w-0 flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

/** The model, mode and permission the teammate's card keeps for all its chats. */
function RoleSetup({
  environmentId,
  role,
  onBeforeSave,
}: {
  readonly environmentId: EnvironmentId;
  readonly role: ProjectRole;
  readonly onBeforeSave: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const features = useFeatures(environmentId);
  const canManage = useAtomValue(roleEnvironment.save.permissionAtom(environmentId));
  const saveRole = useAtomCommand(roleEnvironment.save, { reportFailure: false });
  const notes = useRef<HTMLDivElement>(null);
  const [answered, setAnswered] = useState<ProjectRole | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = newestRole(role, answered);
  const locked = !canManage || saving;

  async function save(patch: Parameters<typeof studioRoleSave>[1]) {
    if (locked) return;
    setSaving(true);
    setError(null);
    const result = await saveRole({ environmentId, input: studioRoleSave(current, patch) });
    setSaving(false);
    if (result._tag === "Success") return setAnswered(result.value);
    const message = atomCommandFailureMessage(result, m);
    setError(message);
    // Nobody sees the error below once the sheet has closed.
    if (!notes.current) {
      toastManager.add({
        type: "error",
        title: gt`${{ role: role.name }} didn't change`,
        description: message,
      });
    }
  }

  return (
    <>
      <OptionRow label={gt`Model`}>
        <RoleModelPicker
          environmentId={environmentId}
          projectId={role.projectId}
          selection={current.modelSelection}
          access={current}
          disabled={locked}
          onPick={(modelSelection) => void save({ modelSelection })}
        />
      </OptionRow>
      <OptionRow label={gt`Works in`}>
        <ToggleGroup
          aria-label={gt`Works in`}
          disabled={locked}
          value={[current.workspaceMode]}
          onValueChange={([next]) => {
            const workspaceMode = studioRoleModes(current.workspaceMode, features).find(
              (mode) => mode === next,
            );
            if (workspaceMode && workspaceMode !== current.workspaceMode) {
              void save({ workspaceMode });
            }
          }}
        >
          {studioRoleModes(current.workspaceMode, features).map((mode) => (
            <ToggleGroupItem key={mode} value={mode}>
              {m(WORKSPACE_LABELS[mode])}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </OptionRow>
      <OptionRow label={gt`Permissions`}>
        <RolePermissionControl
          environmentId={environmentId}
          role={current}
          onBeforeSave={onBeforeSave}
        />
      </OptionRow>
      <div ref={notes} className="grid grid-cols-1 gap-1 text-xs wrap-anywhere">
        <p role="status" className="text-muted-foreground">
          {saving
            ? gt`Saving…`
            : canManage
              ? gt`Saved on the role and used in all its chats.`
              : gt`You don't have permission to change this role.`}
        </p>
        {error && (
          <p role="alert" className="text-destructive-foreground">
            {error}
          </p>
        )}
      </div>
    </>
  );
}
