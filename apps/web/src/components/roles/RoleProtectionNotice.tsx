import { resolveProviderInstanceDisplayNames } from "@t3tools/client-runtime/state/provider-instance-display";
import { roleProtection, type RoleRequirement } from "@t3tools/client-runtime/state/roles";
import type { ServerProvider } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ShieldCheckIcon, TriangleAlertIcon } from "lucide-react";

import type { ProviderNotice } from "./roleProtection.logic";

/** Null for an agent that fully meets the requirement. */
export function useRoleProtectionText() {
  const gt = useGT();
  return (
    provider: ServerProvider,
    requirement: RoleRequirement,
    displayName?: string,
  ): ProviderNotice | null => {
    const protection = roleProtection(provider, requirement);
    if (protection === "enforced") return null;
    const agent =
      displayName ?? resolveProviderInstanceDisplayNames([provider])[0] ?? provider.instanceId;
    if (protection === "checked") {
      return {
        blocked: false,
        message: gt`codeQomposer refuses the changes ${{ agent }} asks to make. Changes without a prompt are still possible.`,
      };
    }
    return {
      blocked: true,
      message:
        requirement === "read-only"
          ? gt`${{ agent }} can't keep the project read-only, which this role needs.`
          : gt`${{ agent }} can't be used for Design here. Choose another agent.`,
    };
  };
}

/** Says how well an agent holds a role's limits. Render it only while the role has them. */
export function RoleProtectionNotice({
  provider,
  requirement = "read-only",
}: {
  readonly provider: ServerProvider | undefined;
  readonly requirement?: RoleRequirement;
}) {
  const describe = useRoleProtectionText();
  const notice = provider ? describe(provider, requirement) : null;
  if (!provider || !notice) return null;
  const Icon = notice.blocked ? TriangleAlertIcon : ShieldCheckIcon;
  return (
    <p
      role="status"
      data-role-protection={notice.blocked ? "unavailable" : "checked"}
      className={`flex min-w-0 items-start gap-1.5 text-xs ${notice.blocked ? "text-warning-foreground" : "text-muted-foreground"}`}
    >
      <Icon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0 wrap-anywhere">
        {notice.message}
        {notice.blocked && provider.design?.detail && <> {provider.design.detail}</>}
      </span>
    </p>
  );
}
