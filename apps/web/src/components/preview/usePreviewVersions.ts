import { RegistryContext } from "@effect/atom-react";
import type {
  EnvironmentId,
  PreviewVersion,
  PreviewVersionSaveInput,
  ScopedThreadRef,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { useMessages } from "gt-react";
import { useContext, useEffect } from "react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useServerConfigs } from "~/state/entities";
import { previewVersionEnvironment } from "~/state/previewVersions";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

const NO_VERSIONS: readonly PreviewVersion[] = [];

/**
 * A thread's saved versions, newest first and without images. Every caller shares one read,
 * which re-reads after a save here, a finished run, a reconnect and a return to the window.
 */
export function usePreviewVersions(ref: ScopedThreadRef | null): {
  readonly versions: readonly PreviewVersion[];
  readonly loading: boolean;
  readonly error: string | null;
  readonly refresh: () => void;
} {
  const query = useEnvironmentQuery(
    ref === null
      ? null
      : previewVersionEnvironment.list({
          environmentId: ref.environmentId,
          input: { threadId: ref.threadId },
        }),
  );
  return {
    versions: query.data?.versions ?? NO_VERSIONS,
    loading: query.isPending && query.data === null,
    error: query.isPending ? null : query.error,
    refresh: query.refresh,
  };
}

/** One version's image, read when first shown and kept in a small shared cache. `null` reads nothing. */
export function usePreviewVersionImage(
  ref: ScopedThreadRef,
  id: string | null,
): {
  readonly src: string | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly retry: () => void;
} {
  const registry = useContext(RegistryContext);
  const atom =
    id === null
      ? null
      : previewVersionEnvironment.image({
          environmentId: ref.environmentId,
          input: { threadId: ref.threadId, id },
        });
  const query = useEnvironmentQuery(atom);
  const src = query.data?.src ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds a shown image in the registry's bounded cache after this reader leaves
  useEffect(() => {
    if (atom !== null && src !== null)
      previewVersionEnvironment.keepImage(registry, atom, src.length);
  }, [registry, atom, src]);
  return {
    src,
    loading: query.isPending && src === null,
    error: query.isPending ? null : query.error,
    retry: query.refresh,
  };
}

/** Whether this machine can be told which versions its storage limit must spare. */
export const useCanKeepPreviewVersions = (environmentId: EnvironmentId) =>
  useServerConfigs().get(environmentId)?.environment.capabilities.previewVersionKeep === true;

/** Stops the storage limit from removing these versions while an open comparison shows them. */
export function useHeldPreviewVersions(environmentId: EnvironmentId, ids: readonly string[]) {
  const supported = useCanKeepPreviewVersions(environmentId);
  useEnvironmentQuery(
    supported && ids.length > 0
      ? previewVersionEnvironment.hold({ environmentId, input: { ids } })
      : null,
  );
}

/** A version as the shown list last read it. Read only while a list is shown, or it reads anew. */
export function readListedPreviewVersion(ref: ScopedThreadRef, id: string): PreviewVersion | null {
  const listed = appAtomRegistry.get(
    previewVersionEnvironment.list({
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId },
    }),
  );
  return (
    Option.getOrNull(AsyncResult.value(listed))?.versions.find((version) => version.id === id) ??
    null
  );
}

export type SavePreviewVersion = (
  input: PreviewVersionSaveInput,
  options?: { readonly signal?: AbortSignal },
) => Promise<PreviewVersion>;

/**
 * Saves a finished run's version, or adds an extra size to it. Rejects with the server's
 * one-sentence reason as the message; aborting `signal` stops waiting and, once nobody else
 * waits on the same save, the save itself.
 */
export function useSavePreviewVersion(ref: ScopedThreadRef): SavePreviewVersion {
  const m = useMessages();
  const save = useAtomCommand(previewVersionEnvironment.save, { reportFailure: false });
  return async (input, options) => {
    const result = await save(
      { environmentId: ref.environmentId, input },
      { signal: options?.signal },
    );
    if (result._tag === "Success") return result.value;
    throw new Error(formatEnvironmentQueryError(result.cause, m), {
      cause: Cause.squash(result.cause),
    });
  };
}
