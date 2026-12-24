import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { useGT } from "gt-react";
import { X } from "lucide-react";
import type { ReactNode, RefObject } from "react";
import { Dialog, DialogDescription, DialogTitle } from "../ui/dialog";

export function InboxOverlay({
  title,
  description,
  open,
  close,
  busy,
  opener,
  children,
  actions,
}: {
  title: string;
  description?: ReactNode;
  open: boolean;
  close: () => void;
  busy?: boolean;
  opener?: RefObject<HTMLButtonElement | null>;
  children: ReactNode;
  actions: ReactNode;
}) {
  const gt = useGT();
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) close();
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop className="ib-modal-backdrop" />
        <DialogPrimitive.Viewport className="ib-modal-viewport">
          <DialogPrimitive.Popup
            className="cq-mail ib-modal"
            data-slot="dialog-popup"
            finalFocus={opener ?? true}
          >
            <header className="ib-modal-title">
              <div>
                {description && (
                  <DialogDescription render={<small />}>{description}</DialogDescription>
                )}
                <DialogTitle>{title}</DialogTitle>
              </div>
              <button
                type="button"
                className="ib-ic"
                aria-label={gt`Close`}
                disabled={busy}
                onClick={close}
              >
                <X size={18} aria-hidden />
              </button>
            </header>
            <div className="ib-modal-body">{children}</div>
            <footer className="ib-modal-bottom">{actions}</footer>
          </DialogPrimitive.Popup>
        </DialogPrimitive.Viewport>
      </DialogPrimitive.Portal>
    </Dialog>
  );
}
