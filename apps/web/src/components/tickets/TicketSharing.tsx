import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ThreadId, TicketBoards, TicketState } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useId, useState } from "react";

import { useQuietThreadShell } from "~/state/entities";
import { formatEnvironmentQueryError } from "~/state/query";
import { ticketEnvironment } from "~/state/tickets";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { TicketThreadLink } from "./TicketThreadLink";
import type { TicketTarget } from "./TicketsPanel.logic";
import { pickSwarm } from "./useTickets";

function useChatTitle({ threadRef }: Pick<TicketTarget, "threadRef">, threadId: ThreadId) {
  const gt = useGT();
  const shell = useQuietThreadShell(scopeThreadRef(threadRef.environmentId, threadId));
  return shell?.title || gt`Closed chat`;
}

/** Chooses between the project's Swarms. Hidden while there is only one to show. */
export function SwarmPicker({
  viewer,
  shown,
  swarms,
}: {
  readonly viewer: TicketTarget;
  readonly shown: ThreadId;
  readonly swarms: TicketBoards;
}) {
  const gt = useGT();
  const boards = swarms.boards.filter((board) => board.available);
  const current = boards.find((board) => board.threadId === shown);
  if (boards.length < 2 || !current) return null;
  return (
    <Select
      value={shown}
      onValueChange={(threadId) => {
        if (threadId !== null) pickSwarm(viewer, threadId);
      }}
    >
      <SelectTrigger aria-label={gt`Swarm to show`} size="sm">
        <SelectValue>
          <bdi className="truncate">{current.title}</bdi>
        </SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {boards.map((board) => (
          <SelectItem key={board.threadId} value={board.threadId}>
            <bdi className="truncate">{board.title}</bdi>{" "}
            <span className="text-muted-foreground">
              {board.threadId === swarms.current
                ? gt`Shared`
                : board.open
                  ? gt`In progress`
                  : gt`Finished`}
            </span>
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function SpecWriter({
  target,
  threadId,
  disabled,
  onRemove,
}: {
  readonly target: TicketTarget;
  readonly threadId: ThreadId;
  readonly disabled: boolean;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const title = useChatTitle(target, threadId);
  return (
    <li className="flex items-center gap-2">
      <bdi className="min-w-0 flex-1 truncate">{title}</bdi>
      <Button
        size="compact"
        variant="ghost-muted"
        disabled={disabled}
        aria-label={gt`Stop ${{ title }} from editing the spec`}
        onClick={onRemove}
      >
        {gt`Remove`}
      </Button>
    </li>
  );
}

/** Who leads a Swarm, whether the project shares it and which other chats can edit its spec. */
export function TicketSharing({
  target,
  board,
  swarms,
}: {
  readonly target: TicketTarget;
  readonly board: TicketState;
  readonly swarms: TicketBoards;
}) {
  const gt = useGT();
  const id = useId();
  const resolve = useMessages();
  const { projectId, threadRef, viewerRef } = target;
  const { environmentId, threadId } = threadRef;
  const lead = useChatTitle(target, threadId);
  const allowed = useAtomValue(ticketEnvironment.share.permissionAtom(environmentId));
  const share = useAtomCommand(ticketEnvironment.share, { reportFailure: false });
  const specAccess = useAtomCommand(ticketEnvironment.specAccess, { reportFailure: false });
  const transfer = useAtomCommand(ticketEnvironment.transfer, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const shared = swarms.current === threadId;
  const writers = board.specWriters ?? [];
  const viewer = viewerRef?.threadId;
  const started = board.tickets.some((ticket) => ticket.childThreadId);
  const viewerLeads = swarms.boards.some((item) => item.threadId === viewer);

  async function run(command: () => ReturnType<typeof share>) {
    setBusy(true);
    const result = await command();
    setBusy(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: formatEnvironmentQueryError(result.cause, resolve),
      });
    }
  }
  const allow = (writerThreadId: ThreadId, next: boolean) =>
    run(() => specAccess({ environmentId, input: { threadId, writerThreadId, allowed: next } }));

  return (
    <section aria-label={gt`Sharing`} className="rounded-lg border bg-card text-xs">
      <Collapsible>
        <CollapsibleTrigger className="group flex min-h-9 w-full min-w-0 items-center gap-2 rounded-lg px-3 text-start hover:bg-muted/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring pointer-coarse:min-h-11">
          <span className="shrink-0 font-medium">
            {shared ? gt`Shared with this project` : gt`Not shared`}
          </span>
          <span className="min-w-0 truncate text-muted-foreground">
            {viewer ? gt`Led by ${{ lead }}` : gt`This chat leads`}
          </span>
          <ChevronRightIcon
            aria-hidden="true"
            className="ms-auto size-3.5 shrink-0 text-muted-foreground motion-chevron group-hover:text-foreground group-data-panel-open:rotate-90 rtl:rotate-180"
          />
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <div className="grid grid-cols-1 gap-3 border-t px-3 py-2.5">
            <p className="text-muted-foreground">
              {gt`Everyone with access to this project can see the Swarm. Only its Lead starts tasks and verifies them.`}
            </p>
            {!shared && allowed && (
              <div className="grid grid-cols-1 justify-items-start gap-1.5">
                <Button
                  size="compact"
                  variant="outline"
                  disabled={busy}
                  aria-describedby={`${id}-share`}
                  onClick={() =>
                    void run(() =>
                      share({
                        environmentId,
                        input: { projectId, threadId, expectedCurrent: swarms.current },
                      }),
                    )
                  }
                >
                  {gt`Share with this project`}
                </Button>
                <p id={`${id}-share`} className="text-muted-foreground">
                  {gt`It replaces the Swarm the project shares now. That one is kept, and its spec editors lose access until it is shared again.`}
                </p>
              </div>
            )}
            {viewer && shared && (
              <label className="flex items-start gap-3">
                <span className="grid min-w-0 flex-1 gap-0.5">
                  <span className="font-medium">{gt`Let this chat edit the spec`}</span>
                  <span id={`${id}-edit`} className="text-muted-foreground">
                    {gt`Its agent can save new spec versions. Each save tells the Lead, which can start work if dispatch isn't paused.`}
                  </span>
                </span>
                <Switch
                  checked={writers.includes(viewer)}
                  disabled={!allowed || busy}
                  aria-label={gt`Let this chat edit the spec`}
                  aria-describedby={`${id}-edit`}
                  onCheckedChange={(checked) => void allow(viewer, checked)}
                />
              </label>
            )}
            {writers.some((writer) => writer !== viewer) && (
              <div className="grid grid-cols-1 gap-1">
                <h3 className="font-medium">
                  {viewer
                    ? gt`Other chats that can edit the spec`
                    : gt`Chats that can edit the spec`}
                </h3>
                <ul className="grid grid-cols-1 gap-1">
                  {writers.map((writer) =>
                    writer === viewer ? null : (
                      <SpecWriter
                        key={writer}
                        target={target}
                        threadId={writer}
                        disabled={!allowed || busy}
                        onRemove={() => void allow(writer, false)}
                      />
                    ),
                  )}
                </ul>
              </div>
            )}
            {!viewer && shared && (
              <p className="text-muted-foreground">
                {gt`To let another chat or role edit the spec, open Swarm in that chat.`}
              </p>
            )}
            {viewer && (
              <div className="flex flex-wrap items-center gap-2">
                <TicketThreadLink environmentId={environmentId} threadId={threadId}>
                  {gt`Open Lead chat`}
                </TicketThreadLink>
                {allowed && !started && !viewerLeads && board.previousSpecVersion === undefined && (
                  <Button
                    size="compact"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      void run(() =>
                        transfer({
                          environmentId,
                          input: {
                            threadId,
                            toThreadId: viewer,
                            expectedRevision: board.revision,
                          },
                        }),
                      )
                    }
                  >
                    {gt`Make this chat the Lead`}
                  </Button>
                )}
                {started && (
                  <span className="text-muted-foreground">
                    {gt`Workers have started, so the Lead can't change.`}
                  </span>
                )}
              </div>
            )}
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </section>
  );
}
