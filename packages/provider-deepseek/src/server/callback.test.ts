import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { validateCallback } from "./callback.ts";

const INSTANCE = ProviderInstanceId.make("deepseek");
const PAGE = "https://platform.deepseek.com/dsh/authorize?id=synthetic";
const ANNOUNCING = `${PAGE}&state=expected&redirect_uri=${encodeURIComponent("http://127.0.0.1:43210/oauth/callback")}`;
const validate = (address: string, page = PAGE) => validateCallback(INSTANCE, page, address);

describe("validateCallback", () => {
  it.effect("accepts this computer's callback, and always calls the IPv4 address", () =>
    Effect.gen(function* () {
      const query = "/oauth/callback?code=a%2Fb&state=expected";
      const accepted = yield* validate(`  http://localhost:43210${query}\n`);
      assert.equal(accepted.href, `http://127.0.0.1:43210${query}`);
      yield* validate(`http://127.0.0.1:43210${query}`, ANNOUNCING);
    }),
  );

  it.effect.each([
    ["no address", "code=a&state=expected"],
    ["https", "https://127.0.0.1:43210/oauth/callback?code=a&state=expected"],
    ["another host", "http://127.0.0.1.example.com:43210/oauth/callback?code=a&state=expected"],
    ["another machine", "http://192.168.1.20:43210/oauth/callback?code=a&state=expected"],
    ["a host in the user part", "http://127.0.0.1:43210@example.com/oauth/callback?code=a&state=b"],
    ["no port", "http://127.0.0.1/oauth/callback?code=a&state=expected"],
    ["a reserved port", "http://127.0.0.1:631/oauth/callback?code=a&state=expected"],
    ["another path", "http://127.0.0.1:43210/admin?code=a&state=expected"],
    ["no state", "http://127.0.0.1:43210/oauth/callback?code=a"],
    ["two states", "http://127.0.0.1:43210/oauth/callback?code=a&state=expected&state=b"],
    ["no code", "http://127.0.0.1:43210/oauth/callback?state=expected"],
    ["a refusal", "http://127.0.0.1:43210/oauth/callback?code=a&error=denied&state=expected"],
  ] as const)("refuses %s", ([_name, address]) => Effect.flip(validate(address)));

  it.effect.each([
    ["port", "http://127.0.0.1:43211/oauth/callback?code=a&state=expected"],
    ["state", "http://127.0.0.1:43210/oauth/callback?code=a&state=other"],
  ] as const)("refuses another %s than the page announced", ([_name, address]) =>
    Effect.flip(validate(address, ANNOUNCING)),
  );

  it.effect("keeps the code out of its errors", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        validate("http://127.0.0.1:43210/other?code=synthetic-secret&state=expected"),
      );
      assert.notInclude(`${error.message} ${error.detail}`, "synthetic-secret");
    }),
  );
});
