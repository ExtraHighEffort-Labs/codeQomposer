import { expect, it } from "vite-plus/test";
import { sidebarAllowance } from "./SidebarAccountUsage.logic";

it("withholds cached balances after revocation, while permission is pending or once stale", () => {
  const weekly = { id: "week", label: "Week", kind: "weekly", usedPercent: 100 } as const;
  const account = { primary: weekly, weekly, stale: false };
  expect(sidebarAllowance(account, "denied", false)).toEqual({ state: "off", windows: [] });
  expect(sidebarAllowance(account, undefined, false).windows).toEqual([]);
  expect(sidebarAllowance(account, "allowed", true).windows).toEqual([]);
  expect(sidebarAllowance({ ...account, stale: true }, "allowed", false).windows).toEqual([]);
  expect(sidebarAllowance(account, "allowed", false).windows).toEqual([weekly]);
  expect(sidebarAllowance({ ...account, primary: null, weekly: null }, "allowed", false)).toEqual({
    state: "unknown",
    windows: [],
  });
});
