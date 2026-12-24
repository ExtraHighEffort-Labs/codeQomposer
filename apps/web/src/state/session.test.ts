import { AuthOrchestrationOperateScope, type AuthSessionState } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { sessionHasScope } from "./session";

vi.mock("../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("@t3tools/client-runtime/state/session", () => ({
  createEnvironmentSessionAtoms: () => ({ sessionStateAtom: vi.fn() }),
}));

it("withholds approval access while an old grant is being revalidated", () => {
  const session = {
    authenticated: true,
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: [],
      sessionMethods: [],
      sessionCookieName: "t3_session",
    },
    scopes: [AuthOrchestrationOperateScope],
  } satisfies AuthSessionState;
  const grant = AsyncResult.success(session);
  const rechecking = AsyncResult.waiting(grant);
  expect(sessionHasScope(rechecking, AuthOrchestrationOperateScope)).toBe(true);
  expect(sessionHasScope(rechecking, AuthOrchestrationOperateScope, "current")).toBe(false);
  expect(sessionHasScope(grant, AuthOrchestrationOperateScope, "current")).toBe(true);
  expect(
    sessionHasScope(
      AsyncResult.success({ ...session, authenticated: false }),
      AuthOrchestrationOperateScope,
      "current",
    ),
  ).toBe(false);
});
