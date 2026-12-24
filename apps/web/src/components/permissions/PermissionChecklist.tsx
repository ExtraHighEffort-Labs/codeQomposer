import { T, useGT } from "gt-react";
import { CheckIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { Button } from "../ui/button";

export interface PermissionItem {
  id: string;
  icon: ReactNode;
  title: string;
  description: string;
  granted: boolean;
  onAllow: () => void;
}

export function PermissionChecklist({
  permissions,
  busy = false,
}: {
  permissions: readonly PermissionItem[];
  busy?: boolean;
}) {
  return (
    <div className="divide-y">
      {permissions.map((permission) => (
        <div key={permission.id} className="mh-set-item">
          {permission.icon}
          <div className="mh-set-item-body">
            <p className="mh-set-item-title">{permission.title}</p>
            <p className="mh-set-item-note">{permission.description}</p>
          </div>
          <div className="mh-set-item-end">
            {permission.granted ? (
              <span role="status" className="flex items-center gap-1">
                <CheckIcon className="size-3.5" aria-hidden="true" />
                <T context="permission status">Allowed</T>
              </span>
            ) : (
              <Button size="xs" variant="outline" disabled={busy} onClick={permission.onAllow}>
                <T context="verb, grant a permission">Allow</T>
              </Button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

export function PermissionContinueButton({
  ready,
  busy = false,
  children,
  ...props
}: Omit<ComponentProps<typeof Button>, "disabled"> & { ready: boolean; busy?: boolean }) {
  const gt = useGT();
  return (
    <Button {...props} disabled={!ready || busy}>
      {children ?? gt`Continue`}
    </Button>
  );
}
