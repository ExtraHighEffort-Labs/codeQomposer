import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { ZCodeDriver } from "./driver.ts";
import { doctorReport, makeZCodeHome, type ZCodeHome, zcodeWorld } from "./fakeZCode.testkit.ts";
import { ZCodeInstallation } from "./installation.ts";

const KEYS = {
  ZAI_API_KEY: "secret",
  ANTHROPIC_AUTH_TOKEN: "secret",
  ANTHROPIC_BASE_URL: "https://example.test",
  OPENAI_API_KEY: "secret",
  MY_SERVICE_API_KEY: "secret",
};

const makeInstance = (usageAccess = false, enabled = true) =>
  ZCodeDriver.create({
    instanceId: ProviderInstanceId.make("zcode"),
    displayName: undefined,
    environment: [],
    enabled,
    usageAccess: Effect.succeed(usageAccess),
    config: { enabled, binaryPath: "" },
  });

const withHome = <A, E, R>(
  use: (home: ZCodeHome) => Effect.Effect<A, E, R>,
  world: Partial<Parameters<typeof zcodeWorld>[0]> = {},
) =>
  Effect.gen(function* () {
    const home = yield* makeZCodeHome();
    return yield* use(home).pipe(
      Effect.provide(
        ZCodeInstallation.layerFromHost.pipe(
          Layer.provideMerge(zcodeWorld({ home, variables: KEYS, ...world })),
        ),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

const installed = (home: ZCodeHome, state: Parameters<typeof doctorReport>[0]) =>
  Effect.all([home.addChannel, home.addDesktop, home.setDoctor(doctorReport(state))]);

// The fake adapter is a real program, so these run on the wall clock.
describe("ZCodeDriver", () => {
  it.live("checks a signed-in ZCode without using the plan, a key or an option", () =>
    withHome((home) =>
      Effect.gen(function* () {
        yield* installed(home, "signedIn");
        const instance = yield* makeInstance();
        const provider = yield* instance.snapshot.refresh;
        yield* instance.snapshot.refresh;

        assert.deepInclude(provider, {
          installed: true,
          version: "0.1.4",
          status: "ready",
          supportsTextGeneration: false,
        });
        assert.deepEqual(provider.auth, {
          status: "authenticated",
          type: "plan",
          label: "Z.ai Individual Coding Plan",
          canLogout: false,
        });
        assert.isTrue(provider.usageLimits?.needsUsageAccess);
        assert.deepEqual(
          provider.models.map(({ slug }) => slug),
          ["default", "GLM-5.4", "GLM-5.3"],
        );
        // codeQomposer has its own controls for the mode, the permissions and `/model`.
        assert.deepEqual(
          provider.models[0]?.capabilities?.optionDescriptors?.map(({ id, group }) => [id, group]),
          [
            ["thought", undefined],
            ["context", "Tools"],
            ["toolLoading", "Tools"],
            ["teamwork", "Workers"],
            ["routing", "Tools"],
            ["workerMode", "Workers"],
            ["maxWorkers", "Workers"],
            ["background", "Tools"],
            ["workerModel", "Workers"],
            ["autoCompact", "Tools"],
          ],
        );
        assert.deepEqual(
          provider.slashCommands.map(({ name }) => name),
          ["budget", "isolation", "compact"],
        );
        const asked = yield* home.asked;
        // Its models are asked for once, and every later look is the local check alone.
        assert.deepEqual(
          asked.map((entry) => entry.asked).filter((name) => name !== "--doctor"),
          ["acp", "initialize", "session/new"],
        );
        for (const { variables } of asked) {
          if (variables === undefined) continue;
          assert.include(variables, "ZCODE_ACP_UPDATE_PROBE");
          assert.notIncludeMembers([...variables], Object.keys(KEYS));
        }
      }),
    ),
  );

  it.live("reads the allowance once usage access is given, and nothing else", () =>
    withHome((home) =>
      Effect.gen(function* () {
        yield* installed(home, "signedIn");
        const provider = yield* (yield* makeInstance(true)).snapshot.refresh;
        assert.equal(provider.auth.label, "Z.ai Coding Plan Max");
        assert.deepEqual(
          provider.usageLimits?.windows.map(({ label, usedPercent }) => [label, usedPercent]),
          [["Session", 42]],
        );
        assert.deepEqual(
          [...new Set((yield* home.asked).map((entry) => entry.asked))],
          ["--doctor", "acp", "initialize", "session/new", "account/usage_stats"],
        );
      }),
    ),
  );

  it.live("asks for the sign-in when ZCode Desktop has none, also when a chat opens", () =>
    withHome((home) =>
      Effect.gen(function* () {
        yield* installed(home, "signedOut");
        const instance = yield* makeInstance(true);
        const provider = yield* instance.snapshot.refresh;
        assert.equal(provider.auth.status, "unauthenticated");
        const opened = yield* AdapterHarness.open(instance.orchestrationAdapter, {
          model: "default",
        }).pipe(Effect.exit);
        assert.isTrue(Exit.isFailure(opened));
        if (Exit.isFailure(opened)) {
          assert.include(Cause.pretty(opened.cause), "Sign in to Z.ai in ZCode Desktop");
        }
        assert.deepEqual(
          [...new Set((yield* home.asked).map((entry) => entry.asked))],
          ["--doctor"],
        );
      }),
    ),
  );

  it.live("starts nothing while ZCode Desktop is missing", () =>
    withHome((home) =>
      Effect.gen(function* () {
        yield* home.addChannel;
        const provider = yield* (yield* makeInstance(true)).snapshot.refresh;
        assert.isFalse(provider.installed);
        assert.include(provider.message, "ZCode Desktop is not installed. Click Install");
        assert.deepEqual(yield* home.asked, []);
      }),
    ),
  );

  it.live("finds an installation while it is turned off, and starts nothing", () =>
    withHome((home) =>
      Effect.gen(function* () {
        yield* installed(home, "signedIn");
        const provider = yield* (yield* makeInstance(true, false)).snapshot.refresh;
        assert.deepInclude(provider, { enabled: false, installed: true, version: "0.1.4" });
        assert.deepEqual(yield* home.asked, []);
      }),
    ),
  );

  it.live("says where a ZCode Desktop is that it cannot use, and offers no install", () =>
    withHome(
      (home) =>
        Effect.gen(function* () {
          yield* home.addChannel;
          const provider = yield* (yield* makeInstance()).snapshot.refresh;
          assert.include(provider.message, "ZCode Desktop is installed in D:\\Apps\\ZCode");
          assert.isFalse(provider.setup?.canInstall);
        }),
      { desktopFolders: ["D:\\Apps\\ZCode"] },
    ),
  );

  // The app knows a chat by the id that `session/new` gave it, which is not the one ZCode lists.
  it.live("lists a chat of its own under the id the thread has", () =>
    withHome((home) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        yield* installed(home, "signedIn");
        const { acpSessionManagement } = yield* makeInstance();
        const list = acpSessionManagement!.listSessions({ cwd: home.home });
        const remove = (sessionId: string) =>
          acpSessionManagement!.deleteSession({ cwd: home.home, sessionId });

        // Which chats are its own cannot be told yet.
        assert.deepInclude(yield* list, { canLoad: false, canResume: false, canDelete: false });
        assert.equal((yield* Effect.flip(remove("sess_ours"))).reason, "session_delete_failed");

        yield* home.write(
          path.join(home.home, ".zcode-acp/individual/.zcode/v2/acp-lazy-sessions.json"),
          JSON.stringify({
            joined: { cwd: "/work", zcodeSid: "sess_ours", createdAt: 2 },
            "thread-id": { cwd: "/work", zcodeSid: "sess_ours", createdAt: 1 },
            unused: { cwd: "/work", createdAt: 3 },
          }),
        );
        const listed = yield* list;
        assert.isTrue(listed.canDelete);
        assert.deepEqual(
          listed.sessions.map(({ sessionId }) => sessionId),
          ["thread-id", "sess_other"],
        );
        assert.equal((yield* Effect.flip(remove("sess_ours"))).reason, "session_delete_failed");
        assert.notInclude(
          (yield* home.asked).map((entry) => entry.asked),
          "session/delete",
        );
        yield* remove("sess_other");
      }),
    ),
  );

  it.live("says what limited mode takes away and which controls live in the chat", () =>
    withHome((home) =>
      Effect.gen(function* () {
        yield* installed(home, "limited");
        const provider = yield* (yield* makeInstance()).snapshot.refresh;
        assert.equal(provider.status, "ready");
        assert.include(provider.message, "Limited mode. ZCode Desktop 4.2.1");
        const support = new Map(provider.featureSupport?.map((feature) => [feature.id, feature]));
        assert.equal(support.get("worker-controls")?.status, "limited");
        assert.equal(support.get("isolation")?.status, "unavailable");
        assert.deepInclude(support.get("budgets"), {
          status: "limited",
          detail: "Managed with /budget in the chat.",
        });
      }),
    ),
  );

  it.live("is unavailable on another kind of computer", () =>
    withHome(
      (home) =>
        Effect.gen(function* () {
          yield* installed(home, "signedIn");
          const instance = yield* makeInstance();
          const provider = yield* instance.snapshot.refresh;
          assert.equal(provider.availability, "unavailable");
          assert.include(provider.unavailableReason, "Windows computer");
          assert.isUndefined(instance.installation);
          assert.deepEqual(yield* home.asked, []);
        }),
      { platform: "linux" },
    ),
  );
});
