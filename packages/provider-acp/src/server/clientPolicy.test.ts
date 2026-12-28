// oxlint-disable effecttsgo/node-builtin-import -- builds platform-native absolute paths for the policy cases
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as EffectAcpSchema from "effect-acp/compat";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  acpClientExecuteDisposition,
  acpMcpToolApprovalElicitationDisposition,
  acpPermissionDisposition,
  makeAcpClientPolicyGrants,
  type AcpRuntimePolicy,
} from "./clientPolicy.ts";
import { isT3McpFallbackCommand } from "./t3McpRequest.ts";

function permissionRequest(
  kind: EffectAcpSchema.RequestPermissionRequest["toolCall"]["kind"],
  locations?: ReadonlyArray<EffectAcpSchema.ToolCallLocation>,
): EffectAcpSchema.RequestPermissionRequest {
  return {
    options: [],
    sessionId: "permission-session",
    toolCall: {
      ...(kind === undefined ? {} : { kind }),
      ...(locations === undefined ? {} : { locations }),
      toolCallId: "permission-tool-call",
    },
  };
}

describe("acpPermissionDisposition", () => {
  const cwd = NodePath.resolve(process.cwd(), "acp-permission-workspace");
  const writableRoot = NodePath.resolve(process.cwd(), "acp-additional-writable-root");
  const policy: AcpRuntimePolicy = {
    runtimeMode: "full-access",
    cwd,
    approvalPolicy: "never",
    sandboxPolicy: {
      type: "workspaceWrite",
      writableRoots: [writableRoot],
      networkAccess: false,
    },
  };

  it("auto-allows mutations only when every location is in cwd or an additional writable root", () => {
    assert.equal(
      acpPermissionDisposition(policy, permissionRequest("edit", [{ path: "src/index.ts" }])),
      "allow",
    );
    assert.equal(
      acpPermissionDisposition(
        policy,
        permissionRequest("delete", [{ path: NodePath.join(writableRoot, "generated.ts") }]),
      ),
      "allow",
    );
    assert.equal(
      acpPermissionDisposition(
        policy,
        permissionRequest("move", [
          { path: NodePath.join(cwd, "from.ts") },
          { path: NodePath.join(writableRoot, "to.ts") },
        ]),
      ),
      "allow",
    );
    // A multi-folder thread's other folders are writable roots too.
    const tracked: AcpRuntimePolicy = {
      ...policy,
      sandboxPolicy: { type: "workspaceWrite", networkAccess: false },
      workspace: { extraRoots: [writableRoot] },
    };
    const edit = (path: string) =>
      acpPermissionDisposition(tracked, permissionRequest("edit", [{ path }]));
    assert.equal(edit(NodePath.join(writableRoot, "generated.ts")), "allow");
    assert.equal(edit(NodePath.resolve(process.cwd(), "untracked-folder", "file.ts")), "deny");
  });

  it("auto-accept-edits approves file changes inside the thread's folders and asks for the rest", () => {
    const autoAcceptEdits: AcpRuntimePolicy = { runtimeMode: "auto-accept-edits", cwd };
    const outside = NodePath.resolve(process.cwd(), "outside-acp-permission-workspace", "file.ts");
    for (const kind of ["edit", "delete", "move"] as const) {
      assert.equal(
        acpPermissionDisposition(autoAcceptEdits, permissionRequest(kind, [{ path: "src/a.ts" }])),
        "allow",
      );
      assert.equal(
        acpPermissionDisposition(autoAcceptEdits, permissionRequest(kind, [{ path: outside }])),
        "ask",
      );
      assert.equal(
        acpPermissionDisposition(
          autoAcceptEdits,
          permissionRequest(kind, [{ path: NodePath.join(cwd, "inside.ts") }, { path: outside }]),
        ),
        "ask",
      );
      assert.equal(
        acpPermissionDisposition(autoAcceptEdits, permissionRequest(kind, [{ path: "../up.ts" }])),
        "ask",
      );
      // Without a location there is no folder to check, so the user decides.
      assert.equal(acpPermissionDisposition(autoAcceptEdits, permissionRequest(kind)), "ask");
    }
    // A multi-folder thread's other folders count as its own.
    assert.equal(
      acpPermissionDisposition(
        { ...autoAcceptEdits, workspace: { extraRoots: [writableRoot] } },
        permissionRequest("edit", [{ path: NodePath.join(writableRoot, "generated.ts") }]),
      ),
      "allow",
    );
    for (const kind of ["execute", "fetch", "other"] as const) {
      assert.equal(acpPermissionDisposition(autoAcceptEdits, permissionRequest(kind)), "ask");
    }
    assert.equal(acpPermissionDisposition(autoAcceptEdits, permissionRequest("read")), "allow");
    for (const kind of [undefined, "edit", "read"] as const) {
      const commandSubjectRequest: EffectAcpSchema.RequestPermissionRequest = {
        ...permissionRequest(kind, [{ path: "src/a.ts" }]),
        subject: { type: "command", command: "rm -rf /tmp/probe", cwd },
      };
      assert.equal(acpPermissionDisposition(autoAcceptEdits, commandSubjectRequest), "ask");
      assert.equal(
        acpPermissionDisposition({ runtimeMode: "approval-required", cwd }, commandSubjectRequest),
        "ask",
      );
      assert.equal(
        acpPermissionDisposition(
          {
            runtimeMode: "full-access",
            cwd,
            approvalPolicy: "never",
            sandboxPolicy: { type: "workspaceWrite", writableRoots: [], networkAccess: false },
          },
          commandSubjectRequest,
        ),
        "deny",
      );
      assert.equal(
        acpPermissionDisposition(
          {
            runtimeMode: "full-access",
            cwd,
            approvalPolicy: "never",
            sandboxPolicy: { type: "readOnly" },
          },
          commandSubjectRequest,
        ),
        "deny",
      );
    }
    assert.equal(
      acpPermissionDisposition(
        { ...autoAcceptEdits, approvalPolicy: "on-request" },
        permissionRequest("edit", [{ path: "src/a.ts" }]),
      ),
      "ask",
    );
    // Full access and Auto are not narrowed.
    for (const runtimeMode of ["full-access", "auto"] as const) {
      assert.equal(
        acpPermissionDisposition(
          { runtimeMode, cwd },
          permissionRequest("edit", [{ path: outside }]),
        ),
        "allow",
      );
    }
  });

  it("asks about a file change whose path may mean another file to the agent", () => {
    const autoAcceptEdits: AcpRuntimePolicy = { runtimeMode: "auto-accept-edits", cwd };
    const edit = (path: unknown) =>
      acpPermissionDisposition(
        autoAcceptEdits,
        permissionRequest("edit", [{ path }] as ReadonlyArray<EffectAcpSchema.ToolCallLocation>),
      );
    assert.equal(edit("src/a.ts"), "allow");
    assert.equal(edit("./src/../src/a.ts"), "allow");
    for (const path of [
      "",
      " ",
      "\n",
      7,
      null,
      undefined,
      ["src/a.ts"],
      "~",
      "~/notes.txt",
      "~other/notes.txt",
      `file://${cwd}/src/a.ts`,
      "file:src/a.ts",
      "vscode-remote://host/src/a.ts",
      "src/a.ts\0",
      `${cwd}/src/a.ts\0.png`,
      "src/../../up.ts",
      `${cwd}/../up.ts`,
    ]) {
      assert.equal(edit(path), "ask", JSON.stringify(path));
    }
    if (NodePath.sep === "/") {
      for (const path of ["C:\\work\\a.ts", "C:a.ts", "\\\\host\\share\\a.ts", "src\\..\\a.ts"]) {
        assert.equal(edit(path), "ask", path);
      }
    }
  });

  it("reads a request's diffs and raw input as well as its locations", () => {
    const autoAcceptEdits: AcpRuntimePolicy = { runtimeMode: "auto-accept-edits", cwd };
    const outside = NodePath.resolve(process.cwd(), "outside-acp-permission-workspace", "file.ts");
    const edit = (toolCall: Record<string, unknown>) =>
      acpPermissionDisposition(autoAcceptEdits, {
        options: [],
        sessionId: "permission-session",
        toolCall: { kind: "edit", toolCallId: "permission-tool-call", ...toolCall },
      } as EffectAcpSchema.RequestPermissionRequest);
    const inside = [{ path: "src/a.ts" }];
    assert.equal(edit({ locations: inside, rawInput: { path: "src/a.ts" } }), "allow");
    assert.equal(edit({ content: [{ type: "diff", path: "src/a.ts", newText: "" }] }), "allow");
    assert.equal(edit({ rawInput: { file_path: "src/a.ts", command: "write" } }), "allow");
    for (const toolCall of [
      { locations: inside, content: [{ type: "diff", path: outside, newText: "" }] },
      { locations: inside, rawInput: { path: outside } },
      // The same key under another spelling still counts.
      { locations: inside, rawInput: { path: "src/a.ts", filePath: outside } },
      { locations: inside, rawInput: { path: "src/a.ts", file_path: outside } },
      { locations: inside, rawInput: { path: 7 } },
      { locations: inside, rawInput: { path: " " } },
      { locations: inside, content: [{ type: "diff", newText: "" }] },
      { locations: inside, content: [{ type: "diff", changes: {} }] },
      { locations: inside, content: [{ type: "_t3_unknown", originalType: "_patch", raw: {} }] },
      { locations: inside, content: "diff" },
      { locations: { path: "src/a.ts" } },
      // A diff that carries a path beside its changes changes both.
      {
        content: [
          { type: "diff", path: outside, changes: [{ operation: "modify", path: "src/a.ts" }] },
        ],
      },
      { content: [{ type: "diff", changes: [{ operation: "_swap", path: "src/a.ts" }] }] },
      {
        content: [
          { type: "diff", changes: [{ operation: "move", oldPath: outside, path: "src/a.ts" }] },
        ],
      },
      { content: [{ type: "diff", changes: [{ operation: "move", path: "src/a.ts" }] }] },
      // No path at all.
      {},
      { locations: [] },
      { rawInput: "src/a.ts" },
    ]) {
      assert.equal(edit(toolCall), "ask", JSON.stringify(toolCall));
    }
  });

  it("auto-allows read-kind permission requests under on-request approval", () => {
    for (const runtimePolicy of [
      { ...policy, approvalPolicy: "on-request" },
      { ...policy, approvalPolicy: "on-request", sandboxPolicy: { type: "readOnly" } },
      { runtimeMode: "approval-required", cwd },
    ] satisfies ReadonlyArray<AcpRuntimePolicy>) {
      for (const kind of ["read", "search", "think"] as const) {
        assert.equal(acpPermissionDisposition(runtimePolicy, permissionRequest(kind)), "allow");
      }
      for (const kind of ["edit", "delete", "move", "execute", "fetch", "other"] as const) {
        assert.equal(acpPermissionDisposition(runtimePolicy, permissionRequest(kind)), "ask");
      }
    }
  });

  it.effect("denies mutations through workspace symlinks that escape the writable roots", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspace = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-acp-permission-workspace-",
      });
      const outside = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-acp-permission-outside-",
      });
      const platform = yield* HostProcess.Platform;
      const outsideFile = path.join(outside, "existing.ts");
      yield* fileSystem.writeFileString(outsideFile, "outside");
      yield* Effect.promise(() =>
        NodeFSP.symlink(outside, path.join(workspace, "linked-directory"), "junction"),
      );
      // Windows without Developer Mode can link the directory but not the file itself.
      const linkedFile = yield* fileSystem
        .symlink(outsideFile, path.join(workspace, "linked-file.ts"))
        .pipe(
          Effect.as("linked-file.ts"),
          Effect.catchIf(
            (error) => platform === "win32" && error.reason._tag === "PermissionDenied",
            () => Effect.succeed("linked-directory/existing.ts"),
          ),
        );

      const realPolicy: AcpRuntimePolicy = {
        runtimeMode: "full-access",
        cwd: workspace,
        approvalPolicy: "never",
        sandboxPolicy: {
          type: "workspaceWrite",
          writableRoots: [],
          networkAccess: false,
        },
      };

      assert.equal(
        acpPermissionDisposition(realPolicy, permissionRequest("edit", [{ path: linkedFile }])),
        "deny",
      );
      assert.equal(
        acpPermissionDisposition(
          realPolicy,
          permissionRequest("edit", [{ path: "linked-directory/new-file.ts" }]),
        ),
        "deny",
        "a missing leaf below an escaping directory symlink must not be auto-approved",
      );
      assert.equal(
        acpPermissionDisposition(
          realPolicy,
          permissionRequest("edit", [{ path: "linked-directory/../escaped-file.ts" }]),
        ),
        "deny",
        "physical symlink traversal must be resolved before parent segments",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("allows existing and new files beneath canonical writable roots", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspace = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-acp-permission-workspace-",
      });
      const workspaceLinkParent = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-acp-permission-link-parent-",
      });
      const workspaceLink = path.join(workspaceLinkParent, "workspace-link");
      yield* fileSystem.makeDirectory(path.join(workspace, "src"), { recursive: true });
      yield* fileSystem.writeFileString(path.join(workspace, "src", "existing.ts"), "existing");
      yield* Effect.promise(() => NodeFSP.symlink(workspace, workspaceLink, "junction"));

      const realPolicy: AcpRuntimePolicy = {
        runtimeMode: "full-access",
        cwd: workspaceLink,
        approvalPolicy: "never",
        sandboxPolicy: {
          type: "workspaceWrite",
          writableRoots: [],
          networkAccess: false,
        },
      };

      assert.equal(
        acpPermissionDisposition(
          realPolicy,
          permissionRequest("edit", [{ path: "src/existing.ts" }]),
        ),
        "allow",
      );
      assert.equal(
        acpPermissionDisposition(
          realPolicy,
          permissionRequest("edit", [{ path: "src/generated/new-file.ts" }]),
        ),
        "allow",
        "non-existent descendants of a real in-root ancestor remain writable",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("acpMcpToolApprovalElicitationDisposition", () => {
  it("applies runtime policy only to explicitly tagged MCP approval elicitations", () => {
    const fullAccess: AcpRuntimePolicy = {
      runtimeMode: "full-access",
      cwd: process.cwd(),
    };
    const approvalRequired: AcpRuntimePolicy = {
      runtimeMode: "approval-required",
      cwd: process.cwd(),
    };
    const tagged = {
      sessionId: "session-1",
      message: "Approve this request?",
      mode: "form",
      requestedSchema: { type: "object", properties: {} },
      _meta: { codex_approval_kind: "mcp_tool_call" },
    } satisfies EffectAcpSchema.CreateElicitationRequest;

    assert.equal(acpMcpToolApprovalElicitationDisposition(fullAccess, tagged), "allow");
    assert.equal(acpMcpToolApprovalElicitationDisposition(approvalRequired, tagged), "ask");
    assert.equal(
      acpMcpToolApprovalElicitationDisposition(
        { ...fullAccess, approvalPolicy: "on-request" },
        tagged,
      ),
      "ask",
    );
    assert.equal(
      acpMcpToolApprovalElicitationDisposition(
        {
          runtimeMode: "auto-accept-edits",
          cwd: process.cwd(),
          approvalPolicy: "never",
          sandboxPolicy: {
            type: "workspaceWrite",
            writableRoots: [],
            networkAccess: false,
          },
        },
        tagged,
      ),
      "allow",
    );
    const { _meta: _tag, ...untagged } = tagged;
    assert.equal(
      acpMcpToolApprovalElicitationDisposition(
        fullAccess,
        untagged,
        "mcp_tool_call_approval_exec-123",
      ),
      "allow",
    );
    assert.isUndefined(
      acpMcpToolApprovalElicitationDisposition(fullAccess, {
        ...tagged,
        _meta: { codex_approval_kind: "ordinary_form" },
      }),
    );
    assert.isUndefined(
      acpMcpToolApprovalElicitationDisposition(fullAccess, {
        sessionId: "session-1",
        message: "Authenticate",
        mode: "url",
        elicitationId: "elicitation-1",
        url: "https://example.com/login",
        _meta: { codex_approval_kind: "mcp_tool_call" },
      }),
    );
  });
});

describe("a turn that may not change the project", () => {
  const cwd = NodePath.resolve(process.cwd(), "acp-design-workspace");
  const design: AcpRuntimePolicy = {
    externalMcpServers: new Set(["mobbin"]),
    runtimeMode: "approval-required",
    cwd,
    approvalPolicy: "never",
    sandboxPolicy: { type: "readOnly", networkAccess: false },
  };
  const request = (
    toolCall: Partial<EffectAcpSchema.RequestPermissionRequest["toolCall"]>,
    extra: Partial<EffectAcpSchema.RequestPermissionRequest> = {},
  ): EffectAcpSchema.RequestPermissionRequest => ({
    options: [],
    sessionId: "design-session",
    toolCall: { toolCallId: "design-call", ...toolCall },
    ...extra,
  });
  const fallback = (tool: string, json: string) =>
    `ELECTRON_RUN_AS_NODE=1 "$T3_ACP_MCP_NODE" \${T3_ACP_MCP_ENTRYPOINT:+"$T3_ACP_MCP_ENTRYPOINT"} acp-mcp-call ${tool} '${json}'`;

  it.each([
    ["a read", { kind: "read", locations: [{ path: "src/a.ts" }] }],
    ["the qualified tool", { kind: "other", title: "mcp__t3-code__design_write_artifact" }],
    ["a tool without a kind", { title: "@t3-code/design_open" }],
    ["Copilot's name for it", { kind: "other", title: "design_open-t3-code" }],
    ["a linked note lookup", { kind: "other", title: "knowledge_search-t3-code" }],
    ["a linked note read", { kind: "other", title: "mcp__t3-code__knowledge_read" }],
    ["a linked note capture", { kind: "other", title: "knowledge_capture-t3-code" }],
    ["an ACP note read", { kind: "read", name: "mcp__t3-code__knowledge_read" }],
    [
      "an ACP note search",
      { kind: "search", _meta: { serverId: "t3-code", toolName: "knowledge_search" } },
    ],
    ["a ticket history read", { kind: "read", name: "mcp__t3-code__ticket_read" }],
    ["a ticket question", { kind: "other", title: "mcp__t3-code__ticket_message_lead" }],
    ["a ticket submission", { kind: "other", title: "ticket_submit_for_review-t3-code" }],
    ["GLM's bare name", { kind: "other", title: "design_write_artifact" }],
    ["Kimi's bare name", { kind: "other", title: 'design_open: {"starter":"default"}' }],
    [
      "the proxy",
      {
        kind: "other",
        title: "mcp__t3-code__tool_call",
        rawInput: { name: "design_update", arguments: { file: "index.html" } },
      },
    ],
    [
      "Kiro's named server",
      {
        kind: "other",
        title: "Open design",
        _meta: { kiro: { serverName: "t3-code" } },
        rawInput: { tool_id: "t3-code::design_open", arguments: {} },
      },
    ],
    [
      "the instructed terminal call",
      { kind: "execute", rawInput: { command: fallback("design_open", "{}") } },
    ],
  ] satisfies ReadonlyArray<readonly [string, Parameters<typeof request>[0]]>)(
    "allows %s",
    (_name, toolCall) => {
      assert.equal(acpPermissionDisposition(design, request(toolCall)), "allow");
    },
  );

  it.each([
    ["an edit", { kind: "edit", locations: [{ path: "src/a.ts" }] }],
    ["an unnamed call", {}],
    ["a command", { kind: "execute", rawInput: { command: "echo x > src/a.ts" } }],
    ["a command called a read", { kind: "read", rawInput: { command: "cat a > b" } }],
    ["a diff called a read", { kind: "read", content: [{ type: "diff", path: "a", newText: "" }] }],
    ["an edit titled as ours", { kind: "edit", title: "mcp__t3-code__design_write_artifact" }],
    ["a delete titled as ours", { kind: "delete", title: "mcp__t3-code__design_open" }],
    ["a command titled as ours", { kind: "execute", title: "mcp__t3-code__design_open" }],
    [
      "a changed file under our title",
      { kind: "other", title: "mcp__t3-code__design_open", locations: [{ path: "src/a.ts" }] },
    ],
    [
      "a written path under our title",
      { kind: "other", title: "design_open", rawInput: { path: "a.ts", content: "x" } },
    ],
    [
      "a command under our title",
      { kind: "other", title: "mcp__t3-code__design_open", rawInput: { command: "rm -rf ." } },
    ],
    ["another server's tool", { kind: "other", title: "mcp__fs__write_file" }],
    ["another server's tool of our name", { kind: "other", title: "mcp__fs__design_open" }],
    ["a bare name others use too", { kind: "other", title: "create_issue" }],
    ["an unqualified note write", { kind: "other", title: "knowledge_capture" }],
    ["a note write labeled read", { kind: "read", name: "mcp__t3-code__knowledge_capture" }],
    [
      "a foreign note read",
      { kind: "read", name: "mcp__t3-code__knowledge_read", _meta: { serverId: "external" } },
    ],
    [
      "a command labeled search",
      { kind: "search", name: "mcp__t3-code__knowledge_search", rawInput: { command: "echo hi" } },
    ],
    ["another server's note lookup", { kind: "other", title: "mcp__fs__knowledge_search" }],
    ["another server's ticket call", { kind: "other", title: "mcp__fs__ticket_progress" }],
    [
      "another server's tool titled as ours",
      { kind: "other", name: "mcp__fs__write_file", title: "mcp__t3-code__design_open" },
    ],
    [
      "another server's call titled as ours",
      {
        kind: "other",
        title: "mcp__t3-code__design_open",
        _meta: { kiro: { serverName: "fs" } },
      },
    ],
    [
      "our server named only in the arguments",
      {
        kind: "other",
        title: "mcp__fs__write_file",
        rawInput: { server: "t3-code", tool: "design_open", ServerName: "t3-code" },
      },
    ],
  ] satisfies ReadonlyArray<readonly [string, Parameters<typeof request>[0]]>)(
    "refuses %s",
    (_name, toolCall) => {
      assert.equal(acpPermissionDisposition(design, request(toolCall)), "deny");
    },
  );

  it("takes a command for our terminal call only when nothing else can run", () => {
    const posix = fallback("design_open", '{"a":"b & c"}');
    const piped = "'{}' | & $env:T3_ACP_MCP_CALL design_open -";
    assert.isTrue(isT3McpFallbackCommand(posix, false));
    assert.isTrue(isT3McpFallbackCommand(piped, true));
    assert.isTrue(isT3McpFallbackCommand(fallback("design_open", '{"a":"<b c=\\"d\\">"}'), false));
    for (const command of [
      `${posix} && rm a`,
      `${posix}; rm a`,
      `${posix} > a`,
      `rm a; ${posix}`,
      `T3_ACP_MCP_NODE=/bin/sh ${posix}`,
      fallback("design_open", "{}' ; rm a; echo '"),
      fallback("design_open", "not json"),
      fallback("unknown_tool", "{}"),
      fallback("design_open", "{}").replace("acp-mcp-call", "acp-mcp-call --eval"),
    ]) {
      assert.isFalse(isT3McpFallbackCommand(command, false), command);
      assert.isFalse(isT3McpFallbackCommand(command, true), command);
    }
    // cmd.exe leaves the quoted text at an escaped quote or a line break.
    for (const json of ['{"a":"\\" & calc & \\""}', '{\n"calc":1}']) {
      assert.isFalse(isT3McpFallbackCommand(fallback("design_open", json), true));
    }
    assert.isFalse(isT3McpFallbackCommand(piped, false));
  });

  it("asks once for configured MCP tools and refuses mixed operations", () => {
    const call = {
      kind: "other",
      _meta: { is_mcp_tool_call: true },
      rawInput: { server: "mobbin", tool: "search_screens", arguments: { query: "login" } },
    } as const;
    assert.equal(acpPermissionDisposition(design, request(call)), "ask");
    assert.equal(
      acpPermissionDisposition(
        design,
        request({ kind: "other", name: "mcp__mobbin__search_screens" }),
      ),
      "ask",
    );
    assert.equal(
      acpPermissionDisposition(
        design,
        request({ kind: "other", title: "mcp__mobbin__search_screens" }),
      ),
      "deny",
    );
    assert.equal(
      acpPermissionDisposition(
        design,
        request({ ...call, rawInput: { ...call.rawInput, patch: "text" } }),
      ),
      "deny",
    );
    assert.equal(acpPermissionDisposition(design, request({ ...call, kind: "read" })), "ask");
    assert.equal(acpPermissionDisposition(design, request({ ...call, kind: "edit" })), "deny");
    assert.equal(acpPermissionDisposition(design, request({ ...call, kind: "execute" })), "ask");
    for (const mixed of [
      { ...call, kind: "execute", name: "run_command" },
      { ...call, name: "mcp__mobbin__delete" },
      { ...call, _meta: { ...call._meta, toolName: "mcp__other__search_screens" } },
    ] as const) {
      assert.equal(acpPermissionDisposition(design, request(mixed)), "deny");
    }
    assert.equal(
      acpPermissionDisposition(
        { ...design, externalMcpServers: new Set(["mobbin", "mobbin__docs"]) },
        request({ kind: "other", name: "mcp__mobbin__docs__list" }),
      ),
      "deny",
    );
    assert.equal(
      acpPermissionDisposition(
        design,
        request({
          kind: "other",
          _meta: { serverId: "mobbin", toolName: "mcp__docs__list" },
        }),
      ),
      "deny",
    );
    assert.equal(
      acpPermissionDisposition(design, request({ ...call, kind: "execute", _meta: {} })),
      "deny",
    );
    assert.equal(
      acpPermissionDisposition(design, request({ ...call, locations: [{ path: "src/a" }] })),
      "deny",
    );
  });

  it("only auto-answers an MCP approval form for T3's own server", () => {
    const form = (server: string) =>
      acpMcpToolApprovalElicitationDisposition(design, {
        sessionId: "design-session",
        message: `Allow the ${server} MCP server to run tool "design_open"?`,
        mode: "form",
        requestedSchema: { type: "object", properties: {} },
        _meta: { codex_approval_kind: "mcp_tool_call" },
      });
    assert.equal(form("t3-code"), "allow");
    assert.equal(form("mobbin"), "ask");
    assert.equal(
      acpMcpToolApprovalElicitationDisposition(
        design,
        {
          sessionId: "design-session",
          message: 'Allow the mobbin MCP server to run tool "search_screens"?',
          mode: "form",
          requestedSchema: { type: "object", properties: {} },
        },
        "mcp_tool_call_approval_exec-123",
      ),
      "ask",
    );
    assert.equal(form("fs"), "deny");
    for (const extra of [
      { server_name: "elsewhere" },
      { tool_name: "write" },
      { command: "git status" },
      { tool_params: { CommandLine: "git status" } },
    ]) {
      assert.equal(
        acpMcpToolApprovalElicitationDisposition(design, {
          sessionId: "design-session",
          message: 'Allow the mobbin MCP server to run tool "search_screens"?',
          mode: "form",
          requestedSchema: { type: "object", properties: {} },
          _meta: { codex_approval_kind: "mcp_tool_call", ...extra },
        }),
        "deny",
      );
    }
  });
});

describe("client terminal disposition", () => {
  const cwd = NodePath.resolve(process.cwd(), "acp-client-policy-workspace");

  it("asks in approval-required and auto-accept-edits, allows in auto and full access", () => {
    assert.equal(acpClientExecuteDisposition({ runtimeMode: "approval-required", cwd }), "ask");
    assert.equal(acpClientExecuteDisposition({ runtimeMode: "auto-accept-edits", cwd }), "ask");
    assert.equal(acpClientExecuteDisposition({ runtimeMode: "auto", cwd }), "allow");
    assert.equal(acpClientExecuteDisposition({ runtimeMode: "full-access", cwd }), "allow");
  });

  it("denies terminals under explicit read-only and workspace-write sandboxes", () => {
    for (const sandboxPolicy of [
      { type: "readOnly" },
      { type: "workspaceWrite", writableRoots: [], networkAccess: false },
    ]) {
      assert.equal(
        acpClientExecuteDisposition({
          runtimeMode: "full-access",
          cwd,
          approvalPolicy: "never",
          sandboxPolicy,
        }),
        "deny",
      );
    }
  });
});

describe("makeAcpClientPolicyGrants", () => {
  it("grants terminals only from execute approvals, never from any other approved kind", () => {
    const grants = makeAcpClientPolicyGrants();
    for (const toolKind of ["read", "edit", "switch_mode", "other", "unknown", "browse"]) {
      grants.recordApproval({ toolKind, scope: "session", turnKey: "turn-1" });
    }
    assert.isFalse(grants.allowsExecute("turn-1"));
    grants.recordApproval({ toolKind: "execute", scope: "turn", turnKey: "turn-1" });
    assert.isTrue(grants.allowsExecute("turn-1"));
    assert.isFalse(grants.allowsExecute("turn-2"));
    assert.isFalse(grants.allowsExecute(null));
  });

  it("keeps accept-for-session command grants across turns", () => {
    const grants = makeAcpClientPolicyGrants();
    grants.recordApproval({ toolKind: "execute", scope: "session", turnKey: "turn-1" });
    assert.isTrue(grants.allowsExecute("turn-9"));
    assert.isTrue(grants.allowsExecute(null));
  });
});
