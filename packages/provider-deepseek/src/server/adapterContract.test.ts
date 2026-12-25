import { ProviderInstanceId } from "@t3tools/contracts";
import { makeAcpContractDriver } from "@t3tools/provider-acp/testing";
import * as AdapterContract from "@t3tools/provider-testing/adapterContract";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as Effect from "effect/Effect";

import { makeDeepSeekHarnessAdapter } from "./adapter.ts";
import { DEEPSEEK_HARNESS_PROVIDER } from "./constants.ts";

AdapterContract.suite(
  "DeepSeekHarnessAdapter",
  makeAcpContractDriver({
    driver: DEEPSEEK_HARNESS_PROVIDER,
    defaultModel: "default",
    makeAdapter: ({ attach }) =>
      Effect.gen(function* () {
        return yield* makeDeepSeekHarnessAdapter({
          instanceId: ProviderInstanceId.make("deepseek-contract"),
          environment: {},
          selfInvocation: yield* resolveSelfInvocation(),
          continuationRequests: { offer: () => Effect.void },
          guards: {
            allowApiKeyBilling: false,
            environmentApiKey: false,
            billing: {
              lastRoute: Effect.succeed("account"),
              useAccount: Effect.void,
              useKey: Effect.void,
              signOutId: Effect.succeed("sign-out"),
              isAccountOnly: Effect.succeed(true),
              requireAccount: Effect.void,
            },
          },
          makeRuntime: (input) => Effect.succeed(attach(input)),
        });
      }),
  }),
);
