import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { useComposerMenuState } from "../chat/useComposerMenuState";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { useEnvironmentsWithScope } from "../../state/session";
import {
  type EnvironmentId,
  resolveEnvironmentMachineKind,
  type SidebarProjectGroupingMode,
} from "@t3tools/contracts";
import { useProjectGroupUpdate, type ProjectGroupUpdate } from "../../hooks/useProjectGroupUpdate";
import { Link, Navigate, useLocation, useNavigate } from "@tanstack/react-router";
import { ArchiveIcon, ChevronLeftIcon, CircleCheckIcon } from "lucide-react";
import { lazy, Suspense, useId, useRef, useState, type ReactNode } from "react";
import { T, useGT, useMessages, plural, part } from "gt-react";

import { persistClientSettingsUpdate, useClientSettings } from "../../hooks/useSettings";
import { derivePhysicalProjectKey } from "@t3tools/client-runtime/state/project-grouping";
import { SCRATCH_PROJECT_TITLE } from "@t3tools/client-runtime/state/scratch-project-title";
import {
  PROJECT_GROUPING_MODE_LABELS,
  withProjectGroupingOverride,
  type SidebarProjectGroupMember,
  type SidebarProjectSnapshot,
} from "../../sidebarProjectGrouping";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { refreshProjectFaviconUrl } from "../../state/assets";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import {
  canPickExternalProjectFavicon,
  ProjectFaviconPickerDialog,
} from "./ProjectFaviconPickerDialog";
import { ProjectActionsSettings } from "./ProjectActionsSettings";
import { ProjectDefaultsSettings } from "./ProjectDefaultsSettings";
import { ProjectRepositoriesSettings } from "./ProjectRepositoriesSettings";
import { ProjectWorktreeLayoutSettings } from "./ProjectWorktreeLayoutSettings";
import {
  defaultProjectIcon,
  hasDefaultProjectIcon,
  projectGroupTitleNeedsUpdate,
  scopeProjectSettingsGroup,
} from "./ProjectSettingsPanel.logic";
import { ProjectSourceControlAccountRow } from "./SourceControlAccountSettings";
import { useSettingsProjectGroups } from "./useSettingsProjectGroups";
import { settingsScopeEnvironmentLabels, settingsScopeProjectMachines } from "./settingsScopeAxis";
import ProjectRemovalReview from "./ProjectRemovalReview";
import { textDirection } from "~/textDirection";

const ProjectIconPickerDialog = lazy(() =>
  import("./ProjectIconPickerDialog").then((module) => ({
    default: module.ProjectIconPickerDialog,
  })),
);

function isGroupingSelection(value: unknown): value is SidebarProjectGroupingMode | "inherit" {
  return (
    value === "inherit" ||
    value === "repository" ||
    value === "repository_path" ||
    value === "separate"
  );
}

// Grouping overrides are client settings, so they stay editable without project write access.
function CheckoutGroupingSelect({ member }: { member: SidebarProjectGroupMember }) {
  const gt = useGT();
  const m = useMessages();
  const overrideKey = derivePhysicalProjectKey(member);
  const globalMode = useClientSettings((settings) => settings.sidebarProjectGroupingMode);
  const selection = useClientSettings(
    (settings) => settings.sidebarProjectGroupingOverrides?.[overrideKey] ?? "inherit",
  );
  return (
    <Select
      value={selection}
      onValueChange={(value) => {
        if (!isGroupingSelection(value)) return;
        persistClientSettingsUpdate((current) => ({
          ...current,
          sidebarProjectGroupingOverrides: withProjectGroupingOverride(
            current.sidebarProjectGroupingOverrides,
            overrideKey,
            value,
          ),
        })).catch((error) => {
          console.error("Failed to save checkout grouping rule", error);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Could not save grouping rule`,
              description:
                error instanceof Error
                  ? (thrownErrorMessage(error, m) ?? error.message)
                  : gt`An error occurred.`,
            }),
          );
        });
      }}
    >
      <SelectTrigger
        size="sm"
        aria-label={gt`Grouping rule for ${{ path: member.workspaceRoot }} on ${{
          environment: member.environmentLabel
            ? `${member.environmentLabel} (${member.environmentId})`
            : member.environmentId,
        }}`}
      >
        <SelectValue>
          {selection === "inherit"
            ? gt`Default (${{ mode: m(PROJECT_GROUPING_MODE_LABELS[globalMode]) }})`
            : m(PROJECT_GROUPING_MODE_LABELS[selection])}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        <SelectItem hideIndicator value="inherit">
          <T>Use global default</T>
        </SelectItem>
        <SelectItem hideIndicator value="repository">
          {m(PROJECT_GROUPING_MODE_LABELS.repository)}
        </SelectItem>
        <SelectItem hideIndicator value="repository_path">
          {m(PROJECT_GROUPING_MODE_LABELS.repository_path)}
        </SelectItem>
        <SelectItem hideIndicator value="separate">
          {m(PROJECT_GROUPING_MODE_LABELS.separate)}
        </SelectItem>
      </SelectPopup>
    </Select>
  );
}

export type ProjectSettingsCategory = "general" | "source-control" | "project";

interface ProjectSelection {
  readonly key: string;
  readonly environmentId: EnvironmentId | null;
  readonly checkoutKey: string | null;
  readonly memberKeys: ReadonlyArray<string>;
}

function sameProjectSelection(a: ProjectSelection | null, b: ProjectSelection): boolean {
  return (
    a !== null &&
    a.key === b.key &&
    a.environmentId === b.environmentId &&
    a.checkoutKey === b.checkoutKey &&
    a.memberKeys.length === b.memberKeys.length &&
    a.memberKeys.every((key, index) => key === b.memberKeys[index])
  );
}

export function ProjectSettingsPanel({
  projectKey,
  environmentId = null,
  checkoutKey = null,
  unavailable,
  scope,
}: {
  projectKey: string;
  environmentId?: EnvironmentId | null;
  checkoutKey?: string | null;
  unavailable?: ReactNode;
  /** Where these settings apply, shown before them. */
  scope?: ReactNode;
}) {
  const gt = useGT();
  const groups = useSettingsProjectGroups();
  const pathname = useLocation({ select: (location) => location.pathname });

  const selected = groups.find((group) => group.projectKey === projectKey) ?? null;
  const members =
    selected?.memberProjects.filter(
      (member) =>
        (environmentId === null || member.environmentId === environmentId) &&
        (checkoutKey === null || member.physicalProjectKey === checkoutKey),
    ) ?? [];

  // Retain group members so grouping-rule changes can follow the project to its new group.
  const [lastSelection, setLastSelection] = useState<ProjectSelection | null>(null);
  if (selected && members.length > 0) {
    const current: ProjectSelection = {
      key: selected.projectKey,
      environmentId,
      checkoutKey,
      memberKeys: members.map((member) => member.physicalProjectKey),
    };
    if (!sameProjectSelection(lastSelection, current)) setLastSelection(current);
  }

  const successor =
    members.length === 0 &&
    lastSelection?.key === projectKey &&
    lastSelection.environmentId === environmentId &&
    lastSelection.checkoutKey === checkoutKey
      ? groups.find((group) =>
          group.memberProjects.some((member) =>
            lastSelection.memberKeys.includes(member.physicalProjectKey),
          ),
        )
      : undefined;
  if (successor) {
    return (
      <Navigate
        to={pathname}
        search={{
          project: successor.projectKey,
          machine: environmentId ?? undefined,
          checkout: checkoutKey ?? undefined,
        }}
        replace
        hashScrollIntoView={false}
      />
    );
  }

  if ((!selected || members.length === 0) && unavailable != null) return unavailable;

  if (!selected) {
    return (
      <SettingsPageContainer>
        <p className="mh-set-empty" role="status">
          {groups.length === 0
            ? gt`Add a project from the sidebar to set it up here.`
            : gt`This project is no longer available.`}
        </p>
      </SettingsPageContainer>
    );
  }
  if (members.length === 0)
    return (
      <SettingsPageContainer>
        <p className="mh-set-empty" role="status">
          <T>This checkout is no longer available in the selected project and environment.</T>
        </p>
      </SettingsPageContainer>
    );
  const scopedGroup = scopeProjectSettingsGroup(selected, members);
  return (
    <ProjectDetail
      key={`${selected.projectKey}:${environmentId ?? "all"}:${checkoutKey ?? "all"}`}
      group={scopedGroup}
      allMembers={selected.memberProjects}
      hasOtherMembers={members.length < selected.memberProjects.length}
      // A matching name never stands in for this project; these are listed as separate.
      sameNamed={groups.filter(
        (group) =>
          group.projectKey !== selected.projectKey && group.displayName === selected.displayName,
      )}
      scope={scope}
    />
  );
}

function ProjectNameField({
  name,
  disabled,
  onRename,
  onDraft,
}: {
  name: string;
  disabled: boolean;
  onRename: (title: string, wasEdited: boolean) => void;
  /** The unsaved name as typed, or null once it is saved or left. */
  onDraft: (title: string | null) => void;
}) {
  const gt = useGT();
  const errorId = useId();
  const edited = useRef(false);
  const [empty, setEmpty] = useState(false);
  return (
    <div className="mh-set-project-field">
      <Input
        size="sm"
        aria-label={gt`Project name`}
        aria-invalid={empty || undefined}
        aria-describedby={empty ? errorId : undefined}
        disabled={disabled}
        defaultValue={name}
        onChange={(event) => {
          edited.current = true;
          setEmpty(false);
          onDraft(event.currentTarget.value);
        }}
        onBlur={(event) => {
          const title = event.currentTarget.value.trim();
          if (!title) {
            setEmpty(true);
            return;
          }
          onDraft(null);
          const wasEdited = edited.current;
          edited.current = false;
          onRename(title, wasEdited);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape" && edited.current) {
            event.preventDefault();
            event.stopPropagation();
            edited.current = false;
            event.currentTarget.value = name;
            setEmpty(false);
            onDraft(null);
          }
        }}
      />
      {empty ? (
        <p id={errorId} role="alert" className="mh-set-project-error">
          <T>Enter a name for this project.</T>
        </p>
      ) : null}
    </div>
  );
}

function useProjectIconNote(project: SidebarProjectSnapshot): string {
  const gt = useGT();
  const icon = project.projectIcon ?? null;
  if (icon?.kind === "lucide") return gt`The ${{ name: icon.name.replaceAll("-", " ") }} icon.`;
  if (icon?.kind === "monogram") return gt`The letters ${{ letters: icon.text }}.`;
  if (icon?.kind === "emoji") return gt`An emoji, ${{ emoji: icon.emoji }}.`;
  return project.faviconPath ?? gt`The repository's own icon, or letters from the name.`;
}

function ProjectDetail({
  group,
  allMembers,
  hasOtherMembers,
  sameNamed,
  scope,
}: {
  group: SidebarProjectSnapshot;
  /** Pin and archive belong to the whole project, even when one machine is picked. */
  allMembers: ReadonlyArray<SidebarProjectGroupMember>;
  hasOtherMembers: boolean;
  sameNamed: ReadonlyArray<SidebarProjectSnapshot>;
  scope: ReactNode;
}) {
  const gt = useGT();
  const navigate = useNavigate({ from: "/settings" });
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { environments } = useEnvironments();
  const environmentById = new Map(
    environments.map((environment) => [environment.environmentId, environment]),
  );

  const editableIds = useEnvironmentsWithScope(allMembers, AuthOrchestrationOperateScope);
  const canEditGroup = group.memberProjects.every((member) =>
    editableIds.has(member.environmentId),
  );
  const filePickerProject =
    group.memberProjects.find(
      (member) => environmentById.get(member.environmentId)?.serverConfig != null,
    ) ?? group.memberProjects[0]!;

  const projectIcon = group.projectIcon ?? null;
  const projectIconNote = useProjectIconNote(group);
  const pickProjectFavicon =
    typeof window !== "undefined" &&
    group.memberProjects.every(
      (member) =>
        member.environmentId === primaryEnvironmentId &&
        canPickExternalProjectFavicon(member.workspaceRoot, navigator.platform),
    )
      ? window.desktopBridge?.pickProjectFavicon
      : undefined;

  const [status, setStatus] = useState<{ tone: "ok" | "busy"; text: string } | null>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);

  const { updateProjectGroup, canOrganizeProjectGroup } = useProjectGroupUpdate();
  const updateAllMembers = (
    input: ProjectGroupUpdate | ((member: SidebarProjectGroupMember) => ProjectGroupUpdate),
    failureTitle: string,
  ) => updateProjectGroup(group.memberProjects, input, failureTitle);
  const canOrganize =
    allMembers.every((member) => editableIds.has(member.environmentId)) &&
    canOrganizeProjectGroup(allMembers);
  const [organizing, setOrganizing] = useState<"pin" | "archive" | null>(null);
  const organize = async (input: ProjectGroupUpdate, failureTitle: string) => {
    const kind = input.archived === undefined ? "pin" : "archive";
    setOrganizing(kind);
    const result = await updateProjectGroup(allMembers, input, failureTitle);
    setOrganizing(null);
    // Said only once every machine acknowledged the change; a failure is reported per machine.
    if (kind !== "archive" || result._tag !== "Success") return;
    setStatus({
      tone: "ok",
      text: input.archived
        ? gt`Archived. ${{ name: group.displayName }} is hidden from project pickers. Its conversations and files are kept.`
        : gt`Unarchived. ${{ name: group.displayName }} is back in project pickers.`,
    });
  };

  const [draftName, setDraftName] = useState<string | null>(null);
  // A repository's account is a setting of its environment, so its checkouts there share one row.
  const accountMembers = group.memberProjects.filter(
    (member, index, members) =>
      members.findIndex((other) => other.environmentId === member.environmentId) === index,
  );

  const renameGroup = async (title: string, wasEdited: boolean) => {
    if (!projectGroupTitleNeedsUpdate(group.memberProjects, title, wasEdited)) return;
    await updateAllMembers({ title }, gt`Failed to rename project`);
  };

  const [faviconPickerOpen, setFaviconPickerOpen] = useComposerMenuState(!canEditGroup);
  const [iconPickerOpen, setIconPickerOpen] = useComposerMenuState(!canEditGroup);
  const [isSavingFavicon, setIsSavingFavicon] = useState(false);
  const savingFaviconRef = useRef(false);
  const setProjectIcon = async (input: Parameters<typeof updateAllMembers>[0]) => {
    if (savingFaviconRef.current) return;
    savingFaviconRef.current = true;
    setIsSavingFavicon(true);
    await updateAllMembers(input, gt`Failed to update project icon`);
    for (const member of group.memberProjects) {
      const update = typeof input === "function" ? input(member) : input;
      if (update.faviconPath === undefined || update.projectIcon) continue;
      refreshProjectFaviconUrl({
        environmentId: member.environmentId,
        cwd: member.workspaceRoot,
        faviconPath: update.faviconPath,
      });
    }
    savingFaviconRef.current = false;
    setIsSavingFavicon(false);
  };

  const hasMultipleCheckouts = group.memberProjects.length > 1;
  const canResetScratchTitle =
    group.memberProjects.every((member) => member.isScratch) &&
    group.memberProjects.some((member) => member.title !== SCRATCH_PROJECT_TITLE);

  const reviewId = useId();
  const reviewOpener = useRef<HTMLElement | null>(null);
  const [review, setReview] = useState<{ checkoutKey: string | null } | null>(null);
  const openReview = (checkoutKey: string | null, opener: HTMLElement) => {
    reviewOpener.current = opener;
    setStatus(null);
    setReview({ checkoutKey });
  };
  const closeReview = () => {
    setReview(null);
    reviewOpener.current?.focus();
  };

  const checkoutItems = group.memberProjects.map((member) => {
    const environment = environmentById.get(member.environmentId);
    const labels = environment
      ? settingsScopeEnvironmentLabels(environment, environments)
      : { primary: member.environmentLabel ?? gt`Environment`, secondary: "" };
    return (
      <div key={member.physicalProjectKey} className="mh-set-item mh-set-project-checkout">
        <EnvironmentMachineIcon
          aria-hidden
          kind={resolveEnvironmentMachineKind(environment?.serverConfig ?? null)}
          className="size-4 shrink-0 text-icon-muted"
        />
        <span className="mh-set-item-body">
          <span className="mh-set-item-title">
            <span className="truncate">{labels.primary}</span>
            {labels.secondary ? (
              <span className="mh-set-quiet truncate">{labels.secondary}</span>
            ) : null}
          </span>
          <span dir="ltr" className="mh-set-item-note">
            {member.workspaceRoot}
          </span>
        </span>
        <span className="mh-set-item-end">
          <CheckoutGroupingSelect member={member} />
          {/* A lone checkout is removed with its project, at the end of the page. */}
          {hasMultipleCheckouts ? (
            <Button
              size="sm"
              variant="ghost-destructive"
              disabled={!editableIds.has(member.environmentId)}
              aria-expanded={review?.checkoutKey === member.physicalProjectKey}
              aria-controls={
                review?.checkoutKey === member.physicalProjectKey ? reviewId : undefined
              }
              onClick={(event) => openReview(member.physicalProjectKey, event.currentTarget)}
              aria-label={gt`Remove checkout ${{ path: member.workspaceRoot }}`}
            >
              {gt({ context: "verb, removes a checkout" })`Remove`}
            </Button>
          ) : null}
        </span>
      </div>
    );
  });
  const removeLabel = hasOtherMembers
    ? group.memberProjects.length > 1
      ? gt`Remove checkouts`
      : gt`Remove checkout`
    : gt`Remove project`;

  const projectReviewOpen = review !== null && review.checkoutKey === null;

  return (
    <>
      <SettingsPageContainer
        title={
          <span className="mh-set-project-title">
            <ProjectFavicon project={group} className="size-6 shrink-0" />
            <span dir={textDirection(group.displayName)}>{group.displayName}</span>
          </span>
        }
        description={gt`Other settings pages stay on this project too, while it is chosen below.`}
        eyebrow={
          <Link
            from="/settings"
            to="/settings/projects"
            search={({ machine }) => ({ project: undefined, machine, checkout: undefined })}
            replace
            className="mh-set-eyebrow"
          >
            <ChevronLeftIcon aria-hidden />
            <T>All projects</T>
          </Link>
        }
      >
        {scope}
        <SettingsSection id="project-overview" title={gt`Project`} hideTitle>
          {!canEditGroup ? (
            <p className="mh-set-hint">
              {group.memberProjects.length > 1
                ? gt`Shared settings require permission to change every checkout in this group.`
                : gt`This connection cannot change this project.`}
            </p>
          ) : null}
          <SettingsRow
            title={gt`Name`}
            description={
              group.memberProjects.length > 1
                ? gt`Every checkout of this project shares it, in the sidebar and in pickers.`
                : gt`Shown in the sidebar and in pickers.`
            }
            resetAction={
              canResetScratchTitle ? (
                <SettingResetButton
                  ariaLabel={gt`Reset project name to default`}
                  disabled={!canEditGroup}
                  onClick={() =>
                    void updateAllMembers(
                      { title: SCRATCH_PROJECT_TITLE },
                      gt`Failed to rename project`,
                    )
                  }
                />
              ) : null
            }
            control={
              <ProjectNameField
                key={`${group.projectKey}:${group.displayName}`}
                name={group.displayName}
                disabled={!canEditGroup}
                onRename={(title, wasEdited) => void renameGroup(title, wasEdited)}
                onDraft={setDraftName}
              />
            }
          />
          <SettingsRow
            title={gt`Icon`}
            description={projectIconNote}
            resetAction={
              group.memberProjects.some((member) => !hasDefaultProjectIcon(member)) ? (
                <SettingResetButton
                  ariaLabel={gt`Reset project icon to default`}
                  disabled={isSavingFavicon || !canEditGroup}
                  onClick={() => void setProjectIcon(defaultProjectIcon)}
                />
              ) : null
            }
            control={
              <>
                <Button
                  size="sm"
                  variant="outline"
                  type="button"
                  disabled={isSavingFavicon || !canEditGroup}
                  onClick={() => setIconPickerOpen(true)}
                >
                  <T>Choose icon</T>
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  type="button"
                  disabled={isSavingFavicon || !canEditGroup}
                  onClick={() => setFaviconPickerOpen(true)}
                >
                  <T>Choose file</T>
                </Button>
              </>
            }
          />
          <IdentityPreview
            group={group}
            name={draftName?.trim() || group.displayName}
            dirty={Boolean(draftName?.trim()) && draftName?.trim() !== group.displayName}
            sameNamed={sameNamed}
          />
          {canOrganize ? (
            <SettingsRow
              title={gt`Pin`}
              description={gt`Pinned projects come first in project pickers.`}
              control={
                <Switch
                  checked={group.pinned}
                  disabled={organizing !== null}
                  onCheckedChange={(checked) =>
                    void organize(
                      { pinned: Boolean(checked) },
                      checked ? gt`Failed to pin project` : gt`Failed to unpin project`,
                    )
                  }
                  aria-label={gt`Pin project`}
                />
              }
            />
          ) : null}
          {accountMembers.map((member) => (
            <ProjectSourceControlAccountRow
              key={member.environmentId}
              environmentId={member.environmentId}
              projectId={member.id}
              environmentLabel={accountMembers.length > 1 ? member.environmentLabel : null}
            />
          ))}
        </SettingsSection>
        <ProjectDefaultsSettings category="project" />
        <ProjectActionsSettings />
        <ProjectRepositoriesSettings members={group.memberProjects} />
        <ProjectWorktreeLayoutSettings members={group.memberProjects} />
        <SettingsSection
          title={gt`Checkouts`}
          description={gt`The folders this project is open from, and how each joins a project in the sidebar. A different rule can move a checkout to another project.`}
        >
          {checkoutItems}
        </SettingsSection>
        <SettingsSection title={canOrganize ? gt`Archive or remove` : gt`Remove`}>
          <p
            ref={statusRef}
            className="s2-c08-status"
            role="status"
            tabIndex={-1}
            data-tone={status?.tone}
          >
            {status ? (
              <>
                {status.tone === "ok" ? <CircleCheckIcon aria-hidden /> : null}
                <span>{status.text}</span>
              </>
            ) : null}
          </p>
          {canOrganize ? (
            <SettingsRow
              title={group.archived ? gt`Unarchive project` : gt`Archive project`}
              description={
                group.archived
                  ? gt`Hidden from pickers. Its conversations and files are kept.`
                  : gt`Hides the project from pickers. Its conversations and files are kept.`
              }
              control={
                <Button
                  size="sm"
                  variant="outline"
                  disabled={organizing !== null}
                  onClick={() =>
                    void organize(
                      { archived: !group.archived },
                      group.archived
                        ? gt`Failed to unarchive project`
                        : gt`Failed to archive project`,
                    )
                  }
                >
                  {organizing === "archive"
                    ? group.archived
                      ? gt`Unarchiving…`
                      : gt`Archiving…`
                    : group.archived
                      ? gt`Unarchive`
                      : gt({ context: "verb, archives a project" })`Archive`}
                </Button>
              }
            />
          ) : null}
          <SettingsRow
            title={removeLabel}
            description={
              hasOtherMembers
                ? gt`Takes the selected machine's checkouts out of codeQomposer and deletes their conversations. Other machines and the files on disk are not touched.`
                : group.memberProjects.length > 1
                  ? gt`${plural(
                      { count: group.memberProjects.length },
                      {
                        other: part`Takes all ${{ count: group.memberProjects.length }} checkouts out of codeQomposer and deletes their conversations on every machine. Files on disk are not touched.`,
                      },
                    )}`
                  : gt`Takes the project out of codeQomposer and deletes its conversations. Files on disk are not touched.`
            }
            control={
              <Button
                size="sm"
                variant="destructive-outline"
                disabled={
                  !group.memberProjects.some((member) => editableIds.has(member.environmentId))
                }
                aria-expanded={projectReviewOpen}
                aria-controls={projectReviewOpen ? reviewId : undefined}
                onClick={(event) =>
                  projectReviewOpen ? closeReview() : openReview(null, event.currentTarget)
                }
              >
                <T>Review removal</T>
              </Button>
            }
          />
          {review && (
            <ProjectRemovalReview
              key={review.checkoutKey ?? ""}
              id={reviewId}
              checkoutKey={review.checkoutKey}
              group={group}
              allMembers={allMembers}
              sameNamed={sameNamed}
              onClose={closeReview}
              onStatus={(next) => {
                setStatus(next);
                if (next?.tone === "busy") statusRef.current?.focus();
              }}
              onRemoved={(members) => {
                setReview(null);
                // Under a machine or checkout filter this page lists only those checkouts.
                if (members.length === group.memberProjects.length) {
                  return navigate({
                    to: "/settings/projects",
                    search: ({ machine }) => ({ project: undefined, machine, checkout: undefined }),
                    replace: true,
                  });
                }
                return undefined;
              }}
            />
          )}
        </SettingsSection>
      </SettingsPageContainer>

      <ProjectFaviconPickerDialog
        key={`${filePickerProject.environmentId}:${filePickerProject.workspaceRoot}:${faviconPickerOpen}`}
        cwd={filePickerProject.workspaceRoot}
        environmentId={filePickerProject.environmentId}
        onOpenChange={setFaviconPickerOpen}
        {...(pickProjectFavicon
          ? { onPickExternal: () => pickProjectFavicon(filePickerProject.workspaceRoot) }
          : {})}
        onSelect={(path) => void setProjectIcon({ faviconPath: path, projectIcon: null })}
        open={faviconPickerOpen && canEditGroup}
        projectName={group.displayName}
      />
      {iconPickerOpen && canEditGroup ? (
        <Suspense fallback={null}>
          <ProjectIconPickerDialog
            current={projectIcon}
            projectName={group.title}
            open
            onOpenChange={setIconPickerOpen}
            onSelect={(icon) => void setProjectIcon({ faviconPath: null, projectIcon: icon })}
          />
        </Suspense>
      ) : null}
    </>
  );
}

/** The project as the sidebar and pickers show it, with the name being typed. */
function IdentityPreview({
  group,
  name,
  dirty,
  sameNamed,
}: {
  group: SidebarProjectSnapshot;
  name: string;
  dirty: boolean;
  sameNamed: ReadonlyArray<SidebarProjectSnapshot>;
}) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const titleId = useId();
  const places = settingsScopeProjectMachines(group, environments).join(", ");
  const others = sameNamed.map((other) => ({
    group: other,
    places: settingsScopeProjectMachines(other, environments).join(", "),
  }));
  return (
    <div className="s2-c08-preview" role="group" aria-labelledby={titleId}>
      <p id={titleId} className="s2-c08-preview-title">
        {dirty ? gt`Preview, not saved yet` : gt`As it appears now`}
      </p>
      <p className="s2-c08-note">
        {gt`Applies to ${{ name: group.displayName }} on ${{ environments: places }}.`}
        {others.length > 0
          ? ` ${gt`${plural(
              { count: others.length },
              {
                one: part`${{
                  projects: others
                    .map((other) => `${other.group.displayName} (${other.places})`)
                    .join(", "),
                }} is a separate project and keeps its own name and icon.`,
                other: part`${{
                  projects: others
                    .map((other) => `${other.group.displayName} (${other.places})`)
                    .join(", "),
                }} are separate projects and keep their own names and icons.`,
              },
            )}`}`
          : null}
      </p>
      <div className="s2-c08-mock">
        <p className="s2-c08-mock-label">
          <T>Sidebar</T>
        </p>
        <div className="s2-c08-side">
          <ProjectFavicon project={group} className="size-4 shrink-0" />
          <span className="s2-c08-side-name">{name}</span>
          {group.archived ? (
            <span className="s2-c08-chip">{gt({ context: "project state" })`Archived`}</span>
          ) : (
            <span className="s2-c08-side-where">{places}</span>
          )}
        </div>
      </div>
      <div className="s2-c08-mock">
        <p className="s2-c08-mock-label">
          <T>Project picker</T>
        </p>
        <ul className="s2-c08-pick">
          {group.archived ? (
            <li className="s2-c08-mock-note">
              <ArchiveIcon aria-hidden />
              <span>
                <T>Hidden from project pickers while archived</T>
              </span>
            </li>
          ) : (
            <li data-current="">
              <ProjectFavicon project={group} className="size-4 shrink-0" />
              <span className="s2-c08-pick-text">
                <span className="s2-c08-pick-name">{name}</span>
                <span className="s2-c08-pick-where">
                  {places}
                  {group.memberProjects.length === 1 ? (
                    <>
                      {" · "}
                      <code dir="ltr">{group.workspaceRoot}</code>
                    </>
                  ) : null}
                </span>
              </span>
            </li>
          )}
          {others
            .filter((other) => !other.group.archived)
            .map((other) => (
              <li key={other.group.projectKey}>
                <ProjectFavicon project={other.group} className="size-4 shrink-0" />
                <span className="s2-c08-pick-text">
                  <span className="s2-c08-pick-name">{other.group.displayName}</span>
                  <span className="s2-c08-pick-where">{other.places}</span>
                </span>
              </li>
            ))}
        </ul>
      </div>
    </div>
  );
}
