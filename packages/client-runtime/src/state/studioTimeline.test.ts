import {
  MessageId,
  type PreviewVersion,
  type ProjectRole,
  RunId,
  type StudioPost,
  ThreadId,
  type ThreadPullRequestLink,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import {
  isCurrentWork,
  postVersion,
  postWork,
  reviewerOf,
  studioEntries,
  studioPullRequests,
} from "./studioTimeline.ts";

const lead = ThreadId.make("lead-chat");
const at = (minute: number) => `2026-12-30T10:${String(minute).padStart(2, "0")}:00.000Z`;

const post = (id: string, minute: number, runId = `run-${id}`): StudioPost => ({
  id,
  threadId: lead,
  messageId: MessageId.make(id),
  roleId: "lead-dev",
  roleName: "Lead Developer",
  text: id,
  createdAt: at(minute),
  status: "completed",
  runId: RunId.make(runId),
});

const version = (id: string, minute: number, runId: string, patch: Partial<PreviewVersion> = {}) =>
  ({ id, runId: RunId.make(runId), createdAt: at(minute), ...patch }) as PreviewVersion;

const link = (
  number: number,
  minute: number,
  state: "open" | "merged" = "open",
  source: ThreadPullRequestLink["source"] = "created",
): ThreadPullRequestLink => ({
  host: "github.com",
  repository: "acme/shop",
  number,
  url: `https://github.com/acme/shop/pull/${number}`,
  source,
  linkedAt: at(minute),
  snapshot: {
    state,
    title: `Change ${number}`,
    headBranch: "feature",
    baseBranch: "main",
    isDraft: false,
    updatedAt: null,
    syncedAt: at(minute),
  },
  stack: null,
});

it("gives each post only the page its own work saved", () => {
  const first = post("first", 0);
  const second = post("second", 20);
  const work = postWork([first, second]);
  const versions = [
    version("design", 25, "run-second", {
      source: { kind: "design", snapshotId: "d1" as never, number: 1 },
    }),
    // A follow-up run of the first post, whose ID the post no longer names.
    version("follow-up", 10, "run-earlier"),
  ];

  expect(postVersion(versions, first, work.get("first")!)?.id).toBe("follow-up");
  expect(postVersion(versions, second, work.get("second")!)).toBeNull();
  // A later capture of the post's own run still belongs to it.
  const late = version("late", 30, "run-first");
  expect(postVersion([late, ...versions], first, work.get("first")!)?.id).toBe("late");
  expect(postVersion([late, ...versions], second, work.get("second")!)).toBeNull();
});

it("keeps finished work current until a later turn changes something or is still going", () => {
  const files = [{ path: "src/cart.ts", added: 4, removed: 1 }];
  const built = { ...post("built", 0), files };
  const current = (
    later: Partial<StudioPost>,
    versions: readonly PreviewVersion[] = [version("built", 5, "run-built")],
  ) => isCurrentWork(versions, postWork([built, { ...post("next", 10), ...later }]).get("built")!);

  expect(current({})).toBe(true);
  expect(current({ status: "failed" })).toBe(true);
  expect(current({ threadId: ThreadId.make("other"), files })).toBe(true);
  expect(current({ status: "working" })).toBe(false);
  expect(current({ status: "pending" })).toBe(false);
  expect(current({ status: "cancelled", files })).toBe(false);
  expect(current({}, [version("next", 12, "run-next")])).toBe(false);
});

it("compares follow-up work with the design its chat was building then", () => {
  const design = (number: number) => ({ id: `d${number}` as never, number, title: `D${number}` });
  const work = postWork([
    { ...post("built", 0), designs: [design(1)] },
    { ...post("elsewhere", 1), threadId: ThreadId.make("designer-chat"), designs: [design(9)] },
    post("fixed", 2),
    { ...post("rebuilt", 3), designs: [design(2)] },
  ]);
  expect(["built", "fixed", "rebuilt"].map((id) => work.get(id)?.design?.number)).toEqual([
    1, 1, 2,
  ]);
});

it("shows a pull request once, where the project first linked it", () => {
  const shells = [
    {
      id: ThreadId.make("side"),
      title: "Side",
      linkedPullRequest: null,
      pullRequests: [link(7, 9)],
    },
    {
      id: lead,
      title: "Lead",
      linkedPullRequest: null,
      pullRequests: [
        link(7, 5),
        link(3, 1, "merged"),
        link(8, 12, "merged"),
        link(9, 6, "open", "stack-dismissed"),
      ],
    },
  ];
  const posts = [post("first", 2), post("second", 8)];
  const pullRequests = studioPullRequests(shells, posts[0]!.createdAt);

  expect(pullRequests.map(({ link: { number }, threadId }) => [number, threadId])).toEqual([
    [7, lead],
    [8, lead],
  ]);
  expect(
    studioEntries(posts, pullRequests).map((entry) =>
      entry.kind === "pull-request" ? entry.pullRequest.link.number : entry.post.id,
    ),
  ).toEqual(["first", 7, "second", 8]);
  // Before the first message, only work still open is worth a card.
  expect(studioPullRequests(shells, undefined).map((entry) => entry.link.number)).toEqual([7]);
});

it("moves a reply below what was said before it came, and keeps the others with their message", () => {
  const listed = (posts: readonly StudioPost[], links: readonly ThreadPullRequestLink[] = []) =>
    studioEntries(
      posts,
      links.map((entry) => ({
        key: String(entry.number),
        threadId: lead,
        threadTitle: "Lead",
        link: entry,
      })),
    ).map((entry) => {
      if (entry.kind === "pull-request") return entry.pullRequest.link.number;
      if (entry.kind === "reply") return `${entry.post.id} reply`;
      return entry.answeredLater ? `${entry.post.id} prompt` : entry.post.id;
    });
  const design = { ...post("design", 0), replyAt: at(17) };
  const review = { ...post("review", 12), replyAt: at(13) };
  const stopped: StudioPost = { ...post("stopped", 14), status: "cancelled" };

  expect(listed([design, review, stopped])).toEqual([
    "design prompt",
    "review",
    "stopped",
    "design reply",
  ]);
  // Two replies can cross.
  expect(listed([design, { ...post("other", 5), replyAt: at(20) }])).toEqual([
    "design prompt",
    "other prompt",
    "design reply",
    "other reply",
  ]);
  // A pull request opened during the turn does not part it, and an older host sends no reply time.
  expect(listed([design, post("next", 18)], [link(7, 10)])).toEqual(["design", 7, "next"]);
  expect(listed([post("design", 0), review])).toEqual(["design", "review"]);
});

it("sends a pull request to the reviewer whatever its access, and never to a builder", () => {
  const role = (slug: string, permissionMode: ProjectRole["permissionMode"], archived = false) =>
    ({ slug, name: slug, permissionMode, workspaceMode: "code", archived }) as ProjectRole;
  const researcher = role("researcher", "read-only");
  const reviewer = role("reviewer", "auto");
  const builder = role("lead-dev", "auto");
  expect(reviewerOf([builder, researcher, reviewer])).toBe(reviewer);
  expect(reviewerOf([builder, researcher, role("reviewer", "auto", true)])).toBe(researcher);
  expect(reviewerOf([builder])).toBeUndefined();
});
