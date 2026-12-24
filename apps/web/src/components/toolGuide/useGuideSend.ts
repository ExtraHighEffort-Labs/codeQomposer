import { useAtomValue } from "@effect/atom-react";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import {
  deletePendingAttachmentUpload,
  runAttachmentUploadCycle,
  verifyPersistedAttachmentUpload,
} from "@t3tools/client-runtime/state/attachments";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  type AttachmentCreateUploadUrlInput,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  DEFAULT_SERVER_SETTINGS,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";

import { environmentCatalog } from "../../connection/catalog";
import { useStableCallback } from "../../hooks/useStableCallback";
import { readFileAsDataUrl } from "../../lib/imageCompression";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { assetEnvironment } from "../../state/assets";
import { attachmentEnvironment } from "../../state/attachments";
import { useProject } from "../../state/entities";
import { environmentProjects } from "../../state/projects";
import { providersIgnoringCheckedAtAtom, serverEnvironment } from "../../state/server";
import {
  readEnvironmentScope,
  readPreparedConnection,
  useEnvironmentScope,
} from "../../state/session";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import type { GuideArtifact, GuideDraft, GuideRecipient } from "./guide";
import { readGuideArtifact } from "./useGuideArtifacts";
import {
  createGuideSendState,
  executeGuideSend,
  resolveEligibleGuideRecipients,
  resolveGuideSendScopeError,
} from "./useGuideSend.logic";

const UPLOAD_TIMEOUT_MS = 5 * 60_000;
const guideSendState = createGuideSendState();
class GuideUploadError extends Schema.TaggedError<GuideUploadError>()("GuideUploadError", {
  cause: Schema.Defect(),
}) {
  override get message() {
    return "The artifact copy couldn’t be uploaded.";
  }
}

function isEnvironmentConnected(environmentId: EnvironmentId): boolean {
  return Option.exists(
    AsyncResult.value(appAtomRegistry.get(environmentCatalog.stateAtom(environmentId))),
    (state) => state.phase === "connected",
  );
}

function resolveSameOriginUploadUrl(
  environmentId: EnvironmentId,
  relativeUrl: string,
): string | null {
  if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return null;
  const connection = readPreparedConnection(environmentId);
  if (connection === null) return null;
  const resolved = resolveAssetUrl(connection.httpBaseUrl, relativeUrl);
  if (resolved === null) return null;
  try {
    return new URL(resolved).origin === new URL(connection.httpBaseUrl).origin ? resolved : null;
  } catch {
    return null;
  }
}

async function postUploadBlob(input: {
  readonly url: string;
  readonly blob: Blob;
  readonly mimeType: string;
  readonly signal: AbortSignal;
}): Promise<void> {
  const controller = new AbortController();
  const onAbort = () => controller.abort(input.signal.reason);
  if (input.signal.aborted) {
    controller.abort(input.signal.reason);
  } else {
    input.signal.addEventListener("abort", onAbort, { once: true });
  }
  const timer = setTimeout(
    () => controller.abort(new Error("Upload timed out.")),
    UPLOAD_TIMEOUT_MS,
  );
  try {
    const response = await fetch(input.url, {
      method: "POST",
      headers: { "Content-Type": input.mimeType },
      body: input.blob,
      redirect: "error",
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Upload rejected (${response.status}).`);
    }
  } finally {
    clearTimeout(timer);
    input.signal.removeEventListener("abort", onAbort);
  }
}

function releasePendingUpload(environmentId: EnvironmentId, attachmentId: string): void {
  if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
  deletePendingAttachmentUpload({
    registry: appAtomRegistry,
    remove: attachmentEnvironment.remove,
    environmentId,
    attachmentId,
  });
}

async function uploadArtifactCopy(input: {
  readonly environmentId: EnvironmentId;
  readonly upload: AttachmentCreateUploadUrlInput;
  readonly blob: Blob;
}): Promise<string> {
  const result = await Effect.runPromise(
    runAttachmentUploadCycle({
      registry: appAtomRegistry,
      createUploadUrl: attachmentEnvironment.createUploadUrl,
      remove: attachmentEnvironment.remove,
      environmentId: input.environmentId,
      upload: input.upload,
      resolveUploadUrl: (relativeUrl) =>
        resolveSameOriginUploadUrl(input.environmentId, relativeUrl),
      transport: (url) =>
        Effect.tryPromise({
          try: (signal) =>
            postUploadBlob({
              url,
              blob: input.blob,
              mimeType: input.upload.mimeType,
              signal,
            }),
          catch: (cause) => new GuideUploadError({ cause }),
        }),
    }),
  );
  if (result.status === "uploaded") {
    return result.attachmentId;
  }
  if (result.attachmentId !== null) {
    releasePendingUpload(input.environmentId, result.attachmentId);
  }
  if (result.step === "mint") {
    throw new Error("Could not start uploading the artifact copy.", { cause: result.error });
  }
  if (result.step === "resolve-url") {
    throw new Error("The environment is not connected for artifact upload.", {
      cause: result.error,
    });
  }
  throw result.error instanceof Error ? result.error : new Error("Artifact upload failed.");
}

export function useGuideSend(
  ref: ScopedThreadRef,
  shell: EnvironmentThreadShell,
): {
  readonly recipients: readonly GuideRecipient[];
  readonly allowed: boolean;
  readonly send: (draft: GuideDraft, artifact: GuideArtifact | null) => Promise<ThreadId>;
} {
  const hasReadScope = useEnvironmentScope(ref.environmentId, AuthOrchestrationReadScope);
  const hasOperateScope = useEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope);
  const connectionResult = useAtomValue(environmentCatalog.stateAtom(ref.environmentId));
  const isConnected = Option.exists(
    AsyncResult.value(connectionResult),
    (state) => state.phase === "connected",
  );
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(ref.environmentId));
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(ref.environmentId));
  const projectRef = { environmentId: ref.environmentId, projectId: shell.projectId };
  const project = useProject(projectRef);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });

  const recipients = resolveEligibleGuideRecipients({
    providers,
    settings: serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS,
    projectId: shell.projectId,
    managedPolicy: serverConfig?.managedPolicy,
  });

  const scopeError = resolveGuideSendScopeError({
    ref,
    shell,
    project,
    serverConfig,
    hasReadScope,
    hasOperateScope,
    isConnected,
  });
  const allowed = scopeError === null && recipients.length > 0;

  const send = useStableCallback(
    async (draft: GuideDraft, artifact: GuideArtifact | null): Promise<ThreadId> =>
      executeGuideSend(draft, artifact, guideSendState, {
        readGuardContext: () => ({
          ref,
          shell,
          liveShell: appAtomRegistry.get(environmentThreadShells.threadShellAtom(ref)),
          project: appAtomRegistry.get(
            environmentProjects.projectAtom({
              environmentId: ref.environmentId,
              projectId: shell.projectId,
            }),
          ),
          serverConfig: appAtomRegistry.get(serverEnvironment.configValueAtom(ref.environmentId)),
          providers: appAtomRegistry.get(providersIgnoringCheckedAtAtom(ref.environmentId)),
          hasReadScope: readEnvironmentScope(ref.environmentId, AuthOrchestrationReadScope),
          hasOperateScope: readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope),
          isConnected: isEnvironmentConnected(ref.environmentId),
        }),
        readArtifactBytes: readGuideArtifact,
        readBlobAsDataUrl: readFileAsDataUrl,
        verifyPendingUpload: (environmentId, attachmentId) =>
          Effect.runPromise(
            verifyPersistedAttachmentUpload({
              registry: appAtomRegistry,
              createAssetUrl: assetEnvironment.createUrl,
              environmentId,
              attachmentId,
            }),
          ),
        uploadArtifactCopy,
        deletePendingUpload: releasePendingUpload,
        startTurn,
      }),
  );

  return { recipients, allowed, send };
}
