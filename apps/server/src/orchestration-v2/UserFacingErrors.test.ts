import { assert, describe, it } from "@effect/vitest";
import { CommandId } from "@t3tools/contracts";
import { SqlError, classifySqliteError } from "effect/sql/SqlError";

import { toPersistenceSqlError } from "../persistence/Errors.ts";
import { OrchestratorCommandPreviouslyRejectedError } from "./Orchestrator.ts";
import { userFacingDispatchErrorMessage } from "./UserFacingErrors.ts";

describe("userFacingDispatchErrorMessage", () => {
  it("hides a completed request ID in the public detail but preserves the diagnostic", () => {
    const cause = { cause: "Runtime request request:replay:thread-7:turn-5 is resolved." };
    assert.equal(userFacingDispatchErrorMessage(cause), "This request was already answered.");
    assert.include(cause.cause, "thread-7");
  });

  it("reports a recorded rejection by its reason, without the command id", () => {
    const rejected = (detail: string) =>
      userFacingDispatchErrorMessage(
        new OrchestratorCommandPreviouslyRejectedError({
          commandId: CommandId.make("command-1"),
          commandType: "thread.create",
          detail,
        }),
      );
    assert.equal(rejected("This project no longer exists."), "This project no longer exists.");
    // A reason that says nothing keeps the full message rather than none.
    const generic = "Failed to dispatch orchestration command thread.create (command-1).";
    assert.include(rejected(generic), "was previously rejected");
  });

  it("keeps unknown SQL failures contextual without exposing driver text or parameters", () => {
    const cause = Object.assign(new Error("private-query-data"), { errcode: 1 });
    const error = new SqlError({ reason: classifySqliteError(cause) });
    const message = userFacingDispatchErrorMessage({
      cause: toPersistenceSqlError("OrchestrationEventStore.append:query")(error),
    });

    assert.include(message, "server could not complete this database request");
    assert.include(message, "server logs");
    assert.notInclude(message, "private-query-data");
  });
});
