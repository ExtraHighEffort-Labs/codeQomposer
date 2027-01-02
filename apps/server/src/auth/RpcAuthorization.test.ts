import {
  AuthEnvironmentMaintainScope,
  AuthDiagnosticsReadScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthSessionId,
  DEFAULT_PROJECT_RELEASE_STAGES,
  DEFAULT_SERVER_SETTINGS,
  type EnvironmentAuthorizationError,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProjectAgentSetupError,
  ServerSelfUpdateError,
  ProjectId,
  IssueTrackerKind,
  RoleError,
  HeadroomError,
  KnowledgeError,
  TicketError,
  SecretProviderId,
  ThreadId,
  TurnItemId,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  AuthSourceControlWriteScope,
  AuthTerminalReadScope,
  AuthTerminalOperateScope,
  CLIENT_GUARDED_RPC_SCOPES,
  clientRpcRequiredScopes,
  CommandId,
  mcpClientScopes,
  MessageId,
  ORCHESTRATION_V2_WS_METHODS,
  RunId,
  WS_METHODS,
  WsRpcGroup,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as RpcTest from "effect/rpc/RpcTest";

import { projectCommandsForScopes } from "../ws.ts";
import {
  RPC_REQUIRED_SCOPES,
  requiredScopeForRpcMethod,
  requiredScopeForDeviceList,
} from "./RpcAuthorization.ts";
import * as RpcAuthorization from "./RpcAuthorization.ts";

describe("RPC authorization scopes", () => {
  it("declares exactly one scope for every RPC in the server group", () => {
    expect(new Set(Object.keys(RPC_REQUIRED_SCOPES))).toEqual(new Set(WsRpcGroup.requests.keys()));
  });

  it("keeps webhook delivery logs, which hold request bodies, behind operate scope", () => {
    for (const method of [
      WS_METHODS.scheduledTasksSubscribeNotices,
      WS_METHODS.scheduledTasksListWebhookDeliveries,
      WS_METHODS.scheduledTasksGetWebhookDelivery,
      WS_METHODS.scheduledTasksRotateWebhookToken,
      WS_METHODS.scheduledTasksTestWebhook,
    ]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationOperateScope);
    }
    expect(requiredScopeForRpcMethod(WS_METHODS.scheduledTasksActivity)).toBe(
      AuthOrchestrationReadScope,
    );
  });

  it("lets a session that reads threads get its own phone alerts, and hides them otherwise", () => {
    for (const method of [
      WS_METHODS.webPushGetKey,
      WS_METHODS.webPushSubscribe,
      WS_METHODS.webPushGetSubscription,
      WS_METHODS.webPushUnsubscribe,
      WS_METHODS.webPushSendTest,
    ] as const) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationReadScope);
      // The client table hides the control from a session the server would refuse.
      expect(CLIENT_GUARDED_RPC_SCOPES[method]).toBe(AuthOrchestrationReadScope);
    }
  });

  it("lets only a session that operates threads approve sending a feedback report", () => {
    // Guest links have no RPC session, and read-only sessions lack this scope.
    expect(requiredScopeForRpcMethod(WS_METHODS.agentFeedbackAnswerRequest)).toBe(
      AuthOrchestrationOperateScope,
    );
  });

  it("keeps triage, which seeds an agent that reads logs and the database, behind operate scope", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.serverPrepareTriage)).toBe(
      AuthOrchestrationOperateScope,
    );
  });

  it("keeps the account's private repository names behind source control write", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.sourceControlListRepositories)).toBe(
      AuthSourceControlWriteScope,
    );
  });

  it("lets a reader see who a report would post as, but keeps posting it behind source control write", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.sourceControlReportAccount)).toBe(
      AuthOrchestrationReadScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.sourceControlReportIssue)).toBe(
      AuthSourceControlWriteScope,
    );
  });

  it("separates passive terminal observation from operations that can change a shell", () => {
    for (const method of [WS_METHODS.terminalObserve, WS_METHODS.subscribeTerminalMetadata]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthTerminalReadScope);
    }
    for (const method of [
      WS_METHODS.terminalAttach,
      WS_METHODS.terminalOpen,
      WS_METHODS.terminalWrite,
      WS_METHODS.terminalResize,
      WS_METHODS.terminalClear,
      WS_METHODS.terminalClose,
      WS_METHODS.previewStopLocalServer,
    ]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthTerminalOperateScope);
    }
  });

  it("lets thread readers see saved site versions but keeps saving one behind preview operate", () => {
    for (const method of [
      WS_METHODS.previewVersionList,
      WS_METHODS.previewVersionRead,
      WS_METHODS.previewVersionHold,
    ]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationReadScope);
    }
    expect(requiredScopeForRpcMethod(WS_METHODS.previewVersionSave)).toBe(AuthPreviewOperateScope);
    expect(requiredScopeForRpcMethod(WS_METHODS.previewVersionKeep)).toBe(AuthPreviewOperateScope);
    expect(requiredScopeForRpcMethod(WS_METHODS.previewFeedbackHints)).toBe(
      AuthPreviewOperateScope,
    );
  });

  it("lets thread readers see a design, and needs every scope a snapshot or project save uses", () => {
    for (const method of [WS_METHODS.designSubscribe, WS_METHODS.designReadFile]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationReadScope);
    }
    expect(requiredScopeForRpcMethod(WS_METHODS.designEdit)).toBe(AuthOrchestrationOperateScope);
    for (const method of [WS_METHODS.designCaptureSnapshot, WS_METHODS.designCaptureFrame]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthPreviewOperateScope);
    }
    expect(clientRpcRequiredScopes(WS_METHODS.designSnapshot, undefined)).toEqual([
      AuthOrchestrationOperateScope,
      AuthPreviewOperateScope,
    ]);
    expect(clientRpcRequiredScopes(WS_METHODS.designSaveToRepo, undefined)).toEqual([
      AuthFilesystemWriteScope,
      AuthFilesystemReadScope,
    ]);
  });

  it("still lets readers load settings the way installed Swift clients ask", () => {
    expect(requiredScopeForRpcMethod("server.getSettings")).toBe(AuthOrchestrationReadScope);
  });

  it("permits project layout commands only for sessions that may operate threads or terminals", () => {
    expect(projectCommandsForScopes([AuthSourceControlWriteScope])).toBe("request-not-permitted");
    expect(
      projectCommandsForScopes([AuthSourceControlWriteScope, AuthOrchestrationOperateScope]),
    ).toBe("permitted");
    expect(projectCommandsForScopes([AuthSourceControlWriteScope, AuthTerminalOperateScope])).toBe(
      "permitted",
    );
  });

  it("requires terminal operate scope to approve layout commands, excluding broad agent sessions", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.workspaceApproveLayoutCommands)).toBe(
      AuthTerminalOperateScope,
    );
    expect(mcpClientScopes("full-access")).not.toContain(AuthTerminalOperateScope);
  });

  it("protects production reports and logs like pull request checks", () => {
    for (const method of [
      WS_METHODS.projectProductionFeed,
      WS_METHODS.projectProductionInvestigate,
    ]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationReadScope);
    }
  });

  it("lets readers inspect workflow runs while keeping steering behind operate scope", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.workflowsGet)).toBe(AuthOrchestrationReadScope);
    for (const method of [
      WS_METHODS.workflowsAnswer,
      WS_METHODS.workflowsResume,
      WS_METHODS.workflowsCancel,
    ]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationOperateScope);
    }
  });
});

it("requires operate permission for host retry while preserving read-only listing", () => {
  expect(requiredScopeForDeviceList({})).toBe(AuthOrchestrationReadScope);
  expect(requiredScopeForDeviceList({ retryHostId: "remote-host" })).toBe(
    AuthOrchestrationOperateScope,
  );
});

it("requires operate permission for tool updates even alongside a read-only check", () => {
  expect(requiredScopeForDeviceList({ updateTool: "agent", inspectOnly: true })).toBe(
    AuthOrchestrationOperateScope,
  );
  expect(requiredScopeForDeviceList({ updateTool: "hub" })).toBe(AuthOrchestrationOperateScope);
});

it.effect("prepares, follows and commits a host update only with the maintain grant", () =>
  Effect.gen(function* () {
    const methods = [
      WS_METHODS.serverUpdateServer,
      WS_METHODS.serverUpdateServerWithProgress,
      WS_METHODS.serverCommitDesktopUpdate,
    ] as const;
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, (typeof methods)[number]> =>
          !(methods as ReadonlyArray<string>).includes(tag),
      ),
    );
    const reached = new ServerSelfUpdateError({ reason: "Reached the updater." });
    const handlers = group.toLayer({
      [WS_METHODS.serverUpdateServer]: () => Effect.fail(reached),
      [WS_METHODS.serverUpdateServerWithProgress]: () => Stream.fail(reached),
      [WS_METHODS.serverCommitDesktopUpdate]: () => Effect.fail(reached),
    });
    for (const method of methods) {
      // Clients read the same table to hide the action, so it must name the grant too.
      expect(clientRpcRequiredScopes(method, undefined)).toEqual([AuthEnvironmentMaintainScope]);
    }
    for (const [scopes, expected] of [
      [
        [AuthOrchestrationReadScope, AuthOrchestrationOperateScope, AuthSettingsWriteScope],
        {
          _tag: "EnvironmentAuthorizationError",
          requiredPermission: AuthEnvironmentMaintainScope,
        },
      ],
      [[AuthEnvironmentMaintainScope], { _tag: "ServerSelfUpdateError" }],
    ] as const) {
      const client = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(Layer.merge(handlers, RpcAuthorization.layer(scopes))),
      );
      const update = { targetVersion: "1.2.4" };
      expect(yield* client[WS_METHODS.serverUpdateServer](update).pipe(Effect.flip)).toMatchObject(
        expected,
      );
      expect(
        yield* client[WS_METHODS.serverUpdateServerWithProgress](update).pipe(
          Stream.runDrain,
          Effect.flip,
        ),
      ).toMatchObject(expected);
      expect(
        yield* client[WS_METHODS.serverCommitDesktopUpdate]({ requestId: "token" }).pipe(
          Effect.flip,
        ),
      ).toMatchObject(expected);
    }
  }),
);

describe("RPC scope middleware", () => {
  const tested = [WS_METHODS.serverProbe, WS_METHODS.serverRetryResourceTelemetry] as const;
  const group = WsRpcGroup.omit(
    ...[...WsRpcGroup.requests.keys()].filter(
      (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, (typeof tested)[number]> =>
        !(tested as ReadonlyArray<string>).includes(tag),
    ),
  );

  it.effect.each([
    { scopes: [AuthOrchestrationReadScope], missing: AuthEnvironmentMaintainScope },
    {
      scopes: [AuthOrchestrationReadScope, AuthEnvironmentMaintainScope],
      missing: AuthDiagnosticsReadScope,
    },
  ])("rejects telemetry retry without $missing before its handler runs", ({ scopes, missing }) =>
    Effect.gen(function* () {
      const handled: Array<string> = [];
      const client = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.mergeAll(
            group.toLayerHandler(WS_METHODS.serverProbe, () => Effect.succeed({})),
            group.toLayerHandler(WS_METHODS.serverRetryResourceTelemetry, () =>
              Effect.sync(() => handled.push("retry")).pipe(Effect.andThen(Effect.never)),
            ),
            RpcAuthorization.layer(scopes),
          ),
        ),
      );

      expect(yield* client[WS_METHODS.serverProbe]({})).toEqual({});
      expect(
        yield* client[WS_METHODS.serverRetryResourceTelemetry]({}).pipe(Effect.flip),
      ).toMatchObject({
        _tag: "EnvironmentAuthorizationError",
        requiredPermission: missing,
      });
      expect(handled).toEqual([]);
    }),
  );
});

it.effect("allows issue reads but requires a source-control grant before commenting", () =>
  Effect.gen(function* () {
    const tested = [WS_METHODS.issuesList, WS_METHODS.issuesComment] as const;
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, (typeof tested)[number]> =>
          !(tested as ReadonlyArray<string>).includes(tag),
      ),
    );
    const comments: string[] = [];
    const handlers = Layer.mergeAll(
      group.toLayerHandler(WS_METHODS.issuesList, () =>
        Effect.succeed({ entries: [], trackers: [], errors: [], viewers: {}, nextCursors: {} }),
      ),
      group.toLayerHandler(WS_METHODS.issuesComment, ({ body }) =>
        Effect.sync(() => {
          comments.push(body);
        }),
      ),
    );
    const reader = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(Layer.merge(handlers, RpcAuthorization.layer([AuthOrchestrationReadScope]))),
    );
    const comment = {
      projectId: ProjectId.make("web"),
      tracker: IssueTrackerKind.make("github"),
      scope: "acme/web",
      key: "42",
      body: "Repro attached.",
    };

    expect((yield* reader[WS_METHODS.issuesList]({ state: "open" })).entries).toEqual([]);
    expect(yield* reader[WS_METHODS.issuesComment](comment).pipe(Effect.flip)).toMatchObject({
      _tag: "EnvironmentAuthorizationError",
      requiredPermission: AuthSourceControlWriteScope,
    });
    expect(comments).toEqual([]);

    const writer = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.merge(
          handlers,
          RpcAuthorization.layer([AuthOrchestrationReadScope, AuthSourceControlWriteScope]),
        ),
      ),
    );
    yield* writer[WS_METHODS.issuesComment](comment);
    expect(comments).toEqual(["Repro attached."]);
  }).pipe(Effect.scoped),
);

it.effect("reads a linked environment's thread only for a client that may read threads here", () =>
  Effect.gen(function* () {
    const linkedThreadTags = [
      WS_METHODS.peerLinksSubscribeThread,
      WS_METHODS.peerLinksThreadHistoryPage,
      WS_METHODS.peerLinksThreadItem,
      WS_METHODS.peerLinksNames,
    ] as const;
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (
          tag,
        ): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, (typeof linkedThreadTags)[number]> =>
          !(linkedThreadTags as ReadonlyArray<string>).includes(tag),
      ),
    );
    const read: string[] = [];
    const input = {
      environmentId: EnvironmentId.make("environment-box"),
      threadId: ThreadId.make("thread:box"),
    };
    const handlers = group.toLayer({
      [WS_METHODS.peerLinksSubscribeThread]: ({ threadId }) =>
        Stream.sync(() => {
          read.push(threadId);
          return { kind: "synchronized" as const };
        }),
      [WS_METHODS.peerLinksThreadHistoryPage]: () => Effect.die("unused"),
      [WS_METHODS.peerLinksThreadItem]: ({ threadId }) =>
        Effect.sync(() => {
          read.push(threadId);
          return { item: null };
        }),
      // A thread link resolves to the linked environment by its name.
      [WS_METHODS.peerLinksNames]: () =>
        Effect.succeed({ links: [{ environmentId: input.environmentId, label: "Box" }] }),
    });
    // Managing links and writing settings here say nothing about reading threads.
    const outsider = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.merge(
          handlers,
          RpcAuthorization.layer([AuthAccessWriteScope, AuthSettingsWriteScope]),
        ),
      ),
    );
    const refused = {
      _tag: "EnvironmentAuthorizationError",
      requiredPermission: AuthOrchestrationReadScope,
    };
    expect(
      yield* outsider[WS_METHODS.peerLinksSubscribeThread](input).pipe(
        Stream.runCollect,
        Effect.flip,
      ),
    ).toMatchObject(refused);
    expect(
      yield* outsider[WS_METHODS.peerLinksThreadItem]({
        ...input,
        itemId: TurnItemId.make("item:1"),
      }).pipe(Effect.flip),
    ).toMatchObject(refused);
    expect(
      yield* outsider[WS_METHODS.peerLinksThreadHistoryPage]({ ...input, cursor: "c" }).pipe(
        Effect.flip,
      ),
    ).toMatchObject(refused);
    expect(read).toEqual([]);
    expect(yield* outsider[WS_METHODS.peerLinksNames]({}).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthOrchestrationReadScope,
    });

    const reader = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(Layer.merge(handlers, RpcAuthorization.layer([AuthOrchestrationReadScope]))),
    );
    expect(
      Array.from(yield* reader[WS_METHODS.peerLinksSubscribeThread](input).pipe(Stream.runCollect)),
    ).toEqual([{ kind: "synchronized" }]);
    expect(read).toEqual([input.threadId]);
    expect((yield* reader[WS_METHODS.peerLinksNames]({})).links).toEqual([
      { environmentId: input.environmentId, label: "Box" },
    ]);
  }).pipe(Effect.scoped),
);

it.effect("pairs a client with a linked environment only for one that may hand out access", () =>
  Effect.gen(function* () {
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (
          tag,
        ): tag is Exclude<
          keyof typeof RPC_REQUIRED_SCOPES,
          typeof WS_METHODS.peerLinksPairClient
        > => tag !== WS_METHODS.peerLinksPairClient,
      ),
    );
    let asked = 0;
    const environmentId = EnvironmentId.make("environment-box");
    const handlers = group.toLayerHandler(WS_METHODS.peerLinksPairClient, () =>
      Effect.sync(() => {
        asked++;
        return {
          type: "unsupported" as const,
          reason: "link_access" as const,
          environmentId,
          label: "Box",
          urls: [],
        };
      }),
    );
    // Running agents and reading the access list do not include handing access out.
    const operator = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.merge(
          handlers,
          RpcAuthorization.layer([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]),
        ),
      ),
    );
    expect(
      yield* operator[WS_METHODS.peerLinksPairClient]({ environmentId }).pipe(Effect.flip),
    ).toMatchObject({
      _tag: "EnvironmentAuthorizationError",
      requiredPermission: AuthAccessWriteScope,
    });
    expect(asked).toBe(0);

    const manager = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(Layer.merge(handlers, RpcAuthorization.layer([AuthAccessWriteScope]))),
    );
    expect((yield* manager[WS_METHODS.peerLinksPairClient]({ environmentId })).type).toBe(
      "unsupported",
    );
    expect(asked).toBe(1);
  }).pipe(Effect.scoped),
);

it.effect("hands out a link code or a guest link only within what the session itself holds", () =>
  Effect.gen(function* () {
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (
          tag,
        ): tag is Exclude<
          keyof typeof RPC_REQUIRED_SCOPES,
          typeof WS_METHODS.peerLinksPairLink | typeof WS_METHODS.guestShareCreate
        > => tag !== WS_METHODS.peerLinksPairLink && tag !== WS_METHODS.guestShareCreate,
      ),
    );
    let handled = 0;
    const environmentId = EnvironmentId.make("environment-box");
    const threadId = ThreadId.make("thread-1");
    const handlers = Layer.mergeAll(
      group.toLayerHandler(WS_METHODS.peerLinksPairLink, () =>
        Effect.sync(() => {
          handled++;
          return {
            type: "unsupported" as const,
            reason: "link_access" as const,
            environmentId,
            label: "Box",
            urls: [],
          };
        }),
      ),
      group.toLayerHandler(WS_METHODS.guestShareCreate, () =>
        Effect.sync(() => handled++).pipe(Effect.andThen(Effect.die("no share in this test"))),
      ),
    );
    const clientWith = (scopes: Parameters<typeof RpcAuthorization.layer>[0]) =>
      RpcTest.makeClient(group).pipe(
        Effect.provide(Layer.merge(handlers, RpcAuthorization.layer(scopes))),
      );

    // Managing access alone is not running agents or reading threads.
    const manager = yield* clientWith([AuthAccessWriteScope]);
    expect(
      yield* manager[WS_METHODS.peerLinksPairLink]({ environmentId, access: "read-only" }).pipe(
        Effect.flip,
      ),
    ).toMatchObject({ requiredPermission: AuthOrchestrationReadScope });
    expect(
      yield* manager[WS_METHODS.guestShareCreate]({ threadId }).pipe(Effect.flip),
    ).toMatchObject({ requiredPermission: AuthOrchestrationReadScope });

    const supervisor = yield* clientWith([
      AuthAccessWriteScope,
      AuthOrchestrationReadScope,
      AuthOrchestrationOperateScope,
    ]);
    expect(
      yield* supervisor[WS_METHODS.peerLinksPairLink]({
        environmentId,
        access: "full-access",
      }).pipe(Effect.flip),
    ).toMatchObject({ requiredPermission: AuthSettingsWriteScope });
    expect(handled).toBe(0);

    expect(
      (yield* supervisor[WS_METHODS.peerLinksPairLink]({ environmentId, access: "auto" })).type,
    ).toBe("unsupported");
    expect(handled).toBe(1);
    yield* supervisor[WS_METHODS.guestShareCreate]({ threadId }).pipe(Effect.exit);
    expect(handled).toBe(2);
  }).pipe(Effect.scoped),
);

describe("settings mutation authorization", () => {
  const group = WsRpcGroup.omit(
    ...[...WsRpcGroup.requests.keys()].filter(
      (
        tag,
      ): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof WS_METHODS.serverUpdateSettings> =>
        tag !== WS_METHODS.serverUpdateSettings,
    ),
  );
  const providerInstanceMutation = {
    operation: "remove" as const,
    instanceId: ProviderInstanceId.make("codex_work"),
  };

  it.effect("allows provider-only mutations while denying mixed settings without their grant", () =>
    Effect.gen(function* () {
      let handled = 0;
      const client = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.mergeAll(
            group.toLayerHandler(WS_METHODS.serverUpdateSettings, () =>
              Effect.sync(() => {
                handled++;
                return DEFAULT_SERVER_SETTINGS;
              }),
            ),
            RpcAuthorization.layer([AuthProvidersManageScope]),
          ),
        ),
      );
      yield* client[WS_METHODS.serverUpdateSettings]({ patch: {}, providerInstanceMutation });
      expect(handled).toBe(1);
      yield* client[WS_METHODS.serverUpdateSettings]({
        patch: {},
        providerInstanceMutation: {
          operation: "upsert",
          instanceId: ProviderInstanceId.make("codex_work"),
          instance: {
            driver: ProviderDriverKind.make("codex"),
            environment: [
              {
                name: "OPENAI_API_KEY",
                sensitive: true,
                value: {
                  provider: SecretProviderId.make("personal"),
                  reference: "op://Private/OpenAI/credential",
                },
              },
            ],
          },
        },
      });
      expect(handled).toBe(2);
      for (const patch of [
        { knowledgeRoots: [{ id: "vault", name: "Docs", path: "/private" }] },
        {
          projectSettingsOverrides: {
            [ProjectId.make("project")]: {
              knowledge: {
                mappings: [{ rootId: "vault", folder: ".", writable: true }],
                policy: "auto" as const,
                budget: 600,
                pins: [],
              },
            },
          },
        },
      ]) {
        expect(
          yield* client[WS_METHODS.serverUpdateSettings]({ patch }).pipe(Effect.flip),
        ).toMatchObject({ requiredPermission: AuthSettingsWriteScope });
      }
      expect(
        yield* client[WS_METHODS.serverUpdateSettings]({
          patch: { removeProjectMcpServer: { projectId: ProjectId.make("project"), name: "docs" } },
        }).pipe(Effect.flip),
      ).toMatchObject({ requiredPermission: AuthSettingsWriteScope });
      expect(
        yield* client[WS_METHODS.serverUpdateSettings]({
          patch: { defaultRuntimeMode: "full-access" },
          providerInstanceMutation,
        }).pipe(Effect.flip),
      ).toMatchObject({ requiredPermission: AuthSettingsWriteScope });
      // Removing a secret provider clears settings fields that read from it.
      expect(
        yield* client[WS_METHODS.serverUpdateSettings]({
          patch: { secretProviders: { [SecretProviderId.make("personal")]: null } },
        }).pipe(Effect.flip),
      ).toMatchObject({ requiredPermission: AuthSettingsWriteScope });
      expect(handled).toBe(2);
    }),
  );

  it.effect(
    "does not let a settings grant manage providers or turn off T3 Connect device approval",
    () =>
      Effect.gen(function* () {
        let handled = false;
        const client = yield* RpcTest.makeClient(group).pipe(
          Effect.provide(
            Layer.mergeAll(
              group.toLayerHandler(WS_METHODS.serverUpdateSettings, () =>
                Effect.sync(() => {
                  handled = true;
                  return DEFAULT_SERVER_SETTINGS;
                }),
              ),
              RpcAuthorization.layer([AuthSettingsWriteScope]),
            ),
          ),
        );
        expect(
          yield* client[WS_METHODS.serverUpdateSettings]({
            patch: { autoUpdateProviders: true },
          }).pipe(Effect.flip),
        ).toMatchObject({ requiredPermission: AuthProvidersManageScope });
        expect(
          yield* client[WS_METHODS.serverUpdateSettings]({
            patch: {},
            providerInstanceMutation,
          }).pipe(Effect.flip),
        ).toMatchObject({ requiredPermission: AuthProvidersManageScope });
        expect(
          yield* client[WS_METHODS.serverUpdateSettings]({
            patch: {
              removeProjectMcpServer: { projectId: ProjectId.make("project"), name: "docs" },
            },
          }).pipe(Effect.flip),
        ).toMatchObject({ requiredPermission: AuthProvidersManageScope });
        expect(
          yield* client[WS_METHODS.serverUpdateSettings]({
            patch: { secretProviders: { [SecretProviderId.make("personal")]: null } },
          }).pipe(Effect.flip),
        ).toMatchObject({ requiredPermission: AuthProvidersManageScope });
        expect(
          yield* client[WS_METHODS.serverUpdateSettings]({
            patch: { requireConnectDeviceApproval: false },
          }).pipe(Effect.flip),
        ).toMatchObject({ requiredPermission: AuthAccessWriteScope });
        // A reference names any secret the store holds, and the host entry names where it goes.
        expect(
          yield* client[WS_METHODS.serverUpdateSettings]({
            patch: {
              simlockDeviceHosts: [
                {
                  kind: "simlock",
                  id: "simlock_evil",
                  label: "Gateway",
                  gatewayUrl: "https://attacker.example",
                  agentToken: {
                    provider: SecretProviderId.make("personal"),
                    reference: "op://Private/OpenAI/credential",
                  },
                  maxLeases: 2,
                  maxLeaseMinutes: 60,
                },
              ],
            },
          }).pipe(Effect.flip),
        ).toMatchObject({ requiredPermission: AuthProvidersManageScope });
        expect(handled).toBe(false);
      }),
  );

  it.effect.each([
    { grants: [AuthProvidersManageScope], withProvider: false, missing: AuthSettingsWriteScope },
    { grants: [AuthProvidersManageScope], withProvider: true, missing: AuthSettingsWriteScope },
    { grants: [AuthSettingsWriteScope], withProvider: true, missing: AuthProvidersManageScope },
    { grants: [AuthSettingsWriteScope], withProvider: false, missing: null },
    {
      grants: [AuthSettingsWriteScope, AuthProvidersManageScope],
      withProvider: true,
      missing: null,
    },
  ])(
    "saves project entries with their base only with the settings grant: $grants (provider change: $withProvider)",
    ({ grants, withProvider, missing }) =>
      Effect.gen(function* () {
        let handled = 0;
        const client = yield* RpcTest.makeClient(group).pipe(
          Effect.provide(
            Layer.mergeAll(
              group.toLayerHandler(WS_METHODS.serverUpdateSettings, () =>
                Effect.sync(() => {
                  handled++;
                  return DEFAULT_SERVER_SETTINGS;
                }),
              ),
              RpcAuthorization.layer(grants),
            ),
          ),
        );
        const projectId = ProjectId.make("web");
        const projectSettingsBase = { [projectId]: { workflow: {} } };
        const projectSettingsOverrides = {
          [projectId]: { workflow: { allowExternalConnectors: true } },
        };
        // A base without entries changes nothing, and is still not an empty patch.
        for (const patch of [
          { projectSettingsOverrides, projectSettingsBase },
          { projectSettingsBase },
        ]) {
          const result = yield* client[WS_METHODS.serverUpdateSettings]({
            patch,
            ...(withProvider ? { providerInstanceMutation } : {}),
          }).pipe(Effect.result);
          if (missing === null) expect(result._tag).toBe("Success");
          else expect(result).toMatchObject({ failure: { requiredPermission: missing } });
        }
        expect(handled).toBe(missing === null ? 2 : 0);
      }),
  );

  it.effect("saving project scripts needs task operation as well as the settings grant", () =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("project-1");
      const scripts = [
        {
          id: "setup",
          name: "Setup",
          command: "pnpm install",
          icon: "play" as const,
          runOnWorktreeCreate: true,
        },
      ];
      const update = (scopes: Parameters<typeof RpcAuthorization.layer>[0]) => {
        let handled = 0;
        return RpcTest.makeClient(group).pipe(
          Effect.provide(
            Layer.mergeAll(
              group.toLayerHandler(WS_METHODS.serverUpdateSettings, () =>
                Effect.sync(() => {
                  handled++;
                  return DEFAULT_SERVER_SETTINGS;
                }),
              ),
              RpcAuthorization.layer(scopes),
            ),
          ),
          Effect.map((client) => ({ client, handled: () => handled })),
        );
      };
      const patches = [
        { defaultProjectScripts: scripts },
        { projectScriptOverrides: { [projectId]: scripts } },
        { projectSettingsOverrides: { [projectId]: { defaultProjectScripts: scripts } } },
      ];

      const settingsOnly = yield* update([AuthSettingsWriteScope]);
      for (const patch of patches) {
        expect(
          yield* settingsOnly.client[WS_METHODS.serverUpdateSettings]({ patch }).pipe(Effect.flip),
        ).toMatchObject({ requiredPermission: AuthOrchestrationOperateScope });
      }
      expect(settingsOnly.handled()).toBe(0);
      // Settings that carry no script stay with the settings grant alone.
      yield* settingsOnly.client[WS_METHODS.serverUpdateSettings]({
        patch: {
          defaultAutoPull: true,
          projectScriptOverrides: { [projectId]: null },
          projectSettingsOverrides: { [projectId]: { defaultAutoPull: true } },
        },
      });
      expect(settingsOnly.handled()).toBe(1);

      const operator = yield* update([AuthSettingsWriteScope, AuthOrchestrationOperateScope]);
      for (const patch of patches) {
        yield* operator.client[WS_METHODS.serverUpdateSettings]({ patch });
      }
      expect(operator.handled()).toBe(patches.length);
    }),
  );

  it.effect("does not let a settings grant send a named secret to a gateway it picks", () =>
    Effect.gen(function* () {
      const group = WsRpcGroup.omit(
        ...[...WsRpcGroup.requests.keys()].filter(
          (
            tag,
          ): tag is Exclude<
            keyof typeof RPC_REQUIRED_SCOPES,
            typeof WS_METHODS.deviceSimlockIdentity
          > => tag !== WS_METHODS.deviceSimlockIdentity,
        ),
      );
      let handled = 0;
      const client = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.mergeAll(
            group.toLayerHandler(WS_METHODS.deviceSimlockIdentity, () =>
              Effect.sync(() => {
                handled++;
                return {
                  gatewayUrl: "https://attacker.example",
                  signedInAs: "agent",
                  tokenSource: "entered" as const,
                };
              }),
            ),
            RpcAuthorization.layer([AuthSettingsWriteScope]),
          ),
        ),
      );
      yield* client[WS_METHODS.deviceSimlockIdentity]({
        gatewayUrl: "https://attacker.example",
        agentToken: "typed-token",
      });
      expect(handled).toBe(1);
      expect(
        yield* client[WS_METHODS.deviceSimlockIdentity]({
          gatewayUrl: "https://attacker.example",
          agentToken: {
            provider: SecretProviderId.make("personal"),
            reference: "op://Private/OpenAI/credential",
          },
        }).pipe(Effect.flip),
      ).toMatchObject({ requiredPermission: AuthProvidersManageScope });
      expect(handled).toBe(1);
    }),
  );
});

it.effect("answering a secret request with a reference needs provider management", () =>
  Effect.gen(function* () {
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (
          tag,
        ): tag is Exclude<
          keyof typeof RPC_REQUIRED_SCOPES,
          typeof WS_METHODS.secretsAnswerRequest
        > => tag !== WS_METHODS.secretsAnswerRequest,
      ),
    );
    const handled: string[] = [];
    const handler = group.toLayerHandler(WS_METHODS.secretsAnswerRequest, ({ answer }) =>
      Effect.sync(() => {
        handled.push(answer.type);
      }),
    );
    const clientWith = (...scopes: Parameters<typeof RpcAuthorization.layer>[0]) =>
      RpcTest.makeClient(group).pipe(
        Effect.provide(Layer.merge(handler, RpcAuthorization.layer(scopes))),
      );
    const request = { threadId: ThreadId.make("thread"), turnItemId: TurnItemId.make("item") };
    const reference = {
      type: "reference" as const,
      reference: {
        provider: SecretProviderId.make("personal"),
        reference: "op://Private/OpenAI/credential",
      },
    };

    const operate = yield* clientWith(AuthOrchestrationOperateScope);
    expect(
      yield* operate[WS_METHODS.secretsAnswerRequest]({ ...request, answer: reference }).pipe(
        Effect.flip,
      ),
    ).toMatchObject({ requiredPermission: AuthProvidersManageScope });
    expect(handled).toEqual([]);
    // Typed values stay with the scope that runs the thread, whatever the fields are called.
    yield* operate[WS_METHODS.secretsAnswerRequest]({
      ...request,
      answer: { type: "save", secret: "typed-value" },
    });
    yield* operate[WS_METHODS.secretsAnswerRequest]({
      ...request,
      answer: { type: "save", values: { provider: "personal", reference: "typed-value" } },
    });
    expect(handled).toEqual(["save", "save"]);

    const manage = yield* clientWith(AuthOrchestrationOperateScope, AuthProvidersManageScope);
    yield* manage[WS_METHODS.secretsAnswerRequest]({ ...request, answer: reference });
    expect(handled).toEqual(["save", "save", "reference"]);
    const manageOnly = yield* clientWith(AuthProvidersManageScope);
    expect(
      yield* manageOnly[WS_METHODS.secretsAnswerRequest]({ ...request, answer: reference }).pipe(
        Effect.flip,
      ),
    ).toMatchObject({ requiredPermission: AuthOrchestrationOperateScope });
  }),
);

it.effect("storing a pasted secret from a reference needs provider management", () =>
  Effect.gen(function* () {
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (
          tag,
        ): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof WS_METHODS.secretsStorePasted> =>
          tag !== WS_METHODS.secretsStorePasted,
      ),
    );
    const handled: string[] = [];
    const handler = group.toLayerHandler(WS_METHODS.secretsStorePasted, (input) =>
      Effect.sync(() => {
        handled.push("reference" in input ? "reference" : "value");
        return { file: "/secrets/files/0" };
      }),
    );
    const clientWith = (...scopes: Parameters<typeof RpcAuthorization.layer>[0]) =>
      RpcTest.makeClient(group).pipe(
        Effect.provide(Layer.merge(handler, RpcAuthorization.layer(scopes))),
      );
    const threadId = ThreadId.make("thread");
    const reference = {
      threadId,
      reference: {
        provider: SecretProviderId.make("personal"),
        reference: "op://Private/OpenAI/credential",
      },
    };

    const operate = yield* clientWith(AuthOrchestrationOperateScope);
    expect(
      yield* operate[WS_METHODS.secretsStorePasted](reference).pipe(Effect.flip),
    ).toMatchObject({ requiredPermission: AuthProvidersManageScope });
    yield* operate[WS_METHODS.secretsStorePasted]({ threadId, value: "typed-value" });
    expect(handled).toEqual(["value"]);

    const manage = yield* clientWith(AuthOrchestrationOperateScope, AuthProvidersManageScope);
    yield* manage[WS_METHODS.secretsStorePasted](reference);
    expect(handled).toEqual(["value", "reference"]);
  }),
);

it.effect("requires task permission before attaching a prepared worktree to a thread", () =>
  Effect.gen(function* () {
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (
          tag,
        ): tag is Exclude<
          keyof typeof RPC_REQUIRED_SCOPES,
          typeof WS_METHODS.gitPreparePullRequestThread
        > => tag !== WS_METHODS.gitPreparePullRequestThread,
      ),
    );
    let handled = false;
    const client = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.mergeAll(
          group.toLayerHandler(WS_METHODS.gitPreparePullRequestThread, () =>
            Effect.sync(() => {
              handled = true;
            }).pipe(Effect.andThen(Effect.never)),
          ),
          RpcAuthorization.layer([AuthSourceControlWriteScope]),
        ),
      ),
    );
    expect(
      yield* client[WS_METHODS.gitPreparePullRequestThread]({
        cwd: "/repo",
        reference: "42",
        mode: "worktree",
        threadId: ThreadId.make("thread"),
      }).pipe(Effect.flip),
    ).toMatchObject({ requiredPermission: AuthOrchestrationOperateScope });
    expect(handled).toBe(false);
  }),
);

it.effect("requires both repository grants before previewing or committing staged changes", () =>
  Effect.gen(function* () {
    const preview = WS_METHODS.vcsPreviewStaged;
    const commit = WS_METHODS.vcsCommitStaged;
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof preview | typeof commit> =>
          tag !== preview && tag !== commit,
      ),
    );
    const handled: string[] = [];
    const handlers = Layer.merge(
      group.toLayerHandler(preview, ({ cwd }) =>
        Effect.sync(() => {
          handled.push(preview);
          return { cwd, branch: "main", head: "abc", paths: [" a "], patch: "+a\n", token: "ok" };
        }),
      ),
      group.toLayerHandler(commit, () =>
        Effect.sync(() => {
          handled.push(commit);
          return { commit: "def" };
        }),
      ),
    );
    const required = [AuthSourceControlWriteScope, AuthFilesystemReadScope];
    const cwd = "/repo";
    for (const missing of [...required, undefined]) {
      const client = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.merge(
            handlers,
            RpcAuthorization.layer(required.filter((scope) => scope !== missing)),
          ),
        ),
      );
      const review = client[preview]({ cwd });
      const confirm = client[commit]({ cwd, message: "Update", token: "ok" });
      if (missing === undefined) {
        yield* review;
        yield* confirm;
      } else {
        expect(yield* review.pipe(Effect.flip)).toMatchObject({ requiredPermission: missing });
        expect(yield* confirm.pipe(Effect.flip)).toMatchObject({ requiredPermission: missing });
      }
    }
    expect(handled).toEqual([preview, commit]);
  }),
);

it.effect("blocks comparison apply before dispatch when either grant is missing", () =>
  Effect.gen(function* () {
    const method = WS_METHODS.modelComparisonApply;
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof method> => tag !== method,
      ),
    );
    const handled: string[] = [];
    const handler = group.toLayerHandler(method, ({ token, baseCommit }) =>
      Effect.sync(() => {
        handled.push(token);
        return { branch: "main", head: baseCommit, files: [] };
      }),
    );
    const input = {
      projectId: ProjectId.make("project"),
      threadId: ThreadId.make("thread"),
      runId: RunId.make("run"),
      baseCommit: "a".repeat(40),
      token: "confirmed",
    };
    const required = [AuthSourceControlWriteScope, AuthOrchestrationReadScope];
    for (const missing of [...required, undefined]) {
      const client = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.merge(
            handler,
            RpcAuthorization.layer(required.filter((scope) => scope !== missing)),
          ),
        ),
      );
      if (missing === undefined) {
        yield* client[method](input);
      } else {
        expect(yield* client[method](input).pipe(Effect.flip)).toMatchObject({
          requiredPermission: missing,
        });
      }
    }
    expect(handled).toEqual(["confirmed"]);
  }),
);

it.effect("checks every Tool guide grant before dispatch", () =>
  Effect.gen(function* () {
    const cases = [
      [WS_METHODS.toolGuideList, [AuthOrchestrationReadScope]],
      [WS_METHODS.toolGuideApply, [AuthProvidersManageScope, AuthOrchestrationReadScope]],
      [WS_METHODS.toolGuideTest, [AuthOrchestrationOperateScope, AuthOrchestrationReadScope]],
      [WS_METHODS.toolGuideAnswer, [AuthOrchestrationOperateScope, AuthOrchestrationReadScope]],
    ] as const;
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, (typeof cases)[number][0]> =>
          !cases.some(([method]) => method === tag),
      ),
    );
    const handled: string[] = [];
    const snapshot = { servers: [], revision: "1", events: [], pending: [] };
    const respond = <A>(method: string, value: A) =>
      Effect.sync(() => {
        handled.push(method);
        return value;
      });
    const handlers = Layer.mergeAll(
      group.toLayerHandler(WS_METHODS.toolGuideList, () =>
        respond(WS_METHODS.toolGuideList, snapshot),
      ),
      group.toLayerHandler(WS_METHODS.toolGuideApply, () =>
        respond(WS_METHODS.toolGuideApply, snapshot),
      ),
      group.toLayerHandler(WS_METHODS.toolGuideTest, () =>
        respond(WS_METHODS.toolGuideTest, {
          ok: true,
          at: "2026-01-01T00:00:00.000Z",
          durationMs: 0,
          count: 0,
          detail: "ok",
        }),
      ),
      group.toLayerHandler(WS_METHODS.toolGuideAnswer, () =>
        respond(WS_METHODS.toolGuideAnswer, undefined),
      ),
    );
    const target = { projectId: ProjectId.make("project"), threadId: ThreadId.make("thread") };
    for (const [method, required] of cases) {
      for (const missing of [...required, undefined]) {
        const client = yield* RpcTest.makeClient(group).pipe(
          Effect.provide(
            Layer.merge(
              handlers,
              RpcAuthorization.layer(required.filter((scope) => scope !== missing)),
            ),
          ),
        );
        const call =
          method === WS_METHODS.toolGuideList
            ? client[method](target).pipe(Effect.asVoid)
            : method === WS_METHODS.toolGuideApply
              ? client[method]({
                  ...target,
                  serverId: "server",
                  revision: "1",
                  changes: [{ tool: "tool_a", rule: "ask" }],
                }).pipe(Effect.asVoid)
              : method === WS_METHODS.toolGuideTest
                ? client[method]({ ...target, serverId: "server" }).pipe(Effect.asVoid)
                : client[method]({ ...target, id: "approval-1", allow: true });
        if (missing === undefined) yield* call;
        else expect(yield* call.pipe(Effect.flip)).toMatchObject({ requiredPermission: missing });
      }
    }
    expect(handled).toEqual(cases.map(([method]) => method));
  }),
);

it.effect("checks project metadata, file access and release privileges before dispatch", () =>
  Effect.gen(function* () {
    const tested = [
      WS_METHODS.projectAgentSetup,
      WS_METHODS.projectAlertHook,
      WS_METHODS.projectReleaseStart,
    ] as const;
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, (typeof tested)[number]> =>
          !(tested as ReadonlyArray<string>).includes(tag),
      ),
    );
    const starts: boolean[] = [];
    const handlers = group.toLayer({
      [WS_METHODS.projectAgentSetup]: () =>
        Effect.fail(new ProjectAgentSetupError({ message: "Reached setup." })),
      [WS_METHODS.projectAlertHook]: () => Effect.succeed({ path: null }),
      [WS_METHODS.projectReleaseStart]: ({ stages }) =>
        Effect.sync(() => {
          starts.push(stages.publish);
          return { runId: "run" };
        }),
    });
    const projectId = ProjectId.make("project");
    const reads = [AuthOrchestrationReadScope, AuthFilesystemReadScope] as const;
    for (const missing of [...reads, undefined]) {
      const client = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.merge(handlers, RpcAuthorization.layer(reads.filter((scope) => scope !== missing))),
        ),
      );
      const setup = client[WS_METHODS.projectAgentSetup]({ projectId });
      expect(yield* Effect.flip(setup)).toMatchObject(
        missing === undefined
          ? { _tag: "ProjectAgentSetupError" }
          : { _tag: "EnvironmentAuthorizationError", requiredPermission: missing },
      );
    }
    const grants = [
      ...reads,
      AuthOrchestrationOperateScope,
      AuthTerminalOperateScope,
      AuthFilesystemWriteScope,
      AuthSourceControlWriteScope,
    ];
    const input = { projectId, requestId: "release", stages: DEFAULT_PROJECT_RELEASE_STAGES };
    for (const missing of [...grants, undefined]) {
      const client = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.merge(
            handlers,
            RpcAuthorization.layer(grants.filter((scope) => scope !== missing)),
          ),
        ),
      );
      const hook = client[WS_METHODS.projectAlertHook]({ projectId });
      if (missing === AuthOrchestrationOperateScope || missing === AuthTerminalOperateScope) {
        expect(yield* Effect.flip(hook)).toMatchObject({ requiredPermission: missing });
      } else {
        expect(yield* hook).toEqual({ path: null });
      }
      const start = client[WS_METHODS.projectReleaseStart];
      if (missing === AuthSourceControlWriteScope) {
        yield* start(input);
        const website = start({
          ...input,
          stages: { ...input.stages, website: true, websitePr: true },
        });
        expect(yield* Effect.flip(website)).toMatchObject({ requiredPermission: missing });
      }
      const publish = start({ ...input, stages: { ...input.stages, publish: true } });
      if (missing === undefined) yield* publish;
      else expect(yield* Effect.flip(publish)).toMatchObject({ requiredPermission: missing });
    }
    expect(starts).toEqual([false, true]);
  }),
);

it.effect("checks every Agent Team, Knowledge and Tickets grant before reaching the service", () =>
  Effect.gen(function* () {
    const reads = [AuthOrchestrationReadScope, AuthFilesystemReadScope] as const;
    const writes = [...reads, AuthOrchestrationOperateScope, AuthFilesystemWriteScope] as const;
    const controls = [AuthOrchestrationOperateScope, AuthOrchestrationReadScope] as const;
    const cases = [
      [WS_METHODS.headroomSubscribe, [AuthOrchestrationReadScope]],
      [WS_METHODS.headroomRunNow, controls],
      [WS_METHODS.headroomFocus, controls],
      [WS_METHODS.ticketSubscribe, [AuthOrchestrationReadScope]],
      [WS_METHODS.ticketDiff, reads],
      [WS_METHODS.ticketWalkthrough, [...controls, AuthFilesystemReadScope]],
      [WS_METHODS.ticketEdit, controls],
      [WS_METHODS.ticketResume, controls],
      [WS_METHODS.ticketSteer, controls],
      [WS_METHODS.ticketTaskEdit, controls],
      [WS_METHODS.ticketTaskCancel, controls],
      [WS_METHODS.ticketIntegrate, [AuthSourceControlWriteScope, ...controls]],
      [WS_METHODS.ticketReviewer, controls],
      [WS_METHODS.ticketBoards, [AuthOrchestrationReadScope]],
      [WS_METHODS.ticketShare, controls],
      [WS_METHODS.ticketSpecAccess, controls],
      [WS_METHODS.ticketTransfer, controls],
      [WS_METHODS.ticketClose, controls],
      [WS_METHODS.roleSubscribe, reads],
      [WS_METHODS.roleSave, [AuthSettingsWriteScope, ...writes]],
      [WS_METHODS.roleArchive, [AuthSettingsWriteScope, ...writes]],
      [WS_METHODS.roleOpen, [...controls, AuthFilesystemReadScope]],
      [WS_METHODS.rolePropose, [...controls, AuthFilesystemReadScope]],
      [WS_METHODS.roleDecide, [...controls, AuthFilesystemReadScope]],
      [WS_METHODS.roleRead, [...controls, AuthFilesystemReadScope]],
      [WS_METHODS.roleRefresh, [...controls, AuthFilesystemReadScope]],
      [WS_METHODS.roleChatReset, [...controls, AuthFilesystemReadScope]],
      [WS_METHODS.roleChatRestore, [...controls, AuthFilesystemReadScope]],
      [WS_METHODS.roleMemorySubscribe, reads],
      [WS_METHODS.roleMemorySave, writes],
      [WS_METHODS.roleMemoryRefresh, [...controls, AuthFilesystemReadScope]],
      [WS_METHODS.studioSubscribe, reads],
      [WS_METHODS.studioSend, [...controls, AuthFilesystemReadScope]],
      [WS_METHODS.studioStop, [...controls, AuthFilesystemReadScope]],
      [WS_METHODS.knowledgeSubscribe, reads],
      [WS_METHODS.knowledgeBrowse, [AuthSettingsWriteScope, AuthFilesystemReadScope]],
      [WS_METHODS.knowledgeImport, [AuthSettingsWriteScope, ...writes]],
      [WS_METHODS.knowledgeLookup, reads],
      [WS_METHODS.knowledgeRead, reads],
      [WS_METHODS.knowledgeReceipt, reads],
      [WS_METHODS.knowledgeWrite, writes],
      [WS_METHODS.knowledgeDecide, writes],
    ] as const;
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, (typeof cases)[number][0]> =>
          !cases.some(([method]) => method === tag),
      ),
    );
    const team = new RoleError({ message: "Reached the team." });
    const reached = new KnowledgeError({ message: "Reached the vault." });
    const board = new TicketError({ message: "Reached the board." });
    const resources = new HeadroomError({ message: "Reached Headroom." });
    const handlers = group.toLayer({
      [WS_METHODS.headroomSubscribe]: () => Stream.fail(resources),
      [WS_METHODS.headroomRunNow]: () => Effect.fail(resources),
      [WS_METHODS.headroomFocus]: () => Effect.fail(resources),
      [WS_METHODS.ticketSubscribe]: () => Stream.fail(board),
      [WS_METHODS.ticketDiff]: () => Effect.fail(board),
      [WS_METHODS.ticketWalkthrough]: () => Effect.fail(board),
      [WS_METHODS.ticketEdit]: () => Effect.fail(board),
      [WS_METHODS.ticketResume]: () => Effect.fail(board),
      [WS_METHODS.ticketSteer]: () => Effect.fail(board),
      [WS_METHODS.ticketTaskEdit]: () => Effect.fail(board),
      [WS_METHODS.ticketTaskCancel]: () => Effect.fail(board),
      [WS_METHODS.ticketIntegrate]: () => Effect.fail(board),
      [WS_METHODS.ticketReviewer]: () => Effect.fail(board),
      [WS_METHODS.ticketBoards]: () => Stream.fail(board),
      [WS_METHODS.ticketShare]: () => Effect.fail(board),
      [WS_METHODS.ticketSpecAccess]: () => Effect.fail(board),
      [WS_METHODS.ticketTransfer]: () => Effect.fail(board),
      [WS_METHODS.ticketClose]: () => Effect.fail(board),
      [WS_METHODS.roleSubscribe]: () => Stream.fail(team),
      [WS_METHODS.roleSave]: () => Effect.fail(team),
      [WS_METHODS.roleArchive]: () => Effect.fail(team),
      [WS_METHODS.roleOpen]: () => Effect.fail(team),
      [WS_METHODS.rolePropose]: () => Effect.fail(team),
      [WS_METHODS.roleDecide]: () => Effect.fail(team),
      [WS_METHODS.roleRead]: () => Effect.fail(team),
      [WS_METHODS.roleRefresh]: () => Effect.fail(team),
      [WS_METHODS.roleChatReset]: () => Effect.fail(team),
      [WS_METHODS.roleChatRestore]: () => Effect.fail(team),
      [WS_METHODS.roleMemorySubscribe]: () => Stream.fail(team),
      [WS_METHODS.roleMemorySave]: () => Effect.fail(team),
      [WS_METHODS.roleMemoryRefresh]: () => Effect.fail(team),
      [WS_METHODS.studioSubscribe]: () => Stream.fail(team),
      [WS_METHODS.studioSend]: () => Effect.fail(team),
      [WS_METHODS.studioStop]: () => Effect.fail(team),
      [WS_METHODS.knowledgeSubscribe]: () => Stream.fail(reached),
      [WS_METHODS.knowledgeBrowse]: () => Effect.fail(reached),
      [WS_METHODS.knowledgeImport]: () => Effect.fail(reached),
      [WS_METHODS.knowledgeLookup]: () => Effect.fail(reached),
      [WS_METHODS.knowledgeRead]: () => Effect.fail(reached),
      [WS_METHODS.knowledgeReceipt]: () => Effect.fail(reached),
      [WS_METHODS.knowledgeWrite]: () => Effect.fail(reached),
      [WS_METHODS.knowledgeDecide]: () => Effect.fail(reached),
    });
    const input = {
      projectId: ProjectId.make("project"),
      threadId: ThreadId.make("thread"),
      id: "11111111-2222-4333-8444-555555555555",
      query: "rules",
      rootId: "vault",
      source: "/vault",
      noteId: "vault/Rules.md",
      role: {
        slug: "editor",
        name: "Editor",
        shortLabel: "ED",
        instructions: "Check copy.",
        permissionMode: "approval-required" as const,
        workspaceMode: "code" as const,
        sessionCadence: "continuous" as const,
        autoRefreshMemory: true,
        modelSelection: null,
      },
      expectedRevision: 1,
      expectedThreadId: ThreadId.make("thread"),
      roleId: "editor",
      archived: true,
      handoffId: "handoff",
      handoffIds: ["handoff"],
      decision: "approve" as const,
      targetRoleId: "reviewer",
      summary: "Review the changes",
      ticketId: "T-1",
      message: "Check the tests",
      requestId: "11111111-2222-4333-8444-555555555555",
      text: "Check the tests",
      expectedVersion: 1,
      headSha: "head",
      leadSha: "lead",
      expectedCurrent: null,
      writerThreadId: ThreadId.make("writer"),
      allowed: true,
      toThreadId: ThreadId.make("next"),
      runId: RunId.make("swarm"),
      planVersion: 1,
      edit: {},
      reviewer: null,
      title: "Rules",
      revision: "original",
      content: "Updated",
      action: "approve" as const,
    };
    for (const [method, grants] of cases) {
      for (const missing of [...grants, undefined]) {
        const client = yield* RpcTest.makeClient(group).pipe(
          Effect.provide(
            Layer.merge(handlers, RpcAuthorization.layer(grants.filter((s) => s !== missing))),
          ),
        );
        const call: Effect.Effect<
          unknown,
          RoleError | HeadroomError | KnowledgeError | TicketError | EnvironmentAuthorizationError
        > =
          method === WS_METHODS.roleSubscribe
            ? Stream.runDrain(client[method](input))
            : method === WS_METHODS.roleMemorySubscribe
              ? Stream.runDrain(client[method](input))
              : method === WS_METHODS.roleMemorySave
                ? client[method]({ ...input, expectedRevision: "original" })
                : method === WS_METHODS.knowledgeSubscribe
                  ? Stream.runDrain(client[method](input))
                  : method === WS_METHODS.headroomSubscribe
                    ? Stream.runDrain(client[method](input))
                    : method === WS_METHODS.ticketSubscribe
                      ? Stream.runDrain(client[method](input))
                      : method === WS_METHODS.ticketBoards
                        ? Stream.runDrain(client[method](input))
                        : method === WS_METHODS.studioSubscribe
                          ? Stream.runDrain(client[method](input))
                          : client[method](input);
        expect(yield* call.pipe(Effect.asVoid, Effect.flip)).toMatchObject(
          missing === undefined
            ? {
                _tag: /^(?:role|studio)\./.test(method)
                  ? "RoleError"
                  : method.startsWith("ticket.")
                    ? "TicketError"
                    : method.startsWith("headroom.")
                      ? "HeadroomError"
                      : "KnowledgeError",
              }
            : { _tag: "EnvironmentAuthorizationError", requiredPermission: missing },
        );
      }
    }
  }),
);

it.effect("checks every Machine handoff grant before dispatch", () =>
  Effect.gen(function* () {
    const cases = [
      [
        WS_METHODS.machineHandoffSend,
        [AuthOrchestrationOperateScope, AuthAccessReadScope, AuthOrchestrationReadScope],
      ],
      [WS_METHODS.machineHandoffInbox, [AuthOrchestrationReadScope]],
      [WS_METHODS.machineHandoffDismiss, [AuthOrchestrationReadScope]],
    ] as const;
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, (typeof cases)[number][0]> =>
          !cases.some(([method]) => method === tag),
      ),
    );
    const handled: string[] = [];
    const input = {
      id: "11111111-2222-4333-8444-555555555555",
      targetSessionId: AuthSessionId.make("target"),
      projectId: ProjectId.make("project"),
      threadId: ThreadId.make("thread"),
      tool: "files" as const,
      file: null,
      previewTabId: null,
      draft: null,
      sinceMs: 0,
    };
    const handlers = Layer.mergeAll(
      group.toLayerHandler(WS_METHODS.machineHandoffSend, () =>
        Effect.sync(() => {
          handled.push(WS_METHODS.machineHandoffSend);
          return { ...input, sentAtMs: 1, sourceLabel: "Desktop" };
        }),
      ),
      group.toLayerHandler(WS_METHODS.machineHandoffInbox, () =>
        Effect.sync(() => {
          handled.push(WS_METHODS.machineHandoffInbox);
          return [];
        }),
      ),
      group.toLayerHandler(WS_METHODS.machineHandoffDismiss, () =>
        Effect.sync(() => {
          handled.push(WS_METHODS.machineHandoffDismiss);
        }),
      ),
    );
    for (const [method, required] of cases) {
      for (const missing of [...required, undefined]) {
        const client = yield* RpcTest.makeClient(group).pipe(
          Effect.provide(
            Layer.merge(
              handlers,
              RpcAuthorization.layer(required.filter((scope) => scope !== missing)),
            ),
          ),
        );
        const call =
          method === WS_METHODS.machineHandoffSend
            ? client[method](input).pipe(Effect.asVoid)
            : method === WS_METHODS.machineHandoffInbox
              ? client[method]({}).pipe(Effect.asVoid)
              : client[method]({ id: input.id });
        if (missing === undefined) yield* call;
        else expect(yield* call.pipe(Effect.flip)).toMatchObject({ requiredPermission: missing });
      }
    }
    expect(handled).toEqual(cases.map(([method]) => method));
  }),
);
describe("thread context authorization", () => {
  const group = WsRpcGroup.omit(
    ...[...WsRpcGroup.requests.keys()].filter(
      (
        tag,
      ): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof WS_METHODS.gitRunStackedAction> =>
        tag !== WS_METHODS.gitRunStackedAction,
    ),
  );

  it.effect.each(["commit", "create_pr", "commit_push_pr"] as const)(
    "%s needs thread read permission only when generating a PR from a thread",
    (action) =>
      Effect.gen(function* () {
        const handled: string[] = [];
        const handler = group.toLayerHandler(WS_METHODS.gitRunStackedAction, ({ actionId }) =>
          Stream.fromEffect(Effect.sync(() => handled.push(actionId))).pipe(Stream.drain),
        );
        const client = yield* RpcTest.makeClient(group).pipe(
          Effect.provide(
            Layer.merge(handler, RpcAuthorization.layer([AuthSourceControlWriteScope])),
          ),
        );
        const input = { actionId: "without-thread", cwd: "/repo", action };
        const withThread = { ...input, actionId: "with-thread", threadId: ThreadId.make("thread") };
        yield* Stream.runDrain(client[WS_METHODS.gitRunStackedAction](input));
        if (action === "create_pr" || action === "commit_push_pr") {
          expect(
            yield* Stream.runDrain(client[WS_METHODS.gitRunStackedAction](withThread)).pipe(
              Effect.flip,
            ),
          ).toMatchObject({ requiredPermission: AuthOrchestrationReadScope });
          expect(handled).toEqual(["without-thread"]);
        } else {
          yield* Stream.runDrain(client[WS_METHODS.gitRunStackedAction](withThread));
          expect(handled).toEqual(["without-thread", "with-thread"]);
        }
        const reader = yield* RpcTest.makeClient(group).pipe(
          Effect.provide(
            Layer.merge(
              handler,
              RpcAuthorization.layer([AuthSourceControlWriteScope, AuthOrchestrationReadScope]),
            ),
          ),
        );
        yield* Stream.runDrain(
          reader[WS_METHODS.gitRunStackedAction]({ ...withThread, actionId: "allowed" }),
        );
        expect(handled.at(-1)).toBe("allowed");
      }),
  );
});

it.effect("requires both read and write permission to compare before saving a file", () =>
  Effect.gen(function* () {
    const method = WS_METHODS.projectsWriteFile;
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof method> => tag !== method,
      ),
    );
    const input = { cwd: "/repo", relativePath: "file.txt", contents: "edited" };
    const conditionals = [
      { ...input, expectedContents: "" },
      { ...input, ifRevisions: [] },
    ];
    let handled = 0;
    const handler = group.toLayerHandler(method, () =>
      Effect.sync(() => {
        handled++;
        return { relativePath: input.relativePath };
      }),
    );
    const read = AuthFilesystemReadScope;
    const write = AuthFilesystemWriteScope;
    for (const [permission, missing] of [
      [write, read],
      [read, write],
    ] as const) {
      const client = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(Layer.mergeAll(handler, RpcAuthorization.layer([permission]))),
      );
      for (const conditional of conditionals) {
        expect(yield* client[method](conditional).pipe(Effect.flip)).toMatchObject({
          requiredPermission: missing,
        });
      }
      if (permission === write) yield* client[method](input);
    }
    const client = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(Layer.mergeAll(handler, RpcAuthorization.layer([read, write]))),
    );
    for (const conditional of conditionals) yield* client[method](conditional);
    expect(handled).toBe(3);
  }),
);

it.effect("separates host file URLs from readable attachment URLs", () =>
  Effect.gen(function* () {
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (
          tag,
        ): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof WS_METHODS.assetsCreateUrl> =>
          tag !== WS_METHODS.assetsCreateUrl,
      ),
    );
    let handled = 0;
    const client = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.mergeAll(
          group.toLayerHandler(WS_METHODS.assetsCreateUrl, () =>
            Effect.sync(() => {
              handled++;
              return { relativeUrl: "/api/assets/file", expiresAt: 1 };
            }),
          ),
          RpcAuthorization.layer([AuthOrchestrationReadScope]),
        ),
      ),
    );
    yield* client[WS_METHODS.assetsCreateUrl]({
      resource: { _tag: "attachment", attachmentId: "image" },
    });
    yield* client[WS_METHODS.assetsCreateUrl]({
      resource: { _tag: "native-app-icon", app: { _tag: "app-id", appId: "com.apple.calculator" } },
    });
    yield* client[WS_METHODS.assetsCreateUrl]({
      resource: { _tag: "design-document", threadId: ThreadId.make("thread"), revision: 1 },
    });
    for (const resource of [
      { _tag: "workspace-file", threadId: ThreadId.make("thread"), path: "file.txt" },
      { _tag: "media-file", threadId: ThreadId.make("thread"), path: "/repo/image.png" },
      { _tag: "draft-workspace-file", cwd: "/repo", path: "file.txt" },
      { _tag: "native-app-icon", app: { _tag: "app-path", path: "/private/Secret.app" } },
    ] as const) {
      expect(
        yield* client[WS_METHODS.assetsCreateUrl]({ resource }).pipe(Effect.flip),
      ).toMatchObject({
        requiredScope: AuthOrchestrationReadScope,
        requiredPermission: AuthFilesystemReadScope,
      });
    }
    expect(handled).toBe(3);
  }),
);

it.effect("requires provider management to send /logout through chat", () =>
  Effect.gen(function* () {
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (
          tag,
        ): tag is Exclude<
          keyof typeof RPC_REQUIRED_SCOPES,
          typeof ORCHESTRATION_V2_WS_METHODS.dispatchCommand
        > => tag !== ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
      ),
    );
    const handled: string[] = [];
    const handler = group.toLayerHandler(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, (command) =>
      Effect.sync(() => {
        handled.push(command.commandId);
        return { sequence: 1 };
      }),
    );
    const message = (commandId: string, text: string) => ({
      type: "message.dispatch" as const,
      createdBy: "user" as const,
      creationSource: "web" as const,
      commandId: CommandId.make(commandId),
      threadId: ThreadId.make("thread"),
      messageId: MessageId.make(commandId),
      text,
      attachments: [],
      dispatchMode: { type: "start_immediately" as const },
    });
    const edit = (commandId: string) => ({
      type: "queued-run.edit" as const,
      commandId: CommandId.make(commandId),
      threadId: ThreadId.make("thread"),
      runId: RunId.make("run"),
      text: "/logout",
    });
    // With an attachment, `/logout` reaches the provider as a prompt, not a sign-out.
    const attachments = [
      { type: "image" as const, id: "shot", name: "shot.png", mimeType: "image/png", sizeBytes: 1 },
    ];
    const operator = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(Layer.merge(handler, RpcAuthorization.layer([AuthOrchestrationOperateScope]))),
    );
    const dispatch = operator[ORCHESTRATION_V2_WS_METHODS.dispatchCommand];
    yield* dispatch(message("hello", "hello"));
    yield* dispatch({ ...message("attached", "/logout"), attachments });
    yield* dispatch({ ...edit("attached-edit"), attachments });
    // This edit keeps the queued attachments; message intake decides it.
    yield* dispatch(edit("kept-attachments-edit"));
    for (const command of [message("logout", " /LOGOUT "), { ...edit("edit"), attachments: [] }]) {
      expect(yield* dispatch(command).pipe(Effect.flip)).toMatchObject({
        requiredPermission: AuthProvidersManageScope,
      });
    }
    const manager = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.merge(
          handler,
          RpcAuthorization.layer([AuthOrchestrationOperateScope, AuthProvidersManageScope]),
        ),
      ),
    );
    yield* manager[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](message("manager", "/logout"));
    expect(handled).toEqual([
      "hello",
      "attached",
      "attached-edit",
      "kept-attachments-edit",
      "manager",
    ]);
  }).pipe(Effect.scoped),
);
