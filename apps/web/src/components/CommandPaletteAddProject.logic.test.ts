import type { EnvironmentId, ProjectCloneSnapshot } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  cloneDestination,
  cloneFolderProblem,
  cloneProgressState,
  cloneRemoteUrl,
  defaultCloneFolder,
  sameCloneTarget,
} from "./CommandPaletteAddProject.logic";

describe("cloneRemoteUrl", () => {
  it("accepts URLs, ssh addresses and owner/name", () => {
    expect(cloneRemoteUrl("https://example.com/acme/app.git")).toBe(
      "https://example.com/acme/app.git",
    );
    expect(cloneRemoteUrl("git@example.com:acme/app.git")).toBe("git@example.com:acme/app.git");
    expect(cloneRemoteUrl("acme/app")).toMatch(/acme\/app\.git$/);
  });

  it("refuses text that cannot name a repository", () => {
    expect(cloneRemoteUrl("")).toBeNull();
    expect(cloneRemoteUrl("app")).toBeNull();
    expect(cloneRemoteUrl("acme app")).toBeNull();
    expect(cloneRemoteUrl("https://example.com")).toBeNull();
  });
});

describe("clone folder", () => {
  it("follows the ghq layout setting", () => {
    expect(defaultCloneFolder("https://example.com/acme/app.git", false)).toBe("app");
    expect(defaultCloneFolder("https://example.com/acme/app.git", true)).toBe(
      "example.com/acme/app",
    );
    expect(defaultCloneFolder(null, true)).toBe("");
  });

  it("keeps the clone inside the chosen folder", () => {
    expect(cloneFolderProblem("app")).toBeNull();
    expect(cloneFolderProblem("example.com/acme/app")).toBeNull();
    expect(cloneFolderProblem("")).toBe("empty");
    expect(cloneFolderProblem("../app")).toBe("path");
    expect(cloneFolderProblem("/tmp/app")).toBe("path");
    expect(cloneFolderProblem("~/app")).toBe("path");
    expect(cloneFolderProblem("a:b")).toBe("characters");
    expect(cloneFolderProblem("nul")).toBe("reserved");
  });

  it("joins the destination with the chosen folder's separator", () => {
    expect(cloneDestination("~/code/", "app")).toBe("~/code/app");
    expect(cloneDestination("D:\\src", "example.com/acme/app")).toBe(
      "D:\\src\\example.com\\acme\\app",
    );
  });
});

describe("clone progress", () => {
  const snapshot = (phase: ProjectCloneSnapshot["phase"]) =>
    ({ phase }) as unknown as ProjectCloneSnapshot;

  it("counts a clone as added only once it is done", () => {
    expect(cloneProgressState(null).kind).toBe("starting");
    expect(cloneProgressState(snapshot("running")).kind).toBe("running");
    expect(cloneProgressState(snapshot("failed")).kind).toBe("failed");
    expect(cloneProgressState(snapshot("cancelled")).kind).toBe("cancelled");
    expect(cloneProgressState(snapshot("done")).kind).toBe("done");
  });

  it("retries in place only for the same machine, address and folder", () => {
    const target = {
      environmentId: "e" as EnvironmentId,
      remoteUrl: "u",
      destinationPath: "/p",
    };
    expect(sameCloneTarget(target, { ...target })).toBe(true);
    expect(sameCloneTarget(target, { ...target, destinationPath: "/q" })).toBe(false);
    expect(sameCloneTarget(target, { ...target, environmentId: "f" as EnvironmentId })).toBe(false);
    expect(sameCloneTarget(null, target)).toBe(false);
  });
});
