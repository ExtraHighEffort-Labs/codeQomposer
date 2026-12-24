import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, type PeerLinkSummary } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { AtomRegistry } from "effect/reactivity";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { LinkedEnvironmentsSettings } from "./LinkedEnvironmentsSettings";

const vmLink: PeerLinkSummary = {
  environmentId: EnvironmentId.make("vm"),
  label: "boat-task",
  urls: ["http://boat-task.example.ts.net:3773"],
  access: "full-access",
  linkedAt: DateTime.makeUnsafe("2026-11-01T00:00:00.000Z"),
  expiresAt: DateTime.makeUnsafe("2099-01-01T00:00:00.000Z"),
  lastReachedAt: null,
  lastError: null,
  status: "reachable",
};

const server = vi.hoisted(() => ({ links: [] as Array<PeerLinkSummary> }));

vi.mock(import("~/state/peerLinks"), async (original) => {
  const actual = await original();
  const { Atom: AtomModule } = await import("effect/reactivity");
  const { sync } = await import("effect/Effect");
  const list = AtomModule.make(sync(() => ({ links: [...server.links] })));
  const denied = AtomModule.make(false);
  return {
    ...actual,
    peerLinkEnvironment: {
      ...actual.peerLinkEnvironment,
      list: (() => list) as never,
      link: { ...actual.peerLinkEnvironment.link, permissionAtom: () => denied },
      unlink: { ...actual.peerLinkEnvironment.unlink, permissionAtom: () => denied },
    },
  };
});

const openFold = () => userEvent.click(page.getByRole("button", { name: /^Linked environments/ }));

describe("LinkedEnvironmentsSettings", () => {
  it("names what needs attention while it is folded", async () => {
    server.links = [
      vmLink,
      {
        ...vmLink,
        environmentId: EnvironmentId.make("soon"),
        label: "soon-task",
        expiresAt: DateTime.addDuration(DateTime.nowUnsafe(), "36 hours"),
      },
      {
        ...vmLink,
        environmentId: EnvironmentId.make("asleep"),
        label: "asleep-task",
        status: "unreachable",
      },
    ];
    const registry = AtomRegistry.make();
    using _registry = { [Symbol.dispose]: () => registry.dispose() };
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <LinkedEnvironmentsSettings
          environmentId={EnvironmentId.make("mac-attention")}
          environmentLabel={null}
          isSearchTarget={false}
        />
      </RegistryContext.Provider>,
    );

    await expect.element(screen.getByText("1 expires soon, 1 cannot be reached")).toBeVisible();
    await openFold();
    await expect
      .element(screen.getByText(/^Expires in 2 days/))
      .toHaveAttribute("data-tone", "you");
  });
});
