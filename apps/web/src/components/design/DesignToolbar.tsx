import { Toolbar } from "@base-ui/react/toolbar";
import type { DesignBuildStatus } from "@t3tools/client-runtime/state/design-toolbar";
import type { DesignSnapshot, ProjectRole } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ChevronDownIcon, MonitorIcon, SmartphoneIcon, TabletIcon } from "lucide-react";
import { type ComponentProps, type ReactNode, use } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Group, GroupSeparator } from "../ui/group";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { UnifiedPanelContext } from "../UnifiedPanelContext";
import type { DesignDevice } from "./Design.logic";
import { designBuildLabel } from "./designBuildLabel";
import { type DesignSwarm, DesignSwarmChoice } from "./DesignSwarmChoice";
import type { DesignHandoff } from "./useDesignHandoff";

/**
 * The one row of controls above the design. It is a single tab stop; arrow keys move inside it. The
 * tabs of a unified panel already name it.
 */
export function DesignToolbar({
  empty,
  children,
}: {
  /** Nothing to control yet. */
  readonly empty: boolean;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const unified = use(UnifiedPanelContext);
  if (unified && empty) return null;
  const title = gt({ context: "right panel tab: visual prototype" })`Design`;
  return (
    <Toolbar.Root
      aria-label={title}
      className="flex min-h-10 flex-none items-center gap-1.5 border-b border-border bg-card px-2.5 py-1.5"
    >
      {unified ? null : <h2 className="me-1 shrink-0 text-sm font-semibold">{title}</h2>}
      {children}
    </Toolbar.Root>
  );
}

/** A button of the toolbar. It takes what a menu or popover trigger passes to its `render`. */
export function DesignTool({
  hint,
  ...button
}: ComponentProps<typeof Button> & { readonly hint: string }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<Toolbar.Button render={<Button {...button} />} />} />
      <TooltipPopup>{hint}</TooltipPopup>
    </Tooltip>
  );
}

const buildBadge = { building: "run", built: "success", reference: "warning" } as const;

/** Beside the version it describes, whose own button says it in full. */
export function DesignBuildBadge({ status }: { readonly status: DesignBuildStatus }) {
  const gt = useGT();
  return (
    <span aria-hidden="true" className="flex flex-none @max-sm/studio:hidden">
      <Badge variant={buildBadge[status]}>
        {status === "reference" ? gt`Build ref` : designBuildLabel(gt, status)}
      </Badge>
    </span>
  );
}

/** Takes the room the controls leave, and keeps only its spinner when there is little. */
export function DesignToolbarStatus({
  busy,
  children,
}: {
  readonly busy: boolean;
  readonly children: ReactNode;
}) {
  return (
    <span
      className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-muted-foreground"
      role={busy ? "status" : undefined}
    >
      {busy ? <Spinner size="sm" aria-hidden="true" /> : null}
      <span className="truncate @max-2xl/studio:sr-only">{children}</span>
    </span>
  );
}

export function DesignDeviceSwitch({
  device,
  onChange,
}: {
  readonly device: DesignDevice;
  readonly onChange: (device: DesignDevice) => void;
}) {
  const gt = useGT();
  const devices = [
    { id: "desktop", label: gt`Desktop`, icon: MonitorIcon },
    { id: "tablet", label: gt`Tablet`, icon: TabletIcon },
    { id: "phone", label: gt`Phone`, icon: SmartphoneIcon },
  ] as const;
  const choose = (value: unknown) => {
    const chosen = devices.find(({ id }) => id === value);
    if (chosen) onChange(chosen.id);
  };
  const current = devices.find(({ id }) => id === device) ?? devices[0];
  const currentLabel = gt`Design size: ${{ size: current.label }}`;
  return (
    <>
      <ToggleGroup
        className="@max-lg/studio:hidden"
        aria-label={gt`Design size`}
        value={[device]}
        onValueChange={([next]) => choose(next)}
      >
        {devices.map(({ id, label, icon: Icon }) => (
          <Tooltip key={id}>
            <TooltipTrigger render={<Toggle value={id} aria-label={label} />}>
              <Icon aria-hidden="true" />
            </TooltipTrigger>
            <TooltipPopup>{label}</TooltipPopup>
          </Tooltip>
        ))}
      </ToggleGroup>
      <Menu>
        <MenuTrigger
          render={
            <DesignTool
              className="@lg/studio:hidden"
              size="icon-sm"
              variant="ghost-muted"
              hint={currentLabel}
              aria-label={currentLabel}
            />
          }
        >
          <current.icon aria-hidden="true" />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuRadioGroup value={device} onValueChange={choose}>
            {devices.map(({ id, label, icon: Icon }) => (
              <MenuRadioItem key={id} value={id} closeOnClick>
                <span className="flex items-center gap-2">
                  <Icon aria-hidden="true" />
                  {label}
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuPopup>
      </Menu>
    </>
  );
}

/** The one way on from a design: builds what is on screen in the project. */
export function DesignImplement({
  snapshot,
  sending,
  disabled,
  block,
  team,
  buildsHere,
  onImplement,
}: {
  /** The saved version on screen; null for the draft. */
  readonly snapshot: DesignSnapshot | null;
  readonly sending: boolean;
  readonly disabled: boolean;
  /** Why the design can't be built right now. */
  readonly block: string | null;
  readonly team: DesignHandoff | null;
  /** This chat can build it, besides the roles in `team`. */
  readonly buildsHere: boolean;
  /** Without a role, whoever builds by default; null builds it in this chat. */
  readonly onImplement: (role?: ProjectRole | null, designSwarm?: DesignSwarm) => void;
}) {
  const gt = useGT();
  const builder = team?.builders[0] ?? null;
  return (
    <Group className="flex-none">
      <DesignTool
        size="compact"
        aria-label={
          snapshot ? gt`Implement D${{ number: snapshot.number }} in repo` : gt`Implement in repo`
        }
        hint={
          block ??
          (builder
            ? snapshot
              ? gt`Sends D${{ number: snapshot.number }} to ${{ role: builder.name }}, who builds it in your project. This chat stays in Design.`
              : gt`Saves the draft as a version and sends it to ${{ role: builder.name }}, who builds it in your project. This chat stays in Design.`
            : snapshot
              ? gt`The agent builds D${{ number: snapshot.number }} in your project. This chat switches to Code.`
              : gt`The agent builds the draft in your project, saved as a version first. This chat switches to Code.`)
        }
        // Kept pressable, so the reason can be reached by keyboard and shown on tap.
        aria-disabled={block !== null || disabled || undefined}
        aria-description={block ?? undefined}
        onClick={() => onImplement()}
      >
        {sending ? <Spinner aria-hidden="true" /> : null}
        {sending ? (
          gt`Sending…`
        ) : snapshot ? (
          gt`Implement D${{ number: snapshot.number }}`
        ) : (
          <>
            <span className="@max-sm/studio:hidden">{gt`Implement in repo`}</span>
            <span className="@sm/studio:hidden">{gt({
              context: "button, has an agent build a saved design",
            })`Implement`}</span>
          </>
        )}
      </DesignTool>
      {team && builder ? (
        <>
          <GroupSeparator />
          <Menu>
            <MenuTrigger
              render={
                <DesignTool
                  size="compact"
                  hint={gt`Choose who implements the design and how`}
                  aria-label={gt`Choose who implements the design and how`}
                  disabled={block !== null || disabled}
                />
              }
            >
              <ChevronDownIcon aria-hidden="true" />
            </MenuTrigger>
            <MenuPopup align="end">
              {team.builders.map((role) =>
                team.canSwarm(role) ? (
                  <DesignSwarmChoice
                    key={role.id}
                    role={role}
                    onImplement={(designSwarm) => onImplement(role, designSwarm)}
                  />
                ) : (
                  <MenuItem key={role.id} onClick={() => onImplement(role)}>
                    {gt`Send to ${{ role: role.name }}`}
                  </MenuItem>
                ),
              )}
              {buildsHere ? (
                <>
                  <MenuSeparator />
                  <MenuItem onClick={() => onImplement(null)}>
                    {gt`Implement in this chat`}
                  </MenuItem>
                </>
              ) : null}
            </MenuPopup>
          </Menu>
        </>
      ) : null}
    </Group>
  );
}
