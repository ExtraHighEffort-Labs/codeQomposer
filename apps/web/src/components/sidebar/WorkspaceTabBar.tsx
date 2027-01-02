import { resolveWorkspaceTab } from "@t3tools/client-runtime/state/workspaceNavigation";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { InboxIcon, MessagesSquareIcon } from "lucide-react";
import type { ReactNode } from "react";

import { HarnessMark } from "../HarnessMark";
import { holdTabBarThroughPress } from "./tabBarHold";
import { useNeedsYou } from "./useNeedsYou";
import { useWorkspaceNavigation } from "./useWorkspaceNavigation";
import "./PostcardChrome.css";

function TabItem(props: {
  caption: string;
  current: boolean;
  description?: string | undefined;
  badge?: string | null;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="cq-tabbar-item"
      aria-current={props.current ? "page" : undefined}
      aria-description={props.description}
      onClick={props.onClick}
    >
      {props.children}
      {props.badge ? (
        <b className="mh-count-you" aria-hidden>
          {props.badge}
        </b>
      ) : null}
      <span>{props.caption}</span>
    </button>
  );
}

/** Phone tabs under Home and the lists. Any other page, a chat above all, has the whole screen. */
export function WorkspaceTabBar() {
  const tab = useLocation({
    select: ({ pathname, hash, search }) =>
      resolveWorkspaceTab({ pathname, hash, view: search.view }),
  });
  return tab && <WorkspaceTabs tab={tab} />;
}

function WorkspaceTabs({ tab }: { tab: NonNullable<ReturnType<typeof resolveWorkspaceTab>> }) {
  const gt = useGT();
  const navigate = useNavigate();
  const go = useWorkspaceNavigation();
  const needsYou = useNeedsYou();
  return (
    <nav
      ref={holdTabBarThroughPress}
      aria-label={gt`Workspace`}
      className="cq-tabbar"
      data-postcard-chrome="rail"
    >
      <TabItem
        caption={gt`Home`}
        current={tab === "home"}
        onClick={() => {
          if (tab !== "home") go("landing");
        }}
      >
        <HarnessMark />
      </TabItem>
      <TabItem
        caption={gt`Chats`}
        current={tab === "chats"}
        onClick={() => void navigate({ to: "/runs", search: { view: "history" } })}
      >
        <MessagesSquareIcon aria-hidden />
      </TabItem>
      <TabItem
        caption={gt`Needs you`}
        current={tab === "needs-you"}
        badge={needsYou.badge}
        description={needsYou.description}
        onClick={() => void navigate({ to: "/runs", search: { view: "needs-you" } })}
      >
        <InboxIcon aria-hidden />
      </TabItem>
    </nav>
  );
}
