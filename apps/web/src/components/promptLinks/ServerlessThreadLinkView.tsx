import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { parseThreadLinkPrompt } from "@t3tools/shared/promptLinksCopy";
import { useAtomValue } from "@effect/atom-react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { isElectron } from "~/env";
import { readProject, useThreadShells } from "~/state/entities";
import { useEnvironmentIdentities } from "~/state/environments";
import {
  allReachableShellsLiveAtom,
  liveShellEnvironmentIdsAtom,
  unsettledShellEnvironmentIdsAtom,
} from "~/state/shell";

import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageHeader } from "../WorkspacePageHeader";

/** How long a link waits for every server to list its conversations before saying who is late. */
const SERVERLESS_LINK_WAIT_MS = 20_000;

/**
 * A conversation link without its server part, such as one copied from an older version. It opens
 * only once every reachable server has listed its conversations and exactly one connected server
 * has it; otherwise it says what it found and lets the person choose, keeping the link's prompt.
 */
export function ServerlessThreadLinkView({
  threadId,
  waitMs = SERVERLESS_LINK_WAIT_MS,
}: {
  readonly threadId: string;
  readonly waitMs?: number;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const navigate = useNavigate();
  const search = useLocation({ select: (location) => location.searchStr });
  const discovered = useAtomValue(allReachableShellsLiveAtom);
  const live = useAtomValue(liveShellEnvironmentIdsAtom);
  const unsettled = useAtomValue(unsettledShellEnvironmentIdsAtom);
  const identities = useEnvironmentIdentities();
  const matches = useThreadShells().filter(
    (thread) => thread.id === threadId && thread.deletedAt === null,
  );
  const [waitedOut, setWaitedOut] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- says which servers are late once the link has waited its bound
  useEffect(() => {
    const timer = setTimeout(() => setWaitedOut(true), waitMs);
    return () => clearTimeout(timer);
  }, [waitMs]);

  const prompt = (() => {
    const parsed = parseThreadLinkPrompt(search, resolve);
    return parsed.ok ? parsed.value : null;
  })();
  const serverLabel = (environmentId: string) =>
    identities.find((identity) => identity.environmentId === environmentId)?.label ??
    gt`Unnamed server`;
  const open = (thread: EnvironmentThreadShell) =>
    void navigate({ href: `/${thread.environmentId}/${thread.id}${search}`, replace: true });
  const unique =
    discovered && matches.length === 1 && live.has(matches[0]!.environmentId) ? matches[0]! : null;
  const openedRef = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the one destination discovery established, once
  useEffect(() => {
    if (unique === null || openedRef.current) return;
    openedRef.current = true;
    open(unique);
  });

  const choices = (
    <ul className="mt-4 grid w-full gap-2 text-left">
      {matches.map((thread) => {
        const project = readProject(scopeProjectRef(thread.environmentId, thread.projectId));
        const notes = [
          serverLabel(thread.environmentId),
          ...(project && !project.isScratch ? [project.title] : []),
          ...(live.has(thread.environmentId) ? [] : [gt`Not connected`]),
          ...(thread.archivedAt !== null ? [gt`Archived`] : []),
        ];
        return (
          <li key={`${thread.environmentId}:${thread.id}`}>
            <button
              type="button"
              className="flex w-full flex-col gap-0.5 rounded-(--control-radius) border border-border px-3 py-2 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              aria-label={gt`Open ${{ thread: thread.title }} on ${{ server: serverLabel(thread.environmentId) }}`}
              onClick={() => open(thread)}
            >
              <span className="truncate text-sm font-medium text-foreground">{thread.title}</span>
              <span className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                {notes.map((note) => (
                  <span key={note}>{note}</span>
                ))}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
  const promptKept =
    prompt === null ? null : (
      <figure className="mt-4 w-full text-left">
        <figcaption className="text-xs text-muted-foreground">{gt`The link's prompt`}</figcaption>
        <blockquote className="mt-1 max-h-32 overflow-y-auto rounded-(--control-radius) border border-border bg-muted/40 px-3 py-2 text-sm whitespace-pre-wrap text-foreground">
          {prompt.text}
        </blockquote>
      </figure>
    );
  const toConversations = (
    <Button size="sm" variant="outline" onClick={() => void navigate({ to: "/", replace: true })}>
      {gt`Go to conversations`}
    </Button>
  );

  if (!discovered || unique !== null) {
    if (!waitedOut || unique !== null) {
      return (
        <LinkPage
          title={gt`Finding this conversation…`}
          description={gt`The link does not say which server has it. It opens once your servers have listed their conversations.`}
        />
      );
    }
    return (
      <LinkPage
        title={gt`Still finding this conversation`}
        description={
          unsettled.length > 0
            ? gt`Waiting for ${{ servers: unsettled.map(serverLabel).join(", ") }} to list their conversations.`
            : gt`Waiting for your servers to list their conversations.`
        }
        footer={toConversations}
      >
        {matches.length > 0 ? (
          <>
            <p className="mt-4 text-sm text-muted-foreground">
              {gt`Found so far. A server still listing may have it too.`}
            </p>
            {choices}
          </>
        ) : null}
        {promptKept}
      </LinkPage>
    );
  }

  if (matches.length === 0) {
    return (
      <LinkPage
        title={gt`No connected server has this conversation`}
        description={gt`It may have been deleted, be older than the conversations loaded here, or be on a server that is not connected.`}
        footer={
          <>
            {prompt !== null ? (
              <Button
                size="sm"
                onClick={() =>
                  void navigate({ href: `/new${withPromptOnly(search)}`, replace: true })
                }
              >
                {gt`Start a new conversation with this prompt`}
              </Button>
            ) : null}
            {toConversations}
          </>
        }
      >
        {promptKept}
      </LinkPage>
    );
  }

  const stale = matches.length === 1;
  return (
    <LinkPage
      title={
        stale
          ? gt`${{ server: serverLabel(matches[0]!.environmentId) }} is not connected`
          : gt`${{ count: matches.length }} servers have this conversation`
      }
      description={
        stale
          ? gt`What it lists may be out of date until it connects. Open it anyway, or wait.`
          : gt`Choose the one to open. The link's prompt goes with it.`
      }
      footer={toConversations}
    >
      {choices}
      {promptKept}
    </LinkPage>
  );
}

/** A new conversation's link with only this link's prompt: its other parts named the old one. */
function withPromptOnly(search: string) {
  const prompt = new URLSearchParams(search).get("prompt");
  return prompt === null ? "" : `?${new URLSearchParams({ prompt }).toString()}`;
}

function LinkPage(props: {
  readonly title: string;
  readonly description?: string;
  readonly children?: ReactNode;
  readonly footer?: ReactNode;
}) {
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      {isElectron ? <WorkspacePageHeader electron /> : null}
      <Empty className="flex-1 overflow-y-auto">
        <EmptyHeader className="w-full max-w-md">
          <EmptyTitle>{props.title}</EmptyTitle>
          {props.description ? <EmptyDescription>{props.description}</EmptyDescription> : null}
          {props.children}
          {props.footer ? (
            <div className="mt-5 flex flex-wrap justify-center gap-2">{props.footer}</div>
          ) : null}
        </EmptyHeader>
      </Empty>
    </SidebarInset>
  );
}
