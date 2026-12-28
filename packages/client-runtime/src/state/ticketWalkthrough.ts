import { scopedThreadKey } from "../environment/scoped.ts";
import type {
  ScopedThreadRef,
  TicketId,
  TicketState,
  TicketWalkthrough,
  TicketWalkthroughStep,
  TicketWalkthroughTask,
} from "@t3tools/contracts";
import { Atom, type AtomRegistry } from "effect/reactivity";

export interface WalkthroughView {
  readonly walkthrough?: TicketWalkthrough;
  readonly loading: boolean;
  readonly error?: string | undefined;
  readonly stepId?: string;
  readonly expanded: ReadonlySet<string>;
}

interface WalkthroughState {
  /** The walkthrough on screen per Swarm run. No `ticketId` means the whole Swarm. */
  readonly open: ReadonlyMap<string, { readonly ticketId?: TicketId }>;
  readonly views: ReadonlyMap<string, WalkthroughView>;
}

const emptyView: WalkthroughView = { loading: false, expanded: new Set() };

// Opening a file replaces the Swarm panel, so the reader's place has to outlive it.
export const walkthroughsAtom = Atom.make<WalkthroughState>({
  open: new Map(),
  views: new Map(),
}).pipe(Atom.keepAlive, Atom.withLabel("ticket-walkthroughs"));

export function walkthroughBoardKey(threadRef: ScopedThreadRef, runId: TicketState["runId"]) {
  return JSON.stringify([scopedThreadKey(threadRef), runId]);
}

export function walkthroughViewKey(boardKey: string, ticketId: TicketId | undefined) {
  return JSON.stringify([boardKey, ticketId ?? null]);
}

export function walkthroughView(views: WalkthroughState["views"], key: string) {
  return views.get(key) ?? emptyView;
}

export function updateWalkthroughView(
  registry: AtomRegistry.AtomRegistry,
  key: string,
  update: (view: WalkthroughView) => WalkthroughView,
) {
  registry.update(walkthroughsAtom, (state) => {
    const { views } = state;
    // Keep recent patches for file navigation. The server holds the durable copy.
    const next = new Map(views);
    next.delete(key);
    next.set(key, update(walkthroughView(views, key)));
    if (next.size > 20) {
      for (const [id, view] of next) {
        if (id === key || view.loading) continue;
        next.delete(id);
        if (next.size <= 20) break;
      }
    }
    return { ...state, views: next };
  });
}

export function showWalkthrough(
  registry: AtomRegistry.AtomRegistry,
  boardKey: string,
  target: { readonly ticketId?: TicketId } | null,
) {
  registry.update(walkthroughsAtom, (state) => {
    if (!target && !state.open.has(boardKey)) return state;
    const open = new Map(state.open);
    if (target) open.set(boardKey, target);
    else open.delete(boardKey);
    return { ...state, open };
  });
}

/** Why the walkthrough on screen may no longer describe the Swarm, or null when it still does. */
export function walkthroughStaleness(
  board: Pick<TicketState, "spec" | "walkthroughs">,
  walkthrough: Pick<TicketWalkthrough, "specVersion" | "stale" | "ticketId" | "generatedAt">,
) {
  if (board.spec && board.spec.version > walkthrough.specVersion) return "spec" as const;
  const saved = board.walkthroughs?.find((entry) => entry.ticketId === walkthrough.ticketId);
  const outdated =
    walkthrough.stale ||
    (saved !== undefined &&
      (saved.generatedAt > walkthrough.generatedAt ||
        (saved.generatedAt === walkthrough.generatedAt && saved.stale)));
  return outdated ? ("results" as const) : null;
}

export function walkthroughFileKey(ticketId: TicketId, path: string) {
  return JSON.stringify([ticketId, path]);
}

/** The line to open in the current file, or null when the change left no lines there. */
export function hunkLine(hunk: { readonly newStart: number; readonly newLines: number }) {
  return hunk.newStart === 0 && hunk.newLines === 0 ? null : Math.max(1, hunk.newStart);
}

/** The step's targets that exist in the walkthrough's evidence. */
export function stepTargets(
  walkthrough: Pick<TicketWalkthrough, "tasks">,
  step: Pick<TicketWalkthroughStep, "targets">,
) {
  return step.targets.flatMap((target) => {
    const file = walkthrough.tasks
      .find((task) => task.ticketId === target.ticketId)
      ?.files.find((entry) => entry.path === target.path);
    if (!file) return [];
    const hunk = file.hunks.find((entry) => entry.id === target.hunkId);
    return [{ ticketId: target.ticketId, file, hunk }];
  });
}

export function stepTasks(
  walkthrough: Pick<TicketWalkthrough, "tasks">,
  step: Pick<TicketWalkthroughStep, "targets" | "ticketIds">,
): readonly TicketWalkthroughTask[] {
  const ids = new Set([...step.ticketIds, ...step.targets.map((target) => target.ticketId)]);
  return walkthrough.tasks.filter((task) => ids.has(task.ticketId));
}
