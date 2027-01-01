import type { ProjectId, ScopedThreadRef } from "@t3tools/contracts";
import { part, plural, useGT } from "gt-react";
import { use, useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";

import { getDocumentActivity, subscribeDocumentActivity } from "~/lib/documentActivity";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { HiddenThreadContext } from "../chat/backgroundThread";
import { Button } from "../ui/button";
import { useUnreadRoleMessages } from "./useUnreadRoleMessages";

interface RoleChatRef {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
}

/** Whether the person is looking at this window, by the same rule that marks a chat visited. */
function useWindowViewed() {
  const view = useOwnerWindow();
  return useSyncExternalStore(
    (onChange) => subscribeDocumentActivity(onChange, view),
    () => {
      const { visible, focused } = getDocumentActivity(view);
      return visible && focused;
    },
  );
}

/** Marks teammates' messages as read while the person views their chat, wherever it is scrolled. */
export function RoleMessageReceipt({
  threadRef,
  projectId,
  covered,
}: RoleChatRef & { readonly covered: boolean }) {
  const gt = useGT();
  const hidden = use(HiddenThreadContext);
  const viewed = useWindowViewed() && !hidden && !covered;
  const { ids, markRead } = useUnreadRoleMessages(threadRef, projectId);
  const [failed, setFailed] = useState(false);
  const page = ids.length > 0 ? JSON.stringify(ids) : null;
  function acknowledge() {
    void markRead().then((saved) => setFailed(!saved));
  }
  const onViewed = useEffectEvent((_page: string) => acknowledge());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the host what the person has seen as messages arrive or the window comes back
  useEffect(() => {
    if (viewed && page) onViewed(page);
  }, [viewed, page]);
  if (!failed || !page) return null;
  function retry() {
    setFailed(false);
    acknowledge();
  }
  return (
    <div className="mb-2 flex max-w-full flex-wrap items-center justify-end gap-x-2 gap-y-1">
      <p role="alert" className="text-xs text-destructive-foreground">
        {gt`Messages from teammates couldn't be marked as read.`}
      </p>
      <Button size="xs" variant="outline" onClick={retry}>
        {gt`Try again`}
      </Button>
    </div>
  );
}

/** Lets the person clear unread messages from the role's panel. */
export function RoleUnreadMessages({ threadRef, projectId }: RoleChatRef) {
  const gt = useGT();
  const { count, markRead } = useUnreadRoleMessages(threadRef, projectId);
  if (count === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <span>
        {gt`${plural(
          { count },
          {
            one: part`${{ count }} unread message from a teammate`,
            other: part`${{ count }} unread messages from teammates`,
          },
        )}`}
      </span>
      <Button size="xs" variant="outline" onClick={() => void markRead()}>
        {gt`Mark as read`}
      </Button>
    </div>
  );
}
