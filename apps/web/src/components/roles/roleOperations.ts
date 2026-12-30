import type { AnyRouter } from "@tanstack/react-router";

let latestMove = 0;

/** Remembers where someone asked for a role's chat, since the host can answer after they moved on. */
export function startRoleMove({ history }: Pick<AnyRouter, "history">) {
  // Going Back, or picking another machine on the same Overview, also changes the entry's key.
  const entry = () => history.location.state.__TSR_key ?? history.location.href;
  const move = ++latestMove;
  const from = entry();
  const isLatest = () => move === latestMove;
  return { isLatest, stillHere: () => isLatest() && entry() === from };
}

/** Skips `run` while another operation holds `key`, and lets go of it however `run` ends. */
export async function runExclusive(held: Set<string>, key: string, run: () => Promise<void>) {
  if (held.has(key)) return;
  held.add(key);
  try {
    await run();
  } finally {
    held.delete(key);
  }
}
