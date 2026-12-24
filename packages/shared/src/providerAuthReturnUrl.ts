import { ProviderInstanceId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { myHarnessPreview } from "./releaseResource.ts";
import { isLoopbackHost } from "./preview.ts";

const isProviderInstanceId = Schema.is(ProviderInstanceId);

export function providerAuthReturnUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    const desktop =
      ["t3code:", "t3code-dev:", `${myHarnessPreview.packageName}:`].includes(url.protocol) &&
      url.host === "app";
    const web =
      ["http:", "https:"].includes(url.protocol) &&
      (isLoopbackHost(url.hostname) || url.origin === "https://app.t3.codes");
    if (
      url.username ||
      url.password ||
      (!desktop && !web) ||
      (url.pathname !== "/welcome" &&
        url.pathname !== "/settings" &&
        !url.pathname.startsWith("/settings/"))
    )
      return undefined;
    if (url.pathname === "/welcome") {
      if (!/^#agents:[\w-]+$/u.test(url.hash)) url.hash = "";
      // Desktop matches pending returns by URL. Two accounts can share the same machine.
      const ids = url.searchParams.getAll("instanceId");
      url.search = "";
      if (desktop && url.hash && ids.length === 1 && isProviderInstanceId(ids[0])) {
        url.searchParams.set("instanceId", ids[0]);
      }
      return url.toString();
    }
    for (const key of Array.from(url.searchParams.keys())) {
      if (!["machine", "project", "checkout", "environmentId", "instanceId"].includes(key)) {
        url.searchParams.delete(key);
      }
    }
    url.hash = "";
    return url.toString();
  } catch {
    return undefined;
  }
}

/** A desktop shell only consumes callbacks addressed to its own registered protocol. */
export function desktopProviderAuthReturnUrl(value: string | undefined, protocol: string) {
  const sanitized = providerAuthReturnUrl(value);
  if (!sanitized) return undefined;
  const url = new URL(sanitized);
  return url.protocol === protocol && url.host === "app" ? url : undefined;
}
