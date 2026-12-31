import {
  deliveredHandoffId,
  isIncomingHandoff,
  unreadHandoffs,
} from "@t3tools/client-runtime/state/role-handoffs";
import {
  type MessageId,
  type ProjectId,
  ROLE_HANDOFF_PAGE_SIZE,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { part, plural, useGT } from "gt-react";
import { useRef, useState } from "react";

import { useThreadWorkspace } from "~/state/entities";
import { useFeatures } from "~/state/features";
import { Button } from "../ui/button";
import { useRoles } from "./useRoles";

/** Marks a teammate's message as read once the person has it on screen. */
export function RoleMessageReceipt({
  threadRef,
  messageId,
}: {
  readonly threadRef: ScopedThreadRef | null;
  readonly messageId: MessageId;
}) {
  const handoffId = deliveredHandoffId(messageId);
  return threadRef && handoffId ? (
    <ThreadReceipt key={handoffId} threadRef={threadRef} handoffId={handoffId} />
  ) : null;
}

function ThreadReceipt({
  threadRef,
  handoffId,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly handoffId: string;
}) {
  const features = useFeatures(threadRef.environmentId);
  const projectId = useThreadWorkspace(threadRef)?.projectId;
  return features.roles && projectId ? (
    <UnreadReceipt threadRef={threadRef} handoffId={handoffId} projectId={projectId} />
  ) : null;
}

function UnreadReceipt({
  threadRef,
  handoffId,
  projectId,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly handoffId: string;
  readonly projectId: ProjectId;
}) {
  const gt = useGT();
  const roles = useRoles({ ...threadRef, projectId });
  const [failed, setFailed] = useState(false);
  // Every render watches the message again, so one that failed waits for the person to retry it.
  const asked = useRef(false);
  const handoff = roles.team?.handoffs.find(({ id }) => id === handoffId);
  if (
    !handoff ||
    handoff.read ||
    !isIncomingHandoff(handoff, threadRef.threadId) ||
    !roles.canMarkRead
  ) {
    return null;
  }
  async function markRead() {
    asked.current = true;
    setFailed(false);
    setFailed(!(await roles.markRead([handoffId])));
  }
  return (
    <>
      <div className="relative w-full">
        <SeenMarker
          onSeen={() => {
            if (!asked.current) void markRead();
          }}
        />
      </div>
      {failed && (
        <div className="flex max-w-full flex-wrap items-center justify-end gap-x-2 gap-y-1">
          <p role="alert" className="text-xs text-destructive-foreground">
            {gt`This message couldn't be marked as read.`}
          </p>
          <Button size="xs" variant="outline" onClick={() => void markRead()}>
            {gt`Try again`}
          </Button>
        </div>
      )}
    </>
  );
}

/** Clears messages the timeline may never show, such as one removed from the queue. */
export function RoleUnreadMessages({
  threadRef,
  projectId,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
}) {
  const gt = useGT();
  const roles = useRoles({ ...threadRef, projectId });
  const unread = unreadHandoffs(roles.team?.handoffs ?? [], threadRef.threadId);
  if (unread.length === 0 || !roles.canMarkRead) return null;
  const ids = unread.slice(0, ROLE_HANDOFF_PAGE_SIZE).map(({ id }) => id);
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <span>
        {gt`${plural(
          { count: unread.length },
          {
            one: part`${{ count: unread.length }} unread message from a teammate`,
            other: part`${{ count: unread.length }} unread messages from teammates`,
          },
        )}`}
      </span>
      <Button size="xs" variant="outline" onClick={() => void roles.markRead(ids)}>
        {gt`Mark as read`}
      </Button>
    </div>
  );
}

/** Calls `onSeen` once, when `node` is on screen in a visible window. */
function watchUntilSeen(node: HTMLElement, onSeen: () => void) {
  const { ownerDocument } = node;
  let onScreen = false;
  const observer = new IntersectionObserver(
    (entries) => {
      onScreen = (entries.at(-1)?.intersectionRatio ?? 0) >= 0.9;
      check();
    },
    { threshold: 0.9 },
  );
  function stop() {
    observer.disconnect();
    ownerDocument.removeEventListener("visibilitychange", check);
  }
  function check() {
    if (!onScreen || ownerDocument.visibilityState !== "visible") return;
    stop();
    onSeen();
  }
  observer.observe(node);
  ownerDocument.addEventListener("visibilitychange", check);
  return stop;
}

function SeenMarker({ onSeen }: { readonly onSeen: () => void }) {
  return (
    <span
      ref={(node) => (node ? watchUntilSeen(node, onSeen) : undefined)}
      aria-hidden
      className="pointer-events-none absolute inset-x-0 top-0 h-6"
    />
  );
}
