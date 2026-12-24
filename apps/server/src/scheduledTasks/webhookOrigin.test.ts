import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { CLOUD_ENDPOINT_RUNTIME_CONFIG, RELAY_URL_SECRET } from "../cloud/config.ts";
import { CloudConnectAvailable } from "../cloud/publicConfig.ts";
import { ScheduledTaskWebhookOrigin } from "./ScheduledTaskService.ts";
import * as WebhookOrigin from "./webhookOrigin.ts";

// What a link made by a hosted build leaves behind in the secret store.
const retainedLink: Record<string, string> = {
  [RELAY_URL_SECRET]: "https://relay.example.com",
  [CLOUD_ENDPOINT_RUNTIME_CONFIG]: JSON.stringify({
    providerKind: "t3_relay",
    connectorToken: "connector",
    tunnelName: "relay-managedendpoint-0123456789abcdef",
  }),
};
const refuseWrite = (name: string) =>
  Effect.fail(
    new ServerSecretStore.SecretStorePersistError({
      resource: name,
      cause: "This store is read-only.",
    }),
  );
const layerSecrets = Layer.succeed(
  ServerSecretStore.ServerSecretStore,
  ServerSecretStore.ServerSecretStore.of({
    get: (name) =>
      Effect.succeed(
        name in retainedLink
          ? Option.some(new TextEncoder().encode(retainedLink[name]))
          : Option.none(),
      ),
    set: refuseWrite,
    create: refuseWrite,
    getOrCreateRandom: refuseWrite,
    remove: refuseWrite,
  }),
);

const relayBase = (connectAvailable: boolean) =>
  Effect.gen(function* () {
    const origin = yield* ScheduledTaskWebhookOrigin;
    return (yield* origin).relayHookBaseUrl;
  }).pipe(
    Effect.provide(WebhookOrigin.layer.pipe(Layer.provide(layerSecrets))),
    Effect.provideService(CloudConnectAvailable, connectAvailable),
  );

it.effect("offers the linked relay for webhooks only where hosted services are available", () =>
  Effect.gen(function* () {
    assert.equal(yield* relayBase(true), "https://relay.example.com/v1/hooks/0123456789abcdef");
    // The saved link and credentials stay, but Copy URL must not offer a relay this build cannot use.
    assert.isNull(yield* relayBase(false));
  }),
);
