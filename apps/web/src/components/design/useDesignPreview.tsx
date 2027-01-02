import { useAtomValue } from "@effect/atom-react";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import {
  PREVIEW_URL_MAX_LENGTH,
  type DesignSnapshot,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { use, useId, useState } from "react";

import { openUrlInPreview } from "~/browser/openFileInPreview";
import { usePreviewAvailable } from "~/browser/previewRuntime";
import { useThreadDiscoveredPorts } from "~/portDiscoveryState";
import { useThreadPreviewState } from "~/previewStateStore";
import { useEnvironment } from "~/state/environments";
import { previewEnvironment } from "~/state/preview";
import { useAtomCommand } from "~/state/use-atom-command";
import { useCompareWithDesign } from "../preview/compareWithDesign";
import { designName } from "../preview/designName";
import { PreviewVersionsContext } from "../preview/PreviewVersionsContext";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { canCompareDesign, designServerUrl, localPreviewUrl } from "./DesignPreviewAction.logic";

export interface DesignPreviewStep {
  /** Compares with the running app; otherwise opens the app, so that it can be compared. */
  readonly compares: boolean;
  /** Why Preview can't open here. */
  readonly blocked: string | null;
  readonly opening: boolean;
  /** The project's running server, when one is known. Without it, `run` asks for the address. */
  readonly url: string | null;
  readonly run: () => void;
}

/**
 * The next step from a design to the running app. Draw `dialog` outside any menu that offers the
 * step, since choosing it closes the menu.
 */
export function useDesignPreview(
  threadRef: ScopedThreadRef,
  /** Null offers nothing, as for a draft. */
  snapshot: DesignSnapshot | null,
) {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  const versions = use(PreviewVersionsContext);
  const compare = useCompareWithDesign();
  const offered = versions !== null && compare !== null && snapshot !== null;
  const hasAppVersion = versions !== null && versions.byId.size > 0;
  const preview = useThreadPreviewState(offered && !hasAppVersion ? threadRef : null);
  const compares = offered && canCompareDesign(threadId, hasAppVersion, preview);
  const opens = offered && !compares && !versions.loading;
  const available = usePreviewAvailable(environmentId);
  const connected = useEnvironment(environmentId)?.connection.phase === "connected";
  const allowed = useAtomValue(previewEnvironment.open.permissionAtom(environmentId));
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const ready = opens && available && connected && allowed;
  const servers = useThreadDiscoveredPorts({
    environmentId: ready ? environmentId : null,
    threadId,
  });
  const url = designServerUrl(servers, threadId);
  const inputId = useId();
  const [setup, setSetup] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const open = async (address: string) => {
    if (opening) return;
    const target = localPreviewUrl(address);
    if (!target) {
      setError(gt`Enter a local HTTP or HTTPS address without a username or password.`);
      return;
    }
    setOpening(true);
    setError(null);
    const result = await openUrlInPreview({ threadRef, url: target, openPreview });
    setOpening(false);
    if (result._tag === "Success") setSetup(false);
    else if (!isAtomCommandInterrupted(result)) {
      setError(gt`Preview couldn’t open the page. Check the server and URL, then try again.`);
      if (!setup) setSetup(true);
    }
  };

  const step: DesignPreviewStep | null = compares
    ? { compares, blocked: null, opening: false, url: null, run: () => compare(snapshot.id) }
    : opens
      ? {
          compares,
          blocked: ready
            ? null
            : connected
              ? gt`Open this chat on a computer with Preview access to compare.`
              : gt`Reconnect to open the app in Preview.`,
          opening,
          url,
          run: () => {
            if (url) void open(url);
            else setSetup(true);
          },
        }
      : null;
  const dialog =
    setup && ready ? (
      <Dialog
        open
        onOpenChange={(next) => {
          setSetup(next);
          setError(null);
        }}
      >
        <DialogPopup className="max-w-md">
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void open(String(new FormData(event.currentTarget).get("url") ?? ""));
            }}
          >
            <DialogHeader>
              <DialogTitle>{gt`Open your app in Preview`}</DialogTitle>
              <DialogDescription id={inputId + "-help"}>
                {gt`Start the project’s dev server in Terminal, then paste the page URL. Once it loads, come back to compare it with ${{ name: designName(gt, snapshot) }}.`}
              </DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-1.5 text-sm">
              <label htmlFor={inputId}>{gt`Local page URL`}</label>
              <Input
                id={inputId}
                name="url"
                inputMode="url"
                autoFocus
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                required
                maxLength={PREVIEW_URL_MAX_LENGTH}
                defaultValue={url ?? ""}
                placeholder="http://localhost:5173/"
                readOnly={opening}
                aria-invalid={error !== null}
                aria-describedby={error ? inputId + "-error" : inputId + "-help"}
                onChange={() => setError(null)}
              />
              {error ? (
                <p id={inputId + "-error"} role="alert">
                  {error}
                </p>
              ) : null}
            </div>
            <DialogFooter>
              <DialogClose render={<Button variant="outline" />}>{gt`Cancel`}</DialogClose>
              <Button type="submit" disabled={opening}>
                {opening ? gt`Opening…` : gt`Open in Preview`}
              </Button>
            </DialogFooter>
          </form>
        </DialogPopup>
      </Dialog>
    ) : null;
  return { step, dialog };
}
