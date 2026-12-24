import { T, useGT } from "gt-react";
import { useState } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Spinner } from "../ui/spinner";

export interface ConnectDeviceRevokeRequest {
  readonly title: string;
  /** What revoking does, when the title does not say all of it. */
  readonly description?: string;
  /** The button's name, when it is not plain "Revoke". */
  readonly action?: string;
  /** Offer to require approval first: without it a revoked T3 Connect device signs back in. */
  readonly offersApproval: boolean;
  /** Revokes the device; resolves once the attempt finished, failed or not. */
  readonly revoke: () => Promise<void>;
}

/** Asks before access is taken away, and offers to keep T3 Connect devices from coming back. */
export function RevokeConnectDeviceDialog({
  request,
  onClose,
  requireApproval,
}: {
  readonly request: ConnectDeviceRevokeRequest | null;
  readonly onClose: () => void;
  /** Saves the setting; resolves false when the save failed. */
  readonly requireApproval: () => Promise<boolean>;
}) {
  return (
    <AlertDialog
      open={request !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {request ? (
        <RevokeConnectDeviceDialogPopup
          key={request.title}
          request={request}
          onClose={onClose}
          requireApproval={requireApproval}
        />
      ) : null}
    </AlertDialog>
  );
}

function RevokeConnectDeviceDialogPopup({
  request,
  onClose,
  requireApproval,
}: {
  readonly request: ConnectDeviceRevokeRequest;
  readonly onClose: () => void;
  readonly requireApproval: () => Promise<boolean>;
}) {
  const gt = useGT();
  const [turnOnApproval, setTurnOnApproval] = useState(true);
  const [busy, setBusy] = useState(false);

  const confirm = async () => {
    setBusy(true);
    if (request.offersApproval && turnOnApproval && !(await requireApproval())) {
      setBusy(false);
      return;
    }
    await request.revoke();
    setBusy(false);
    onClose();
  };

  return (
    <AlertDialogPopup>
      <AlertDialogHeader>
        <AlertDialogTitle>{request.title}</AlertDialogTitle>
        <AlertDialogDescription>
          {request.description}
          {request.description && request.offersApproval ? " " : null}
          {request.offersApproval ? (
            <T>
              Approval for new devices is off, so a revoked device signed in to your T3 Connect
              account can connect again on its own.
            </T>
          ) : null}
        </AlertDialogDescription>
        {request.offersApproval ? (
          <label className="mt-2 flex cursor-pointer items-start gap-3 text-left">
            <Checkbox
              className="mt-0.5"
              checked={turnOnApproval}
              disabled={busy}
              onCheckedChange={(checked) => setTurnOnApproval(checked === true)}
            />
            <span className="min-w-0">
              <span className="block text-sm font-medium text-foreground">
                <T>Require approval for new devices</T>
              </span>
              <span className="block text-xs text-muted-foreground">
                <T>The device has to be approved here before it can connect again.</T>
              </span>
            </span>
          </label>
        ) : null}
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogClose disabled={busy} render={<Button variant="outline" disabled={busy} />}>
          <T>Cancel</T>
        </AlertDialogClose>
        <Button variant="destructive" disabled={busy} onClick={() => void confirm()}>
          {busy && <Spinner size="sm" />}
          {request.action ?? gt`Revoke`}
        </Button>
      </AlertDialogFooter>
    </AlertDialogPopup>
  );
}
