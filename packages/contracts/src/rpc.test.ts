import { describe, expect, it } from "vite-plus/test";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { AssetCreateUrlResult, AttachmentCreateUploadUrlResult } from "./assets.ts";
import { ORCHESTRATION_V2_WS_METHODS } from "./orchestrationV2.ts";
import { WS_METHODS, WsRpcGroup } from "./rpc.ts";
import {
  MACHINE_HANDOFF_DRAFT_MAX_LENGTH,
  MachineHandoff,
  MachineHandoffDismissInput,
  MachineHandoffError,
  MachineHandoffInput,
} from "./machineHandoff.ts";
import { ToolGuideApplyInput, ToolGuideError, ToolGuideTestResult } from "./toolGuide.ts";

describe("WebSocket RPC contracts", () => {
  it("only accepts asset and upload URLs on their own server routes", () => {
    const decodeAsset = Schema.decodeUnknownExit(AssetCreateUrlResult);
    const decodeUpload = Schema.decodeUnknownExit(AttachmentCreateUploadUrlResult);
    const expiresAt = 10_000;

    expect(
      Exit.isSuccess(
        decodeAsset({ relativeUrl: "/api/assets/token.sig/my%20file.png", expiresAt }),
      ),
    ).toBe(true);
    expect(
      Exit.isSuccess(
        decodeUpload({
          relativeUrl: "/api/attachments/upload/token.sig",
          expiresAt,
          attachmentId: "attachment",
        }),
      ),
    ).toBe(true);

    for (const relativeUrl of [
      "data:text/plain,hello",
      "file:///tmp/document",
      "https://other.example/document",
      "//other.example/document",
      "/api/assets/token/../../../other",
    ]) {
      expect(Exit.isFailure(decodeAsset({ relativeUrl, expiresAt }))).toBe(true);
      expect(
        Exit.isFailure(decodeUpload({ relativeUrl, expiresAt, attachmentId: "attachment" })),
      ).toBe(true);
    }
  });

  it("rejects server-internal commands sent to dispatchCommand", () => {
    const dispatchCommand = WsRpcGroup.requests.get(ORCHESTRATION_V2_WS_METHODS.dispatchCommand);
    if (dispatchCommand === undefined) throw new Error("dispatchCommand is not registered");
    const decode = Schema.decodeUnknownExit(dispatchCommand.payloadSchema);

    expect(
      Exit.isFailure(
        decode({
          type: "checkpoint.rollback.fail",
          commandId: "forged-rollback-failure",
          threadId: "thread-1",
          requestId: "rollback-1",
          message: "Forged failure.",
        }),
      ),
    ).toBe(true);
    expect(
      Exit.isSuccess(
        decode({
          type: "checkpoint.rollback",
          commandId: "rollback-1",
          threadId: "thread-1",
          scopeId: "scope-1",
          checkpointId: "checkpoint-1",
        }),
      ),
    ).toBe(true);
  });

  it("lets the server pick a new worktree's folder", () => {
    const createWorktree = WsRpcGroup.requests.get(WS_METHODS.vcsCreateWorktree);
    if (createWorktree === undefined) throw new Error("vcs.createWorktree is not registered");
    const decode = Schema.decodeUnknownExit(createWorktree.payloadSchema);
    const request = { cwd: "/repo", refName: "main", newRefName: "feature/x" };

    expect(Exit.isSuccess(decode({ ...request, path: null }))).toBe(true);
    expect(Exit.isFailure(decode({ ...request, path: "/repo/.git/hooks" }))).toBe(true);
  });

  it("validates tool guide RPC inputs, test results, and errors", () => {
    const decodeApply = Schema.decodeUnknownExit(ToolGuideApplyInput);
    const decodeTestResult = Schema.decodeUnknownExit(ToolGuideTestResult);
    const baseTarget = { projectId: "project-1", threadId: "thread-1" };

    expect(
      Exit.isSuccess(
        decodeApply({
          ...baseTarget,
          serverId: "codeqomposer",
          revision: "",
          changes: [{ tool: "tool_a", rule: "ask" }],
        }),
      ),
    ).toBe(true);
    expect(
      Exit.isFailure(
        decodeApply({
          ...baseTarget,
          serverId: "   ",
          revision: "1",
          changes: [{ tool: "tool_a", rule: "ask" }],
        }),
      ),
    ).toBe(true);
    expect(
      Exit.isFailure(
        decodeApply({
          ...baseTarget,
          serverId: "codeqomposer",
          revision: "1",
          changes: [{ tool: " ", rule: "off" }],
        }),
      ),
    ).toBe(true);

    expect(
      Exit.isSuccess(
        decodeTestResult({
          ok: true,
          at: "2026-01-01T00:00:00.000Z",
          durationMs: 12.5,
          count: 3,
          detail: "ok",
        }),
      ),
    ).toBe(true);
    expect(
      Exit.isFailure(
        decodeTestResult({
          ok: true,
          at: "2026-01-01T00:00:00.000Z",
          durationMs: -1,
          count: 0,
          detail: "bad duration",
        }),
      ),
    ).toBe(true);
    expect(
      Exit.isFailure(
        decodeTestResult({
          ok: true,
          at: "2026-01-01T00:00:00.000Z",
          durationMs: 0,
          count: 1.5,
          detail: "bad count",
        }),
      ),
    ).toBe(true);

    const error = new ToolGuideError({ detail: "Rule revision is stale." });
    expect(error.message).toBe("Rule revision is stale.");
    expect("cause" in error).toBe(false);
  });

  it("validates machine handoff inputs, outputs, and errors", () => {
    const decodeInput = Schema.decodeUnknownExit(MachineHandoffInput);
    const decodeHandoff = Schema.decodeUnknownExit(MachineHandoff);
    const decodeDismiss = Schema.decodeUnknownExit(MachineHandoffDismissInput);
    const validId = "11111111-2222-4333-8444-555555555555";
    const base = {
      id: validId,
      targetSessionId: "session-b",
      projectId: "project-1",
      threadId: "thread-1",
      tool: "files",
      file: { path: "src/app/page.tsx", line: 12 },
      previewTabId: null,
      draft: "Check this draft with http://localhost:3000",
      sinceMs: 1_700_000_000_000,
    };

    const decoded = decodeInput({ ...base, credentials: "secret", attachments: ["a.png"] });
    expect(Exit.isSuccess(decoded)).toBe(true);
    if (Exit.isSuccess(decoded)) {
      expect("credentials" in decoded.value).toBe(false);
      expect("attachments" in decoded.value).toBe(false);
      expect(decoded.value.draft).toBe(base.draft);
    }

    expect(Exit.isSuccess(decodeInput({ ...base, draft: "  keep raw\n" }))).toBe(true);
    expect(
      Exit.isSuccess(decodeInput({ ...base, tool: "preview", file: null, previewTabId: "tab_1" })),
    ).toBe(true);
    expect(
      Exit.isSuccess(decodeInput({ ...base, draft: "x".repeat(MACHINE_HANDOFF_DRAFT_MAX_LENGTH) })),
    ).toBe(true);

    for (const invalid of [
      { ...base, id: "not-a-uuid" },
      { ...base, tool: "browser" },
      { ...base, file: { path: "/abs/path.ts", line: null } },
      { ...base, file: { path: "../escape.ts", line: null } },
      { ...base, file: { path: "src/../escape.ts", line: null } },
      { ...base, file: { path: "C:/repo/file.ts", line: null } },
      { ...base, file: { path: "https://example.com/file.ts", line: null } },
      { ...base, file: { path: "src\\win.ts", line: null } },
      { ...base, file: { path: "src/a\0b.ts", line: null } },
      { ...base, file: { path: " ", line: null } },
      { ...base, file: { path: "src/a.ts", line: 0 } },
      { ...base, file: { path: "src/a.ts", line: 1.5 } },
      { ...base, previewTabId: "https://example.com" },
      { ...base, previewTabId: "tab with space" },
      { ...base, draft: "x".repeat(MACHINE_HANDOFF_DRAFT_MAX_LENGTH + 1) },
      { ...base, sinceMs: -1 },
      { ...base, sinceMs: 1.5 },
    ]) {
      expect(Exit.isFailure(decodeInput(invalid))).toBe(true);
    }

    expect(
      Exit.isSuccess(
        decodeHandoff({
          ...base,
          sentAtMs: 1_700_000_000_010,
          sourceLabel: "Laptop",
        }),
      ),
    ).toBe(true);
    expect(Exit.isFailure(decodeDismiss({ id: "bad-id" }))).toBe(true);
    expect(Exit.isSuccess(decodeDismiss({ id: validId }))).toBe(true);

    const error = new MachineHandoffError({
      reason: "target-unavailable",
      detail: "The selected session is no longer available to receive handoffs.",
    });
    expect(error.message).toBe("The selected session is no longer available to receive handoffs.");
    expect("cause" in error).toBe(false);
  });
});
