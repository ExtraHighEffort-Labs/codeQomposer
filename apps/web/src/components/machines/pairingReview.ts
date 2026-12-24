import { ConnectionOnboarding } from "@t3tools/client-runtime/connection";
import {
  createRuntimeCommand,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthAccessWriteScope,
  AuthAdministrativeClientScopes,
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
  AuthTerminalOperateScope,
  sessionGrantsScope,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import type { PairingReviewInfo } from "./MachinePairing.logic";

type Invitation = { readonly host: string; readonly pairingCode: string };

const checkInvitation = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:connection:review-pairing",
  execute: (input: Invitation) =>
    ConnectionOnboarding.ConnectionOnboarding.pipe(
      Effect.flatMap((onboarding) => onboarding.reviewPairing(input)),
    ),
});

export async function reviewPairing(input: Invitation) {
  const result = await runAtomCommand(appAtomRegistry, checkInvitation, input, {
    reportFailure: false,
  });
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  const { environmentId, label, grant } = result.value;
  if (!grant) return { environmentId, review: null };
  const session = { ...grant, authenticated: true };
  const review: PairingReviewInfo = {
    environmentId,
    label,
    expiresAt: DateTime.formatIso(grant.expiresAt),
    admin: AuthAdministrativeClientScopes.every((scope) => sessionGrantsScope(session, scope)),
    projects:
      sessionGrantsScope(session, AuthOrchestrationReadScope) &&
      sessionGrantsScope(session, AuthFilesystemReadScope),
    commands: sessionGrantsScope(session, AuthTerminalOperateScope),
    manageAccess: sessionGrantsScope(session, AuthAccessWriteScope),
  };
  return { environmentId, review };
}
