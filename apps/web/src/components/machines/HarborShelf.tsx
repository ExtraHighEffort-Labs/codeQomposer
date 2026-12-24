/* oxlint-disable shadcn/no-unknown-classes -- Scoped styling lives in HarborShelf.css. */
import { useGT } from "gt-react";

import "./HarborShelf.css";
import {
  CatchupShelf,
  HostShelf,
  OfflineShelf,
  RoutesShelf,
  SwitchShelf,
} from "./HarborShelfPanels";
import type { HarborProps } from "./HarborTypes";

function shelfLabel(screen: HarborProps["screen"], gt: ReturnType<typeof useGT>): string {
  switch (screen) {
    case "offline":
      return gt`Offline recovery controls`;
    case "routes":
      return gt`Route selection and retry controls`;
    case "switch":
      return gt`Device transfer controls`;
    case "host":
      return gt`Host activity and draft controls`;
    case "catchup":
      return gt`Catch-up and approval controls`;
  }
}

export function HarborShelf(props: HarborProps) {
  const gt = useGT();

  return (
    <section
      className="hs-shelf"
      data-harbor-shelf={props.screen}
      aria-label={shelfLabel(props.screen, gt)}
    >
      {props.screen === "offline" ? (
        <OfflineShelf {...props} />
      ) : props.screen === "routes" ? (
        <RoutesShelf {...props} />
      ) : props.screen === "switch" ? (
        <SwitchShelf {...props} />
      ) : props.screen === "host" ? (
        <HostShelf {...props} />
      ) : (
        <CatchupShelf {...props} />
      )}
    </section>
  );
}
