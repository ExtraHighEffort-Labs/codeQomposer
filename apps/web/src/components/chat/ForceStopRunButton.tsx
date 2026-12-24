import { AlertDialog } from "@base-ui/react/alert-dialog";
import { useGT } from "gt-react";
import { SquareIcon, XIcon } from "lucide-react";
import { useRef } from "react";

export function ForceStopRunButton({
  disabled,
  onConfirm,
}: {
  disabled: boolean;
  onConfirm: () => void;
}) {
  const gt = useGT();
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <AlertDialog.Root>
      <AlertDialog.Trigger
        render={<button type="button" className="cq-recovery-primary" />}
        disabled={disabled}
      >
        <SquareIcon size={15} aria-hidden />
        {disabled ? gt`Force stopping...` : gt`Force stop`}
      </AlertDialog.Trigger>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="cq-live-backdrop motion-backdrop" />
        <AlertDialog.Viewport className="cq-live-confirm-viewport">
          <AlertDialog.Popup
            className="cq-live-confirm motion-dialog"
            data-slot="alert-dialog-popup"
            initialFocus={cancel}
          >
            <AlertDialog.Close className="cq-live-confirm-x" aria-label={gt`Close`}>
              <XIcon size={16} aria-hidden />
            </AlertDialog.Close>
            <AlertDialog.Title>{gt`Force stop this run?`}</AlertDialog.Title>
            <AlertDialog.Description>
              {gt`This ends the current run. Completed edits and queued messages stay in the conversation.`}
            </AlertDialog.Description>
            <footer>
              <AlertDialog.Close ref={cancel}>{gt`Cancel`}</AlertDialog.Close>
              <AlertDialog.Close
                disabled={disabled}
                onClick={() => {
                  if (!disabled) onConfirm();
                }}
              >
                {gt`Stop immediately`}
              </AlertDialog.Close>
            </footer>
          </AlertDialog.Popup>
        </AlertDialog.Viewport>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
