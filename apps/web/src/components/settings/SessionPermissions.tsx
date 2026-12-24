import { type EnvironmentId, sessionGrantsScope } from "@t3tools/contracts";
import {
  AUTH_SCOPE_OPTIONS,
  sessionPermissionsUnavailableMessage,
} from "@t3tools/shared/authScopeOptions";
import { T, useGT, useMessages } from "gt-react";
import { useEnvironmentSessionState } from "~/state/session";

export function SessionPermissions({
  environmentId,
  connected,
  routeContext = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly connected: boolean;
  readonly routeContext?: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const session = useEnvironmentSessionState(environmentId);
  return connected && !session.hasError && !session.isPending && session.data?.authenticated ? (
    <div className="mh-set-machine-grants">
      <p>
        {routeContext ? (
          <T>
            These permissions apply to your active route. Other routes may have different
            permissions.
          </T>
        ) : (
          <T>What this app may do here, over the connection it uses now.</T>
        )}
      </p>
      <ul>
        {AUTH_SCOPE_OPTIONS.map(({ scope, title }) => (
          <li key={scope}>
            <span>{messages(title)}</span>
            <span>
              {sessionGrantsScope(session.data!, scope)
                ? gt({ context: "permission state" })`Allowed`
                : gt`Not granted`}
            </span>
          </li>
        ))}
      </ul>
    </div>
  ) : (
    <p className="mh-set-hint">
      {sessionPermissionsUnavailableMessage(
        {
          connected,
          failed: session.hasError,
          rejected:
            !session.hasError && !session.isPending && session.data?.authenticated === false,
        },
        messages,
      )}
    </p>
  );
}
