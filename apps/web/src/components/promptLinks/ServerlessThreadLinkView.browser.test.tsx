import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { makeThreadFixture } from "../../test-fixtures";

const state = vi.hoisted(() => ({
  threads: [] as unknown[],
  navigate: vi.fn(async (_options: unknown) => undefined),
}));
vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: (() => state.navigate) as never,
}));
// Discovery, the servers that have listed their conversations, and those still connecting.
vi.mock(import("~/state/shell"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  return {
    ...(await original()),
    allReachableShellsLiveAtom: Atom.make(false).pipe(Atom.keepAlive),
    liveShellEnvironmentIdsAtom: Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(
      Atom.keepAlive,
    ) as never,
    unsettledShellEnvironmentIdsAtom: Atom.make<ReadonlyArray<string>>([]).pipe(
      Atom.keepAlive,
    ) as never,
  };
});
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useThreadShells: (() => state.threads) as never,
  readProject: ((ref: { projectId: string }) =>
    ref.projectId === "receipts" ? { title: "receipts", isScratch: false } : null) as never,
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentIdentities: (() => [
    { environmentId: "local", label: "This PC" },
    { environmentId: "studio", label: "Studio" },
  ]) as never,
}));

import { AppAtomRegistryProvider, appAtomRegistry } from "~/rpc/atomRegistry";
import {
  allReachableShellsLiveAtom,
  liveShellEnvironmentIdsAtom,
  unsettledShellEnvironmentIdsAtom,
} from "~/state/shell";
import { SidebarProvider } from "../ui/sidebar";
import { ServerlessThreadLinkView } from "./ServerlessThreadLinkView";

const discovered = allReachableShellsLiveAtom as Atom.Writable<boolean>;
const live = liveShellEnvironmentIdsAtom as unknown as Atom.Writable<ReadonlySet<string>>;
const unsettled = unsettledShellEnvironmentIdsAtom as unknown as Atom.Writable<
  ReadonlyArray<string>
>;
const LINK = "/link/thread-7?prompt=Ship%20it";

const conversation = (environmentId: string, title: string) =>
  makeThreadFixture({
    environmentId: EnvironmentId.make(environmentId),
    id: ThreadId.make("thread-7"),
    projectId: ProjectId.make("receipts"),
    title,
  });

function setup(input: {
  discovered: boolean;
  live: ReadonlyArray<string>;
  unsettled?: ReadonlyArray<string>;
  threads: unknown[];
}) {
  state.navigate.mockClear();
  state.threads = input.threads;
  appAtomRegistry.set(discovered, input.discovered);
  appAtomRegistry.set(live, new Set(input.live));
  appAtomRegistry.set(unsettled, input.unsettled ?? []);
}

const view = (waitMs?: number) => (
  <AppAtomRegistryProvider>
    <SidebarProvider>
      <ServerlessThreadLinkView threadId="thread-7" {...(waitMs ? { waitMs } : {})} />
    </SidebarProvider>
  </AppAtomRegistryProvider>
);

it("opens the conversation only once discovery finds it on exactly one server", async () => {
  // This PC already lists it; the studio server has not answered yet.
  setup({
    discovered: false,
    live: ["local"],
    unsettled: ["studio"],
    threads: [conversation("local", "Fix the login redirect")],
  });
  await using screen = await render(view(), { router: LINK });
  await expect.element(screen.getByText("Finding this conversation…")).toBeVisible();
  await act(async () => undefined);
  expect(state.navigate).not.toHaveBeenCalled();

  await act(async () => {
    appAtomRegistry.set(unsettled, []);
    appAtomRegistry.set(live, new Set(["local", "studio"]));
    appAtomRegistry.set(discovered, true);
  });
  await vi.waitFor(() =>
    expect(state.navigate).toHaveBeenCalledExactlyOnceWith({
      href: "/local/thread-7?prompt=Ship+it",
      replace: true,
    }),
  );
});

it("asks which one to open when two servers have it, prompt and all", async () => {
  setup({
    discovered: true,
    live: ["local", "studio"],
    threads: [
      conversation("local", "Fix the login redirect"),
      conversation("studio", "Fix the login redirect on staging"),
    ],
  });
  await using screen = await render(view(), { router: LINK });
  await expect.element(screen.getByText("2 servers have this conversation")).toBeVisible();
  await expect.element(screen.getByText("Ship it")).toBeVisible();
  expect(state.navigate).not.toHaveBeenCalled();
  await screen
    .getByRole("button", { name: "Open Fix the login redirect on staging on Studio" })
    .click();
  expect(state.navigate).toHaveBeenCalledExactlyOnceWith({
    href: "/studio/thread-7?prompt=Ship+it",
    replace: true,
  });
});

it("warns before opening the only match from a server that is not connected", async () => {
  // The studio server's listing is from before it went offline.
  setup({
    discovered: true,
    live: ["local"],
    threads: [conversation("studio", "Fix the login redirect")],
  });
  await using screen = await render(view(), { router: LINK });
  await expect.element(screen.getByText("Studio is not connected")).toBeVisible();
  const row = screen.getByRole("button", { name: "Open Fix the login redirect on Studio" });
  await expect.element(row).toBeVisible();
  expect(row.element().textContent).toContain("Not connected");
  expect(state.navigate).not.toHaveBeenCalled();
  // Opening it anyway is the person's choice, and the prompt goes with it.
  await row.click();
  expect(state.navigate).toHaveBeenCalledExactlyOnceWith({
    href: "/studio/thread-7?prompt=Ship+it",
    replace: true,
  });
});

it("keeps the prompt when no connected server has the conversation", async () => {
  setup({ discovered: true, live: ["local", "studio"], threads: [] });
  await using screen = await render(view(), { router: LINK });
  await expect.element(screen.getByText("No connected server has this conversation")).toBeVisible();
  await expect.element(screen.getByText("Ship it")).toBeVisible();
  await screen.getByRole("button", { name: "Start a new conversation with this prompt" }).click();
  expect(state.navigate).toHaveBeenCalledExactlyOnceWith({
    href: "/new?prompt=Ship+it",
    replace: true,
  });
});

it("names the server it still waits for, and what it found so far", async () => {
  setup({
    discovered: false,
    live: ["local"],
    unsettled: ["studio"],
    threads: [conversation("local", "Fix the login redirect")],
  });
  await using screen = await render(view(50), { router: LINK });
  await expect.element(screen.getByText("Still finding this conversation")).toBeVisible();
  await expect
    .element(screen.getByText("Waiting for Studio to list their conversations."))
    .toBeVisible();
  // Opening what it found is the person's choice, never automatic.
  expect(state.navigate).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Open Fix the login redirect on This PC" }).click();
  expect(state.navigate).toHaveBeenCalledExactlyOnceWith({
    href: "/local/thread-7?prompt=Ship+it",
    replace: true,
  });
});
