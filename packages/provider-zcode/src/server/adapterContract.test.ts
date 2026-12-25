import { ProviderInstanceId } from "@t3tools/contracts";
import { makeAcpContractDriver } from "@t3tools/provider-acp/testing";
import * as AdapterContract from "@t3tools/provider-testing/adapterContract";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as Effect from "effect/Effect";

import { makeZCodeAdapter } from "./adapter.ts";
import { ZCODE_DRIVER_KIND } from "./constants.ts";

AdapterContract.suite(
  "ZCodeAdapter",
  makeAcpContractDriver({
    driver: ZCODE_DRIVER_KIND,
    defaultModel: "default",
    makeAdapter: ({ attach }) =>
      Effect.gen(function* () {
        return yield* makeZCodeAdapter({
          instanceId: ProviderInstanceId.make("zcode-contract"),
          selfInvocation: yield* resolveSelfInvocation(),
          acquireLaunch: Effect.die("The contract attaches its own runtime"),
          makeRuntime: (input) => Effect.succeed(attach(input)),
        });
      }),
  }),
);
