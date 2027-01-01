import {
  type DesignSnapshot,
  type PreviewVersion,
  type StudioPost,
  ThreadId,
  type ThreadPullRequestLink,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { browsedChats, browsedDesigns, browsedPullRequests, newestPages } from "./studioBrowse.ts";

const chat = (id: string) => ThreadId.make(id);
const at = (minute: number) => `2026-12-30T10:${String(minute).padStart(2, "0")}:00.000Z`;

it("reads the team's chats however old, and leaves no chat out of both lists", () => {
  const shells = [
    { id: chat("team"), updatedAt: at(0) },
    ...Array.from({ length: 30 }, (_, index) => ({
      id: chat(`chat-${index + 10}`),
      updatedAt: at(index + 1),
    })),
  ];
  const bindings = [{ roleId: "designer" as never, threadId: chat("archived") }];
  const { first, earlier } = browsedChats(shells, { roles: [], bindings }, [
    { threadId: chat("team") },
  ]);
  expect(first).toEqual(expect.arrayContaining(["team", "archived", "chat-39"]));
  expect(earlier).toContain("chat-10");
  expect([...first, ...earlier].sort()).toEqual(["archived", ...shells.map(({ id }) => id)].sort());
});

it("lists designs older than the messages shown, once each and without deleted ones", () => {
  const snapshot = (id: string, number: number, minute: number, from?: string) =>
    ({
      id,
      number,
      createdAt: at(minute),
      ...(from && { source: { threadId: chat(from), number } }),
    }) as DesignSnapshot;
  const post = (threadId: string, designs: readonly [id: string, number: number][]) =>
    ({
      threadId: chat(threadId),
      createdAt: at(30),
      designs: designs.map(([id, number]) => ({ id, number, title: `D${number}` })),
    }) as unknown as StudioPost;
  const designs = browsedDesigns(
    [
      { threadId: chat("designer"), snapshots: [snapshot("a", 1, 1), snapshot("b", 2, 40)] },
      {
        threadId: chat("developer"),
        snapshots: [snapshot("b-copy", 1, 41, "designer"), snapshot("gone", 2, 5, "deleted-chat")],
      },
    ],
    [
      post("designer", [
        ["deleted", 3],
        ["b", 2],
      ]),
      post("unread", [["c", 1]]),
    ],
  );
  expect(designs.map(({ id }) => id)).toEqual(["b", "c", "gone", "a"]);
});

it("lists only the newest version of each site", () => {
  const version = (id: string, siteKey: string, source?: object) =>
    ({ id, siteKey, ...(source && { source }) }) as PreviewVersion;
  expect(
    newestPages([
      version("shop-3", "shop"),
      version("design", "drawn", { kind: "design" }),
      version("docs-1", "docs"),
      version("shop-2", "shop"),
    ]).map(({ id }) => id),
  ).toEqual(["shop-3", "docs-1"]);
});

it("lists every pull request, finished ones too, newest first and once", () => {
  const link = (number: number, minute: number) =>
    ({
      host: "github.com",
      repository: "acme/shop",
      number,
      url: `https://github.com/acme/shop/pull/${number}`,
      source: "created",
      linkedAt: at(minute),
      snapshot: { state: "merged", title: `Change ${number}` },
      stack: null,
    }) as unknown as ThreadPullRequestLink;
  const pullRequests = browsedPullRequests([
    { id: chat("later"), linkedPullRequest: null, pullRequests: [link(1, 50)] },
    {
      id: chat("first"),
      linkedPullRequest: null,
      pullRequests: Array.from({ length: 30 }, (_, index) => link(index + 1, index)),
    },
  ]);
  expect(pullRequests.map(({ link: { number } }) => number)).toEqual(
    Array.from({ length: 30 }, (_, index) => 30 - index),
  );
  expect(pullRequests.at(-1)?.threadId).toBe("first");
});
