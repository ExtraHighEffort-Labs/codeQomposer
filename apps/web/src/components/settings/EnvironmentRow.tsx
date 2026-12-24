import {
  type ConnectionTarget,
  connectionRouteId,
  connectionRouteLabelText,
  connectionRoutes,
} from "@t3tools/client-runtime/connection";
import type { DesktopSshEnvironmentTarget, EnvironmentMachineKind } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { mSource, msg, useMessages } from "gt-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import type { EnvironmentPresentation } from "~/state/environments";
import { usePreparedConnection } from "~/state/session";
import { isDesktopLocalConnectionTarget } from "~/connection/desktopLocal";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import type { MessageResolver } from "../../i18n/messages";
import { textDirection } from "~/textDirection";

export function formatDesktopSshTarget(target: DesktopSshEnvironmentTarget): string {
  const host =
    target.port && target.hostname.includes(":") ? `[${target.hostname}]` : target.hostname;
  const authority = target.username ? `${target.username}@${host}` : host;
  return target.port ? `${authority}:${target.port}` : authority;
}

export function environmentTransportLabel(
  environment: EnvironmentPresentation,
  activeTarget: ConnectionTarget | null = null,
  resolve: MessageResolver = mSource,
): string {
  const { entry } = environment;
  if (entry.target._tag === "PrimaryConnectionTarget") return resolve(msg("This machine"));
  const routes = connectionRoutes(entry);
  if (routes.length > 1) {
    const active =
      activeTarget === null
        ? undefined
        : routes.find(
            (route) => connectionRouteId(route.target) === connectionRouteId(activeTarget),
          );
    return active === undefined
      ? connectionRouteLabelText(routes[0]!, resolve)
      : resolve(msg`via ${{ route: connectionRouteLabelText(active, resolve) }}`);
  }
  if (environment.relayManaged) return resolve(msg("Hosted relay"));
  if (isDesktopLocalConnectionTarget(entry.target)) return "WSL";
  if (
    entry.target._tag === "SshConnectionTarget" &&
    Option.isSome(entry.profile) &&
    entry.profile.value._tag === "SshConnectionProfile"
  ) {
    return `SSH ${formatDesktopSshTarget(entry.profile.value.target)}`;
  }
  return environment.displayUrl ?? resolve(msg("Remote link"));
}

export function useEnvironmentTransportLabel(environment: EnvironmentPresentation): string {
  const prepared = usePreparedConnection(environment.environmentId);
  const resolve = useMessages();
  return environmentTransportLabel(
    environment,
    environment.connection.phase === "connected" && prepared._tag === "Some"
      ? prepared.value.target
      : null,
    resolve,
  );
}

export function EnvironmentTransportLabel(props: {
  readonly environment: EnvironmentPresentation;
}) {
  return useEnvironmentTransportLabel(props.environment);
}

export function EnvironmentRow({
  kind,
  label,
  subtitle,
  below,
  detail,
  dimmed = false,
  className,
  children,
}: {
  readonly kind: EnvironmentMachineKind;
  readonly label: string;
  readonly subtitle: ReactNode;
  readonly below?: ReactNode;
  readonly detail?: ReactNode;
  readonly dimmed?: boolean;
  readonly className?: string;
  readonly children?: ReactNode;
}) {
  return (
    <div className={cn("mh-set-machine", className)}>
      <div className="mh-set-item">
        <EnvironmentMachineIcon aria-hidden kind={kind} className="size-4 text-icon-muted" />
        <div className="mh-set-item-body">
          {/* Only the name dims, so what a switched-off machine's controls do stays readable. */}
          <p className="mh-set-item-title" data-off={dimmed ? "" : undefined}>
            <span className="min-w-0 text-left" dir={textDirection(label)}>
              {label}
            </span>
          </p>
          <div className="mh-set-item-note">{subtitle}</div>
          {below}
        </div>
        {children ? <div className="mh-set-item-end">{children}</div> : null}
      </div>
      {detail ? <div className="mh-set-machine-detail">{detail}</div> : null}
    </div>
  );
}
