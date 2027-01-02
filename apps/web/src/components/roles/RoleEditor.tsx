import {
  BLANK_ROLE,
  patchRole,
  presetPermission,
  roleDraft,
  roleDraftProblems,
  roleEditState,
  type RolePatch,
  roleSlug,
  type RoleTemplate,
} from "@t3tools/client-runtime/state/role-cards";
import { isRoleEditBlocked } from "@t3tools/client-runtime/state/roles";
import type { EnvironmentId, ProjectId, ProjectRole } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useState } from "react";
import { flushSync } from "react-dom";

import { requestConfirmDialog } from "~/confirmDialog";
import { randomUUID } from "~/lib/utils";
import { useFeatures } from "~/state/features";
import { useManagedPolicy } from "~/state/managedPolicy";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { toastManager } from "../ui/toast";
import { RoleFields, RoleGuidanceStatus } from "./RoleFields";
import { RoleTemplates } from "./RoleTemplates";
import { useRoleModel } from "./useRoleModel";
import type { useRoles } from "./useRoles";

export type RolesControl = ReturnType<typeof useRoles>;

interface EditorTarget {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly roles: RolesControl;
  readonly onCreated?: (role: ProjectRole) => void;
  /** Where focus goes on close when the control that opened the editor may be gone. */
  readonly finalFocus?: () => HTMLElement | null;
}

/** One dialog for creating and editing. Pass null to `edit` for a new role. */
export function useRoleEditor(target: EditorTarget) {
  const [session, setSession] = useState<{
    readonly key: number;
    readonly role: ProjectRole | null;
    readonly open: boolean;
  } | null>(null);
  return {
    edit: (role: ProjectRole | null) =>
      setSession((previous) => ({ key: (previous?.key ?? 0) + 1, role, open: true })),
    dialog: session && (
      <RoleEditor
        key={session.key}
        {...target}
        original={session.role}
        open={session.open}
        onClose={() => setSession((current) => current && { ...current, open: false })}
      />
    ),
  };
}

/** Archives with a way back, so it needs no confirmation. */
export function useRoleArchive(roles: RolesControl) {
  const gt = useGT();
  return async (role: ProjectRole) => {
    const { projectId, id: roleId } = role;
    const archived = await roles.archive({
      projectId,
      roleId,
      expectedRevision: role.revision,
      archived: true,
    });
    if (!archived) return;
    toastManager.add({
      type: "success",
      title: gt`${{ role: role.name }} archived`,
      description: gt`Its chats and instructions are kept.`,
      actionProps: {
        children: gt`Undo`,
        onClick: () =>
          void roles.archive({
            projectId,
            roleId,
            expectedRevision: archived.revision,
            archived: false,
          }),
      },
    });
  };
}

function RoleEditor({
  environmentId,
  projectId,
  roles,
  onCreated,
  finalFocus,
  original,
  open,
  onClose,
}: EditorTarget & {
  readonly original: ProjectRole | null;
  readonly open: boolean;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const features = useFeatures(environmentId);
  const [base, setBase] = useState(() => (original ? roleDraft(original) : BLANK_ROLE));
  const [draft, setDraft] = useState(base);
  const [template, setTemplate] = useState<RoleTemplate["id"] | null>(null);
  const [permissionChosen, setPermissionChosen] = useState(false);
  const [checked, setChecked] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [requestId] = useState(randomUUID);
  const [submittedSlug, setSubmittedSlug] = useState<string>();

  const team = roles.team?.roles ?? [];
  const current = original && (team.find((role) => role.id === original.id) ?? original);
  const latest = current ? roleDraft(current) : base;
  const edit = roleEditState(base, draft, saving ? base : latest);
  const { dirty, conflict, shown } = edit;
  const managedPolicy = useManagedPolicy(environmentId);
  const { entry } = useRoleModel(environmentId, projectId, shown.modelSelection);
  const role = current
    ? shown
    : {
        ...shown,
        // Worked out again for each model, so the preset and the model can be picked in any order.
        permissionMode: permissionChosen
          ? shown.permissionMode
          : presetPermission(shown.permissionMode, { managedPolicy, provider: entry?.snapshot }),
        slug: shown.name.trim()
          ? roleSlug(
              shown.name,
              team.map((candidate) => candidate.id),
              submittedSlug,
            )
          : "",
      };
  const problems = roleDraftProblems(role);
  const readOnly = saving || !roles.canManage;
  const blockedAgent =
    entry && isRoleEditBlocked(current ? latest : null, role, entry.snapshot)
      ? entry.displayName
      : null;

  function change(patch: RolePatch) {
    setFailed(false);
    if (patch.name !== undefined && patch.name.trim() !== shown.name.trim()) {
      setSubmittedSlug(undefined);
    }
    if (patch.permissionMode !== undefined) setPermissionChosen(true);
    const next = edit.change(patch);
    setBase(next.base);
    setDraft(next.draft);
  }

  async function startFrom(next: RoleTemplate | null) {
    if (dirty) {
      const replace = await requestConfirmDialog(gt`Replace what you've written so far?`, {
        confirmLabel: gt`Replace`,
        cancelLabel: gt`Keep it`,
      });
      if (replace === false) return;
    }
    const mode = next?.draft.workspaceMode ?? "code";
    const filled = patchRole(BLANK_ROLE, {
      ...next?.draft,
      workspaceMode: mode === "code" || features[mode] ? mode : "code",
      modelSelection: draft.modelSelection,
    });
    setTemplate(next?.id ?? null);
    setPermissionChosen(false);
    setSubmittedSlug(undefined);
    setChecked(false);
    setFailed(false);
    setBase(filled);
    setDraft(filled);
  }

  async function requestClose() {
    if (saving) return;
    if (dirty) {
      const discard = await requestConfirmDialog(
        current ? gt`Discard your changes to this role?` : gt`Discard this new role?`,
        { confirmLabel: gt`Discard`, cancelLabel: gt`Keep editing` },
      );
      if (discard === false) return;
    }
    onClose();
  }

  async function submit(form: HTMLFormElement) {
    if (readOnly || conflict) return;
    if (Object.values(problems).some(Boolean)) {
      flushSync(() => setChecked(true));
      form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    if (blockedAgent !== null) {
      flushSync(() => setChecked(true));
      form.querySelector<HTMLElement>("[data-chat-provider-model-picker]")?.focus();
      return;
    }
    if (current && !dirty && !current.guidanceStatus) {
      onClose();
      return;
    }
    setSaving(true);
    setFailed(false);
    if (!current) setSubmittedSlug(role.slug);
    const saved = await roles.save({
      projectId,
      ...(!current ? { requestId } : {}),
      role: { ...role, name: role.name.trim(), shortLabel: role.shortLabel.trim() },
      expectedRevision: current?.revision ?? null,
    });
    setSaving(false);
    if (!saved) {
      setFailed(true);
      return;
    }
    const toastId = toastManager.add({
      type: "success",
      title: current
        ? gt`${{ role: saved.name }} saved`
        : gt`${{ role: saved.name }} joined the team`,
      ...(current || !roles.canOperate
        ? {}
        : {
            actionProps: {
              children: gt`Start chat`,
              onClick: () => {
                void roles.open(saved.id, saved).then((opened) => {
                  if (opened) toastManager.close(toastId);
                });
              },
            },
          }),
    });
    if (!current) onCreated?.(saved);
    onClose();
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) void requestClose();
      }}
    >
      {/* React sends portal events to the sidebar, whose own menu would open. */}
      <DialogPopup
        className="max-w-2xl"
        onContextMenu={(event) => event.stopPropagation()}
        {...(finalFocus && { finalFocus })}
      >
        <form
          noValidate
          aria-busy={saving}
          // On a short screen, such as a phone with its keyboard up, the fields need the room more.
          className="flex min-h-0 flex-col contrast-more:light:[--contrast-input:var(--contrast-muted-foreground)] [@media(max-height:32rem)]:*:data-[slot=dialog-footer]:py-2.5 [@media(max-height:32rem)]:*:data-[slot=dialog-header]:py-3"
          onSubmit={(event) => {
            event.preventDefault();
            void submit(event.currentTarget);
          }}
        >
          <DialogHeader>
            <DialogTitle>{current ? gt`Edit ${{ role: current.name }}` : gt`New role`}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            {!current && (
              <RoleTemplates
                selected={template}
                disabled={readOnly}
                onSelect={(next) => void startFrom(next)}
              />
            )}
            {conflict && (
              <div className="grid grid-cols-1 gap-2 rounded-lg border border-warning/40 bg-warning/5 p-3 text-xs">
                <p role="alert">
                  {gt`This role changed while you were editing. Keep your version, or load the saved one.`}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button size="compact" variant="outline" onClick={() => setBase(latest)}>
                    {gt`Keep my version`}
                  </Button>
                  <Button
                    size="compact"
                    variant="ghost-muted"
                    onClick={() => {
                      setBase(latest);
                      setDraft(latest);
                    }}
                  >
                    {gt`Load the saved version`}
                  </Button>
                </div>
              </div>
            )}
            {current && <RoleGuidanceStatus role={current} editing />}
            <RoleFields
              environmentId={environmentId}
              projectId={projectId}
              canChooseAvatar={roles.team?.roleAvatars === true}
              draft={role}
              invalid={checked ? problems : null}
              readOnly={readOnly}
              creating={!current}
              onChange={change}
            />
          </DialogPanel>
          <DialogFooter className="max-sm:flex-row max-sm:flex-wrap max-sm:justify-end">
            {checked && blockedAgent !== null && (
              <p
                role="alert"
                className="me-auto min-w-0 grow basis-full self-center text-xs text-destructive-foreground wrap-anywhere sm:basis-0"
              >
                {gt`${{ agent: blockedAgent }} can't keep the project read-only. Choose another model or permission to save this role.`}
              </p>
            )}
            {failed && !edit.landed && (
              <p
                role="alert"
                className="me-auto min-w-0 grow basis-full self-center text-xs text-destructive-foreground wrap-anywhere sm:basis-0"
              >
                {roles.error ?? gt`The role couldn't be saved. Try again.`}
              </p>
            )}
            <Button variant="outline" disabled={saving} onClick={() => void requestClose()}>
              {gt`Cancel`}
            </Button>
            <Button type="submit" disabled={readOnly || conflict}>
              {saving ? gt`Saving…` : current ? gt`Save role` : gt`Create role`}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
