import type { DiscoveredLocalServer } from "@t3tools/contracts";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";

export function localServerLink(url: URL) {
  return isLocalLoopbackHost(url.hostname) || url.hostname === "0.0.0.0" || url.hostname === "[::]";
}

export function discoveredServerForLink(url: URL, servers: readonly DiscoveredLocalServer[]) {
  if (!localServerLink(url) || url.username || url.password) return null;
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
  const server = servers.find((candidate) => candidate.port === port);
  if (!server || !URL.canParse(server.url)) return null;
  const target = new URL(server.url);
  if (
    target.protocol !== url.protocol ||
    target.port !== url.port ||
    target.username ||
    target.password
  )
    return null;
  // A link in output may supply a path, but never a different machine or a token for history.
  if (url.search || url.hash || target.search || target.hash) return null;
  target.pathname = url.pathname;
  return { ...server, url: target.href };
}

type ServerTarget = Pick<
  DiscoveredLocalServer,
  "pid" | "port" | "url" | "processName" | "terminal" | "agent"
>;

export function matchesServerTarget(target: ServerTarget, current: ServerTarget) {
  return (
    target.pid !== null &&
    target.pid === current.pid &&
    target.port === current.port &&
    target.url === current.url &&
    target.processName === current.processName &&
    target.terminal?.terminalId === current.terminal?.terminalId &&
    target.terminal?.threadId === current.terminal?.threadId &&
    target.agent?.threadId === current.agent?.threadId
  );
}

export function canRerunCommand(command: string, reviewed: string | null, current: string | null) {
  return (
    !!reviewed &&
    reviewed === current &&
    !!command.trim() &&
    !Array.from(command).some((c) => {
      const code = c.charCodeAt(0);
      return code < 32 || (code >= 127 && code <= 159);
    })
  );
}
