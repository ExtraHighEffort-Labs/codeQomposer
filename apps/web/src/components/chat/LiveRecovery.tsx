import { CircleAlert, X } from "lucide-react";
import type { ReactNode } from "react";

export function LiveRecovery({
  title,
  description,
  icon,
  actions,
  children,
  role = "status",
  dismissLabel,
  onDismiss,
  meta,
}: {
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  role?: "status" | "alert";
  dismissLabel?: string | undefined;
  onDismiss?: (() => void) | undefined;
  meta?: ReactNode;
}) {
  return (
    <div className="cq-recovery" role={role}>
      <div className="cq-recovery-head">
        <span aria-hidden className="cq-recovery-icon">
          {icon ?? <CircleAlert size={17} />}
        </span>
        <strong>{title}</strong>
        {meta && (
          <span className="cq-recovery-meta" aria-live="off">
            {meta}
          </span>
        )}
      </div>
      {description && <div className="cq-recovery-copy">{description}</div>}
      {children}
      {actions && <div className="cq-recovery-actions">{actions}</div>}
      {onDismiss && dismissLabel && (
        <button
          type="button"
          className="cq-recovery-close"
          aria-label={dismissLabel}
          onClick={onDismiss}
        >
          <X size={15} aria-hidden />
        </button>
      )}
    </div>
  );
}
