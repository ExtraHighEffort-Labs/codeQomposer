import { describe, expect, it } from "vite-plus/test";

import { featureName, groupName, featureGroups } from "./changesNavigator.logic";

describe("Changes navigator grouping", () => {
  it("groups related files across source roots and presentation layers", () => {
    expect(featureName("apps/web/src/features/project-archive/hooks/useFilter.ts")).toBe(
      "Project archive",
    );
    expect(featureName("src/components/projectArchive/List.tsx")).toBe("Project archive");
    expect(featureName("src/hooks/useQuickSwitcher.ts")).toBe("Quick switcher");
    expect(featureName("src/components/QuickSwitcher.tsx")).toBe("Quick switcher");
    expect(featureName("packages/agent-runtime/src/URLParser/index.ts")).toBe("URL parser");
    expect(featureName("README.md")).toBe("");
  });

  it("pairs an unambiguous hook and component across layers without joining unrelated modules", () => {
    const paths = [
      "src/components/QuickSwitcher.tsx",
      "src/components/ResultRow.tsx",
      "src/hooks/useSwitcher.ts",
      "src/search/index.ts",
      "src/features/calendar/ResultRow.tsx",
    ];
    const features = featureGroups(paths);
    expect(paths.map((path) => features.get(path))).toEqual([
      "Quick switcher",
      "Quick switcher",
      "Quick switcher",
      "Search",
      "Calendar",
    ]);
    const unrelated = featureGroups([
      "src/components/QuickSwitcher.tsx",
      "src/components/ColorSwitcher.tsx",
      "src/hooks/useSwitcher.ts",
    ]);
    expect(unrelated.get("src/hooks/useSwitcher.ts")).toBe("Switcher");
  });
  it("keeps real folder paths distinct and handles absolute provider paths", () => {
    const file = "C:\\projects\\app\\src\\components\\projectArchive\\List.tsx";
    expect(featureName(file)).toBe("Project archive");
    expect(featureName("C:\\projects\\app\\billing\\List.tsx")).toBe("Billing");
    expect(featureName("/home/person/project/billing/components/Invoice.tsx")).toBe("Billing");
    expect(featureName("./README.md")).toBe("");
    expect(groupName(file, "Project archive", "folder")).toBe(
      "C:/projects/app/src/components/projectArchive",
    );
    expect(groupName(file, "Project archive", "feature")).toBe("Project archive");
    expect(groupName(file, "Project archive", "flat")).toBe("");
    expect(groupName("README.md", "", "folder")).toBe(".");
    expect(groupName("/config", "", "folder")).toBe("/");
  });
});
