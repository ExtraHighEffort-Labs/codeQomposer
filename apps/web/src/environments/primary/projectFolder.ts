import * as Effect from "effect/Effect";

import { runPrimaryHttp } from "../../lib/runtime";
import { PrimaryEnvironmentHttpClient } from "./httpClient";
import { isSameOriginBrowserPrimary } from "./httpLayer";
import { isLoopbackHostname } from "./target";

export function canPickLocalFolder(): boolean {
  return isSameOriginBrowserPrimary() && isLoopbackHostname(window.location.hostname);
}

export async function pickLocalFolder(initialPath: string | null): Promise<string | null> {
  const result = await runPrimaryHttp(
    PrimaryEnvironmentHttpClient.pipe(
      Effect.flatMap((client) => client.projects.pickFolder({ payload: { initialPath } })),
    ),
  );
  return result.path;
}
