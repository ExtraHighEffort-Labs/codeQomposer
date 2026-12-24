import type { DesktopFirstLightInfo } from "@t3tools/contracts";
import { useEffect, useState } from "react";

export function useFirstLightInfo() {
  const [info, setInfo] = useState<DesktopFirstLightInfo | null | undefined>(undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the native host identifies installed private preview builds
  useEffect(() => {
    let active = true;
    const request = window.desktopBridge?.getFirstLightInfo?.();
    if (request)
      void request
        .catch(() => null)
        .then((next) => {
          if (active) setInfo(next);
        });
    return () => {
      active = false;
    };
  }, []);
  return window.desktopBridge?.getFirstLightInfo ? info : null;
}
