import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import type {
  AssetResource,
  OrchestrationV2ThreadProjection,
  ScopedThreadRef,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { assetEnvironment } from "~/state/assets";
import { previewVersionEnvironment } from "~/state/previewVersions";
import { readPreparedConnection } from "~/state/session";
import { usePreviewVersions } from "../preview/usePreviewVersions";
import type { GuideArtifact } from "./guide";
import {
  collectGuideArtifacts,
  decodePreviewDataUrl,
  parseToolImageArtifactId,
  resolveArtifactBlobMime,
  safeAttachmentMimeParam,
  validateSameOriginAssetUrl,
} from "./useGuideArtifacts.logic";

const ARTIFACT_FETCH_TIMEOUT_MS = 60_000;

export function useGuideArtifacts(
  ref: ScopedThreadRef,
  thread: OrchestrationV2ThreadProjection | null,
  agent: string,
) {
  const { versions, loading, error, refresh } = usePreviewVersions(
    thread?.thread.id === ref.threadId ? ref : null,
  );
  const artifacts = collectGuideArtifacts({ ref, thread, agent, previewVersions: versions });
  return { artifacts, loading, error, refresh };
}

async function fetchEnvironmentAssetBlob(
  ref: ScopedThreadRef,
  resource: AssetResource,
  item: GuideArtifact,
): Promise<Blob> {
  const connection = readPreparedConnection(ref.environmentId);
  if (connection === null) {
    throw new Error("The environment for this artifact is not connected.");
  }
  const minted = await executeAtomQuery(
    appAtomRegistry,
    assetEnvironment.createUrl({
      environmentId: ref.environmentId,
      input: { resource },
    }),
    { label: "guide artifact asset", reportFailure: false },
  );
  if (minted._tag !== "Success") {
    throw new Error("This artifact is no longer available.", {
      cause: Cause.squash(minted.cause),
    });
  }
  const validated = validateSameOriginAssetUrl(connection.httpBaseUrl, minted.value.relativeUrl);
  if (validated === null) {
    throw new Error("The artifact URL does not belong to the selected environment.");
  }
  const resolved = resolveAssetUrl(connection.httpBaseUrl, minted.value.relativeUrl);
  if (resolved === null || resolved !== validated) {
    throw new Error("The artifact URL does not belong to the selected environment.");
  }
  // redirect: "error" blocks server redirects from escaping the authenticated environment origin.
  const response = await fetch(resolved, {
    redirect: "error",
    signal: AbortSignal.timeout(ARTIFACT_FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Failed to read artifact (HTTP ${response.status}).`);
  }
  const buffer = await response.arrayBuffer();
  const mime = resolveArtifactBlobMime(response.headers.get("content-type"), item.mime, item.kind);
  return new Blob([buffer], { type: mime });
}

export async function readGuideArtifact(ref: ScopedThreadRef, item: GuideArtifact): Promise<Blob> {
  if (item.attachmentId !== null) {
    const mimeType = safeAttachmentMimeParam(item.mime);
    return fetchEnvironmentAssetBlob(
      ref,
      {
        _tag: "attachment",
        attachmentId: item.attachmentId,
        disposition: "attachment",
        ...(mimeType !== undefined ? { mimeType } : {}),
      },
      item,
    );
  }

  if (item.previewId !== null) {
    const result = await executeAtomQuery(
      appAtomRegistry,
      previewVersionEnvironment.image({
        environmentId: ref.environmentId,
        input: { threadId: ref.threadId, id: item.previewId },
      }),
      { label: "guide artifact preview", reportFailure: false },
    );
    if (result._tag !== "Success") {
      throw new Error("This saved preview is no longer available.", {
        cause: Cause.squash(result.cause),
      });
    }
    return decodePreviewDataUrl(result.value.src);
  }

  const toolImage = parseToolImageArtifactId(item.originalId ?? item.id);
  // An inherited turn can reference an image stored on its original thread.
  if (toolImage !== null) {
    return fetchEnvironmentAssetBlob(
      ref,
      {
        _tag: "tool-output-image",
        threadId: toolImage.threadId,
        itemId: toolImage.itemId,
        index: toolImage.index,
      },
      item,
    );
  }

  if (item.text !== null) {
    const mime = resolveArtifactBlobMime(null, item.mime, item.kind);
    return new Blob([item.text], { type: mime });
  }

  throw new Error("This artifact has no readable content.");
}
