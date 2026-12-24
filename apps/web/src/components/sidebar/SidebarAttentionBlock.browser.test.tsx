import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import type { useEnvironments } from "../../state/environments";
import { makeThreadFixture } from "../../test-fixtures";
import { SidebarAttentionBlock } from "./SidebarAttentionBlock";

// The saved servers and how each is connected; empty unless a test names some.
const servers = vi.hoisted(() => ({
  list: [] as Array<{ environmentId: string; label: string; connection: { phase: string } }>,
}));
vi.mock("../../state/environments", async (load) => ({
  ...(await load<typeof import("../../state/environments")>()),
  useEnvironments: () =>
    ({ environments: servers.list }) as unknown as ReturnType<typeof useEnvironments>,
}));

const LOCAL = EnvironmentId.make("local");
const WEB = ProjectId.make("project-web");
const API = ProjectId.make("project-api");

const thread = (
  id: string,
  projectId: ProjectId,
  title: string,
  updatedAt: string,
  extra: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell => ({
  ...makeThreadFixture({ environmentId: LOCAL, id: ThreadId.make(id), projectId, title }),
  updatedAt,
  ...extra,
});

it("lists a delegated task's request once, under the conversation that delegated it", async () => {
  const REMOTE = EnvironmentId.make("remote");
  const delegatedFrom = (threadId: string, title: string) => ({
    environmentId: LOCAL,
    threadId: ThreadId.make(threadId),
    title,
  });
  const threads = [
    // The coordinator shows its delegated task's approval in its own conversation.
    thread("coordinator", WEB, "Coordinate release", "2026-05-01T10:00:00.000Z", {
      pendingSubagentRequest: "approval",
    }),
    {
      ...thread("build", WEB, "Build installer", "2026-05-01T10:05:00.000Z", {
        hasPendingApprovals: true,
        delegatedFrom: delegatedFrom("coordinator", "Coordinate release"),
      }),
      environmentId: REMOTE,
    },
    // A task whose parent is not listed keeps its own row.
    {
      ...thread("orphan", API, "Orphaned task", "2026-05-01T09:00:00.000Z", {
        hasPendingApprovals: true,
        delegatedFrom: delegatedFrom("archived-parent", "Old parent"),
      }),
      environmentId: REMOTE,
    },
  ];
  await using screen = await render(
    <ul>
      <SidebarAttentionBlock
        threads={threads}
        projectDisplayNameByKey={new Map()}
        activeThreadKey={null}
        onNavigateToThread={() => Promise.resolve()}
      />
    </ul>,
  );
  await expect.element(screen.getByRole("button", { name: "Needs you: 2 items" })).toBeVisible();
  const rows = [...document.querySelectorAll<HTMLElement>(".mh-attention-row")];
  expect(rows.map((row) => row.querySelector(".mh-attention-thread")?.textContent)).toEqual([
    "Coordinate release",
    "Orphaned task",
  ]);
});

it("keeps a delegated task's own question beside the parent's different one", async () => {
  const REMOTE = EnvironmentId.make("remote");
  const delegated = (id: string, parent: string, title: string) => ({
    ...thread(id, WEB, title, "2026-05-01T10:05:00.000Z", {
      hasPendingUserInput: true,
      delegatedFrom: { environmentId: LOCAL, threadId: ThreadId.make(parent), title: parent },
    }),
    environmentId: REMOTE,
  });
  const threads = [
    // The coordinator asks its own question while its delegated task asks another.
    thread("coordinator", WEB, "Coordinate release", "2026-05-01T10:00:00.000Z", {
      hasPendingUserInput: true,
    }),
    delegated("build", "coordinator", "Build installer"),
    // A conversation that only relays its delegated task's question leaves the row to that task.
    thread("relay", API, "Relay docs", "2026-05-01T09:00:00.000Z", {
      pendingSubagentRequest: "user_input",
    }),
    delegated("docs", "relay", "Write docs"),
  ];
  await using screen = await render(
    <ul>
      <SidebarAttentionBlock
        threads={threads}
        projectDisplayNameByKey={new Map()}
        activeThreadKey={null}
        onNavigateToThread={() => Promise.resolve()}
      />
    </ul>,
  );
  await expect.element(screen.getByRole("button", { name: "Needs you: 3 items" })).toBeVisible();
  const rows = [...document.querySelectorAll<HTMLElement>(".mh-attention-row")];
  expect(
    rows.map((row) => row.querySelector(".mh-attention-thread")?.textContent).toSorted(),
  ).toEqual(["Build installer", "Coordinate release", "Write docs"]);
});

it("says plainly when nothing needs you", async () => {
  await using screen = await render(
    <ul>
      <SidebarAttentionBlock
        threads={[thread("quiet", API, "Nothing to do", "2026-05-01T12:00:00.000Z")]}
        projectDisplayNameByKey={new Map()}
        activeThreadKey={null}
        onNavigateToThread={() => Promise.resolve()}
      />
    </ul>,
  );
  await expect.element(screen.getByText("Nothing needs you right now.")).toBeVisible();
});

it("waits for a server's first connection instead of reporting a failed read", async () => {
  servers.list = [{ environmentId: LOCAL, label: "This PC", connection: { phase: "connecting" } }];
  using _servers = { [Symbol.dispose]: () => (servers.list = []) };
  const ui = () => (
    <ul>
      <SidebarAttentionBlock
        threads={[thread("quiet", API, "Nothing to do", "2026-05-01T12:00:00.000Z")]}
        projectDisplayNameByKey={new Map()}
        activeThreadKey={null}
        onNavigateToThread={() => Promise.resolve()}
      />
    </ul>
  );
  await using screen = await render(ui());
  await expect.element(screen.getByText("Checking what needs you…")).toBeVisible();
  servers.list = [{ environmentId: LOCAL, label: "This PC", connection: { phase: "connected" } }];
  await screen.rerender(ui());
  await expect.element(screen.getByText("Nothing needs you right now.")).toBeVisible();
});
