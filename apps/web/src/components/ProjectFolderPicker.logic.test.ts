import type { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  type AddProjectPlace,
  browseCrumbs,
  defaultLocationPreview,
  defaultLocationProblem,
  defaultPlace,
  folderListingPath,
  folderProblem,
  groupAddProjectPlaces,
  machineOfPlace,
  projectsAtPath,
  toBrowsePath,
  wslDistributionOf,
} from "./ProjectFolderPicker.logic";

const id = (value: string) => value as EnvironmentId;

function place(overrides: Partial<AddProjectPlace> & { environmentId: EnvironmentId }) {
  return {
    label: overrides.environmentId,
    machine: "desktop",
    platform: "Win32",
    isPrimary: false,
    desktopInstanceId: null,
    connected: true,
    statusText: null,
    canAdd: true,
    canClone: true,
    canBrowse: true,
    canSaveSettings: true,
    wslDistribution: null,
    baseDirectory: "",
    ghqCloneLayout: false,
    newProjectsRoot: null,
    canChooseNewProjectFolder: false,
    ...overrides,
  } satisfies AddProjectPlace;
}

const desktop = place({ environmentId: id("desktop"), label: "Desktop", isPrimary: true });
const ubuntu = place({
  environmentId: id("ubuntu"),
  label: "Ubuntu",
  platform: "Linux",
  wslDistribution: "Ubuntu",
});
const debian = place({
  environmentId: id("debian"),
  label: "Debian",
  platform: "Linux",
  wslDistribution: "Debian",
  connected: false,
});
const laptop = place({ environmentId: id("laptop"), label: "Laptop", platform: "MacIntel" });

describe("groupAddProjectPlaces", () => {
  it("puts WSL distributions under the desktop host and keeps other machines apart", () => {
    const machines = groupAddProjectPlaces([laptop, ubuntu, debian, desktop], id("desktop"));
    expect(machines.map((m) => m.host.environmentId)).toEqual(["desktop", "laptop"]);
    expect(machines[0]!.distributions.map((d) => d.environmentId)).toEqual(["debian", "ubuntu"]);
    expect(machineOfPlace(machines, id("ubuntu"))?.machine.host.environmentId).toBe("desktop");
  });

  it("shows each distribution as its own machine when there is no Windows host", () => {
    const machines = groupAddProjectPlaces([ubuntu, debian], null);
    expect(machines.map((m) => m.host.environmentId)).toEqual(["debian", "ubuntu"]);
    expect(machines.every((m) => m.distributions.length === 0)).toBe(true);
  });

  it("starts on a connected place, never an offline preference", () => {
    const machines = groupAddProjectPlaces([desktop, ubuntu, debian], id("desktop"));
    expect(defaultPlace(machines, id("debian"))?.environmentId).toBe("desktop");
    expect(defaultPlace(machines, id("ubuntu"))?.environmentId).toBe("ubuntu");
  });
});

describe("wslDistributionOf", () => {
  it("reads the running distribution, then the backend id", () => {
    expect(wslDistributionOf("wsl:default", "Ubuntu-24.04")).toBe("Ubuntu-24.04");
    expect(wslDistributionOf("wsl:Debian", null)).toBe("Debian");
    expect(wslDistributionOf("wsl:default", null)).toBe("");
    expect(wslDistributionOf("local", null)).toBeNull();
    expect(wslDistributionOf(null, null)).toBeNull();
  });
});

describe("folderProblem", () => {
  const [host] = groupAddProjectPlaces([desktop, ubuntu, debian], id("desktop"));

  it("sends a WSL share path to its own distribution instead of opening it from Windows", () => {
    expect(folderProblem("\\\\wsl.localhost\\Ubuntu\\home\\sam\\app", desktop, host!)).toEqual({
      kind: "wsl-redirect",
      linuxPath: "/home/sam/app",
      redirects: [ubuntu],
    });
    expect(folderProblem("\\\\wsl$\\Arch\\srv", desktop, host!)).toEqual({
      kind: "wsl-missing",
      distro: "Arch",
    });
  });

  it("offers running distributions for a Linux path typed on Windows", () => {
    expect(folderProblem("/home/sam/app", desktop, host!)).toEqual({
      kind: "linux-path",
      linuxPath: "/home/sam/app",
      redirects: [ubuntu],
    });
  });

  it("keeps a Windows-only path unavailable on Linux, macOS and inside WSL", () => {
    expect(folderProblem("C:\\code\\app", ubuntu, host!)).toEqual({ kind: "windows-path" });
    expect(folderProblem("C:\\code\\app", laptop, { host: laptop, distributions: [] })).toEqual({
      kind: "windows-path",
    });
    expect(folderProblem("\\\\wsl.localhost\\Ubuntu\\srv", ubuntu, host!)).toEqual({
      kind: "wsl-path",
      linuxPath: "/srv",
    });
  });

  it("accepts home and absolute paths and refuses relative ones", () => {
    expect(folderProblem("~/code", ubuntu, host!)).toBeNull();
    expect(folderProblem("C:\\code", desktop, host!)).toBeNull();
    expect(folderProblem("code", desktop, host!)).toEqual({ kind: "relative" });
    expect(folderProblem("./code", ubuntu, host!)).toEqual({ kind: "relative" });
    expect(folderProblem("  ", ubuntu, host!)).toEqual({ kind: "empty" });
  });
});

describe("projectsAtPath", () => {
  const projects = [
    { id: "w", environmentId: id("desktop"), workspaceRoot: "C:\\code\\app" },
    { id: "u", environmentId: id("ubuntu"), workspaceRoot: "/home/sam/app" },
    { id: "d", environmentId: id("debian"), workspaceRoot: "/home/sam/app" },
  ];

  it("selects only the project at the same place, with the other places noted", () => {
    const atUbuntu = projectsAtPath(projects, id("ubuntu"), ["/home/sam/app/"]);
    expect(atUbuntu.here?.id).toBe("u");
    expect(atUbuntu.elsewhere).toEqual(["debian"]);
    expect(projectsAtPath(projects, id("desktop"), ["c:/code/APP/"]).here?.id).toBe("w");
    expect(projectsAtPath(projects, id("desktop"), ["/home/sam/app"])).toEqual({
      here: null,
      elsewhere: ["ubuntu", "debian"],
    });
  });

  it("never matches an unexpanded home path", () => {
    expect(projectsAtPath(projects, id("ubuntu"), ["~/app"]).here).toBeNull();
    expect(projectsAtPath(projects, id("ubuntu"), ["~/app", "/home/sam/app"]).here?.id).toBe("u");
  });
});

describe("default location", () => {
  it("previews the blank home fallback and the ghq layout independently", () => {
    expect(defaultLocationPreview("", false)).toEqual({
      start: "~/",
      home: true,
      clone: "~/repo",
    });
    expect(defaultLocationPreview("", true).clone).toBe("~/github.com/owner/repo");
    expect(defaultLocationPreview("code", false)).toEqual({
      start: "~/code/",
      home: false,
      clone: "~/code/repo",
    });
    expect(defaultLocationPreview("D:\\src", true).clone).toBe("D:\\src\\github.com\\owner\\repo");
  });

  it("flags Windows defaults on other platforms and relative ones everywhere", () => {
    expect(defaultLocationProblem("D:\\src", "Linux")).toBe("windows-path");
    expect(defaultLocationProblem("D:\\src", "Win32")).toBeNull();
    expect(defaultLocationProblem("./src", "Win32")).toBe("relative");
    expect(defaultLocationProblem("", "Linux")).toBeNull();
  });
});

describe("browse paths", () => {
  it("follows typed folders on the selected machine and waits for a click before reading a network share", () => {
    const [host] = groupAddProjectPlaces([desktop, ubuntu], id("desktop"));
    const target = { machine: host!, place: desktop };
    const typed = { environmentId: desktop.environmentId, text: "C:/Dev/", typed: true };
    expect(folderListingPath(target, typed)).toBe("C:/Dev/");
    expect(folderListingPath(target, { ...typed, text: "C:\\Dev" })).toBe("C:\\Dev\\");
    expect(folderListingPath(target, { ...typed, text: "" })).toBe("~/");
    expect(folderListingPath(target, { ...typed, text: "relative" })).toBeNull();
    expect(folderListingPath({ machine: host!, place: ubuntu }, typed)).toBe("~/");
    const share = { ...typed, text: "\\\\host\\share\\" };
    expect(folderListingPath(target, share)).toBeNull();
    expect(folderListingPath(target, { ...share, typed: false })).toBe(share.text);
  });

  it("navigates ~\\ as home and breaks paths into crumbs", () => {
    expect(toBrowsePath("~\\code")).toBe("~/code/");
    expect(browseCrumbs("C:\\Users\\sam").map((c) => c.path)).toEqual([
      "C:\\",
      "C:\\Users",
      "C:\\Users\\sam",
    ]);
    expect(browseCrumbs("/home/sam").map((c) => c.label)).toEqual(["/", "home", "sam"]);
  });
});
