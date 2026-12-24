import type { AsyncEntry } from "@napi-rs/keyring";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { SecretStoreSecureError, type ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { openCodeGoKeyringPrefix } from "../settingsSecrets.ts";
import { loadKeyring } from "./hostKeyring.ts";

// Keep settings transactions and rollback, but never send a pasted Go key to the file store.
export function withOpenCodeGoKeyring(
  store: ServerSecretStore["Service"],
  settingsPath: string,
): Pick<ServerSecretStore["Service"], "get" | "set" | "remove"> {
  const withEntry = <A>(name: string, use: (entry: AsyncEntry) => Promise<A>) =>
    Effect.tryPromise({
      try: async () => {
        const { AsyncEntry } = loadKeyring();
        const id = await crypto.subtle.digest(
          "SHA-256",
          new TextEncoder().encode(`${settingsPath}\0${name}`),
        );
        return use(new AsyncEntry("codeQomposer OpenCode Go", Buffer.from(id).toString("hex")));
      },
      catch: keyringError,
    });
  return {
    get: (name) =>
      name.startsWith(openCodeGoKeyringPrefix)
        ? withEntry(name, (item) => item.getPassword()).pipe(
            Effect.map((value) =>
              Option.map(Option.fromNullishOr(value), (key) => new TextEncoder().encode(key)),
            ),
          )
        : store.get(name),
    set: (name, value) =>
      name.startsWith(openCodeGoKeyringPrefix)
        ? withEntry(name, (item) => item.setPassword(new TextDecoder().decode(value)))
        : store.set(name, value),
    remove: (name) =>
      name.startsWith(openCodeGoKeyringPrefix)
        ? withEntry(name, (item) => item.deleteCredential()).pipe(Effect.asVoid)
        : store.remove(name),
  };
}

const keyringError = () =>
  new SecretStoreSecureError({
    resource: "the OpenCode Go API key",
    cause: "Unlock the host keyring or use a secret provider.",
  });
