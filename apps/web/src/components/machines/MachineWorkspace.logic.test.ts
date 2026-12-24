import { describe, expect, it } from "vite-plus/test";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts";
import {
  activeAgentStatus,
  extractPathFromUrl,
  extractPortFromUrl,
  filterFileEntries,
  latestChangedFile,
  machineArtTone,
  normalizeWorkspaceFilePath,
  resolveSafeExternalUrl,
  safePreviewDisplayHost,
  splitDisplayPath,
} from "./MachineWorkspace.logic";

function turnItem(
  item: Record<string, unknown>,
  sourceItemId = "item-1",
): OrchestrationV2ProjectedTurnItem {
  return {
    sourceThreadId: "thread-1",
    sourceItemId,
    item,
  } as unknown as OrchestrationV2ProjectedTurnItem;
}

describe("MachineWorkspace.logic", () => {
  it("picks art tone from connection state and target type", () => {
    expect(
      machineArtTone({
        connected: false,
        environment: { entry: { target: { _tag: "SshConnectionTarget" } } },
      } as never),
    ).toBe("offline");
    expect(
      machineArtTone({
        connected: true,
        environment: { entry: { target: { _tag: "SshConnectionTarget" } } },
      } as never),
    ).toBe("ssh");
    expect(
      machineArtTone({
        connected: true,
        environment: { entry: { target: { _tag: "RelayConnectionTarget" } } },
      } as never),
    ).toBe("active");
  });

  it("blocks loopback external links for remote machines", () => {
    expect(
      resolveSafeExternalUrl({
        resolvedUrl: "http://localhost:5173/booking",
        isLocalMachine: false,
      }),
    ).toBeNull();
    expect(
      resolveSafeExternalUrl({
        resolvedUrl: "http://127.0.0.1:3000/",
        isLocalMachine: false,
      }),
    ).toBeNull();
    expect(
      resolveSafeExternalUrl({
        resolvedUrl: "http://100.64.0.10:5173/booking",
        isLocalMachine: false,
      }),
    ).toBe("http://100.64.0.10:5173/booking");
    expect(
      resolveSafeExternalUrl({
        resolvedUrl: "http://localhost:5173/booking",
        isLocalMachine: true,
      }),
    ).toBe("http://localhost:5173/booking");
    expect(
      resolveSafeExternalUrl({
        resolvedUrl: "javascript:alert(1)",
        isLocalMachine: true,
      }),
    ).toBeNull();
  });

  it("normalizes safe workspace paths and rejects traversal or outside roots", () => {
    expect(normalizeWorkspaceFilePath("/repo/src/Card.tsx", "/repo")).toBe("src/Card.tsx");
    expect(normalizeWorkspaceFilePath("./src\\booking\\Card.tsx", "/repo")).toBe(
      "src/booking/Card.tsx",
    );
    expect(normalizeWorkspaceFilePath("../secret.txt", "/repo")).toBeNull();
    expect(normalizeWorkspaceFilePath("/other/file.ts", "/repo")).toBeNull();
    expect(normalizeWorkspaceFilePath("C:/other/file.ts", "/repo")).toBeNull();
  });

  it("selects latest executed file_change and enriches counts from working tree", () => {
    const items = [
      turnItem(
        {
          type: "file_change",
          fileName: "/repo/src/booking/FerryCard.tsx",
        },
        "item-1",
      ),
      turnItem(
        {
          type: "file_change",
          fileName: "src/ignored.tsx",
          toolNonExecutionKind: "skipped",
        },
        "item-2",
      ),
    ];
    expect(
      latestChangedFile({
        turnItems: items,
        workingTreeFiles: [{ path: "src/booking/FerryCard.tsx", insertions: 18, deletions: 4 }],
        workspaceRoot: "/repo",
      }),
    ).toEqual({
      path: "src/booking/FerryCard.tsx",
      additions: 18,
      deletions: 4,
    });

    expect(
      latestChangedFile({
        turnItems: [],
        workingTreeFiles: [{ path: "src/data/ferries.ts", insertions: 6, deletions: 1 }],
        workspaceRoot: "/repo",
      }),
    ).toEqual({
      path: "src/data/ferries.ts",
      additions: 6,
      deletions: 1,
    });
  });

  it("extracts port, path, display host, and agent state", () => {
    expect(extractPortFromUrl("http://localhost:5173/booking?tab=1")).toBe(5173);
    expect(extractPortFromUrl("https://preview.example")).toBe(443);
    expect(extractPortFromUrl("not a url")).toBeNull();
    expect(extractPathFromUrl("http://localhost:5173/booking?tab=1")).toBe("/booking?tab=1");
    expect(safePreviewDisplayHost("http://127.0.0.1:5173", "HomeStudio")).toBe("HomeStudio");
    expect(safePreviewDisplayHost("https://staging.example", "HomeStudio")).toBe("staging.example");
    expect(splitDisplayPath("src/booking/FerryCard.tsx")).toEqual({
      dir: "src/booking/",
      name: "FerryCard.tsx",
    });

    expect(
      activeAgentStatus({
        connected: false,
        hasPendingApprovals: true,
        hasPendingUserInput: true,
        runtimeStatus: "running",
      }),
    ).toBe("offline");
    expect(
      activeAgentStatus({
        connected: true,
        hasPendingApprovals: true,
        hasPendingUserInput: false,
        runtimeStatus: "running",
      }),
    ).toBe("approval");
    expect(
      activeAgentStatus({
        connected: true,
        hasPendingApprovals: false,
        hasPendingUserInput: true,
        runtimeStatus: "waiting",
      }),
    ).toBe("input");
    expect(
      activeAgentStatus({
        connected: true,
        hasPendingApprovals: false,
        hasPendingUserInput: false,
        runtimeStatus: "preparing",
      }),
    ).toBe("running");
    expect(
      activeAgentStatus({
        connected: true,
        hasPendingApprovals: false,
        hasPendingUserInput: false,
        runtimeStatus: "idle",
      }),
    ).toBe("idle");
  });

  it("filters file entries case-insensitively", () => {
    const entries = [
      { path: "src/App.tsx", kind: "file" as const },
      { path: "src/booking/FerryCard.tsx", kind: "file" as const },
      { path: "README.md", kind: "file" as const },
    ];
    expect(filterFileEntries(entries, "FERRY")).toEqual([
      { path: "src/booking/FerryCard.tsx", kind: "file" },
    ]);
    expect(filterFileEntries(entries, "  ")).toHaveLength(3);
  });
});
