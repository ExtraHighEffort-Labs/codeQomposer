import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { PreviewVersion, ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { type ComponentProps, type ReactNode, useState } from "react";

import { designEnvironment } from "~/state/design";
import { useAtomCommand } from "~/state/use-atom-command";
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
import { Spinner } from "../ui/spinner";
import { designName } from "./designName";
import type { DesignReference } from "./designReference.logic";
import { useSaveLivePage } from "./useSaveLivePage";

/** Stands in for Compare until the design and the app both have a picture to show. */
export function DesignCompareSetup({
  threadRef,
  design,
  needs,
  tabId,
  other,
  error,
  onRetry,
  onSaved,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef;
  /** Null once the design is gone. */
  readonly design: DesignReference | null;
  readonly needs: "loading" | "design" | "app";
  /** The tab whose page has to be saved; null takes whatever Preview shows. */
  readonly tabId: string | null;
  /** A page that is saved already, for when the one on screen can't be. */
  readonly other: { readonly path: string; readonly compare: () => void } | null;
  readonly error: string | null;
  readonly onRetry: () => void;
  readonly onSaved: (version: PreviewVersion) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const name = design ? designName(gt, design) : null;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-md">
        {error !== null ? (
          <Step
            title={gt`Compare couldn't open`}
            detail={error}
            action={<Button onClick={onRetry}>{gt`Try again`}</Button>}
          />
        ) : needs === "loading" ? (
          <Step
            title={gt`Opening Compare`}
            detail={gt`Loading the saved pictures…`}
            action={<Spinner aria-hidden="true" />}
          />
        ) : design === null || name === null ? (
          <Step
            title={gt`This design is no longer saved`}
            detail={gt`Choose another saved design to compare the app with.`}
          />
        ) : needs === "design" ? (
          <DrawDesign threadRef={threadRef} design={design} name={name} onDrawn={onRetry} />
        ) : (
          <SaveApp
            threadRef={threadRef}
            name={name}
            tabId={tabId}
            other={other}
            onSaved={onSaved}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}

function Step({
  title,
  detail,
  problem = null,
  action,
}: {
  readonly title: string;
  readonly detail: string;
  readonly problem?: string | null;
  readonly action?: ReactNode;
}) {
  const gt = useGT();
  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{detail}</DialogDescription>
        {problem !== null ? <p role="alert">{problem}</p> : null}
      </DialogHeader>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>{gt`Close`}</DialogClose>
        {action}
      </DialogFooter>
    </>
  );
}

function DrawDesign({
  threadRef,
  design,
  name,
  onDrawn,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly design: DesignReference;
  readonly name: string;
  readonly onDrawn: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, threadId } = threadRef;
  const allowed = useAtomValue(designEnvironment.captureSnapshot.permissionAtom(environmentId));
  const run = useAtomCommand(designEnvironment.captureSnapshot, { reportFailure: false });
  const [drawing, setDrawing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const draw = async () => {
    setDrawing(true);
    setError(null);
    const result = await run({ environmentId, input: { threadId, snapshotId: design.snapshotId } });
    setDrawing(false);
    if (result._tag === "Success") onDrawn();
    else if (!isAtomCommandInterrupted(result))
      setError(
        thrownErrorMessage(squashAtomCommandFailure(result), m) ??
          gt`The picture could not be drawn`,
      );
  };
  return (
    <Step
      title={gt`${{ name }} has no picture to compare`}
      detail={
        allowed
          ? gt`The design itself is safe. Draw it at each screen size to open Compare.`
          : gt`The design itself is safe, but this connection can't draw it.`
      }
      problem={error}
      action={
        allowed ? (
          <Button disabled={drawing} onClick={() => void draw()}>
            {drawing ? <Spinner aria-hidden="true" /> : null}
            {drawing ? gt`Drawing…` : gt`Draw ${{ name }}`}
          </Button>
        ) : null
      }
    />
  );
}

function SaveApp({
  threadRef,
  name,
  tabId,
  other,
  onSaved,
}: Pick<ComponentProps<typeof DesignCompareSetup>, "threadRef" | "tabId" | "other" | "onSaved"> & {
  readonly name: string;
}) {
  const gt = useGT();
  const { blocked, saving, error, save } = useSaveLivePage(threadRef, tabId, onSaved);
  const why =
    tabId === null
      ? gt`Compare puts saved pictures side by side, and the running app has none yet.`
      : gt`Compare puts saved pictures side by side, and the page in Preview has none yet.`;
  return (
    <Step
      title={gt`Save the app to compare it with ${{ name }}`}
      detail={`${why} ${blocked ?? gt`Save the page Preview shows now to open Compare.`}`}
      problem={error}
      action={
        <>
          {other ? (
            <Button variant="outline" disabled={saving} onClick={other.compare}>
              {gt`Compare ${{ page: other.path }} instead`}
            </Button>
          ) : null}
          <Button disabled={saving || blocked !== null} onClick={() => void save()}>
            {saving ? <Spinner aria-hidden="true" /> : null}
            {saving ? gt`Saving…` : gt`Save version`}
          </Button>
        </>
      }
    />
  );
}
