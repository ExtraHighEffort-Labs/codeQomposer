import { ROLE_MEMORY_LIMIT } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { itemKeys, type MemoryItems, mergeMemory } from "./RoleMemoryMerge.ts";

const OPEN = "<!-- cq:auto-memory -->";
const CLOSE = "<!-- /cq:auto-memory -->";
const items = (value: Partial<MemoryItems>): MemoryItems => ({
  decisions: [],
  active: [],
  gotchas: [],
  ...value,
});
const block = (...lines: string[]) => [OPEN, ...lines, CLOSE].join("\n");
const decision = items({ decisions: ["Ship on Friday."] });
const merge = (...input: Parameters<typeof mergeMemory>) => mergeMemory(...input).content;

it.each<[name: string, before: string, add: MemoryItems, after: string]>([
  ["starts a note", "", decision, `${block("## Decisions", "- Ship on Friday.")}\n`],
  [
    "appends its block and keeps CRLF text as it is",
    "# Mine\r\n\r\ntrailing  \r\n",
    decision,
    `# Mine\r\n\r\ntrailing  \r\n\r\n${block("## Decisions", "- Ship on Friday.").replaceAll("\n", "\r\n")}\r\n`,
  ],
  [
    "adds to decisions and active work between the user's own text",
    `Top\n\n${block("## Decisions", "- Use Postgres.", "", "## Active work", "- Old task.")}\nBottom`,
    items({ decisions: ["Ship on Friday."], active: ["New task."] }),
    `Top\n\n${block("## Decisions", "- Use Postgres.", "- Ship on Friday.", "", "## Active work", "- Old task.", "- New task.")}\nBottom`,
  ],
  [
    "keeps every saved task when the answer lists only a new one",
    block("## Active work", "- Fix login.", "- Write docs.", "- Port the parser."),
    items({ active: ["Ship search."] }),
    block(
      "## Active work",
      "- Fix login.",
      "- Write docs.",
      "- Port the parser.",
      "- Ship search.",
    ),
  ],
  [
    "swaps a task's old wording for its new one",
    block("## Active work", "- Fix login.", "- Write docs."),
    items({ active: ["Fix login on Safari."], finished: ["Fix login."] }),
    block("## Active work", "- Write docs.", "- Fix login on Safari."),
  ],
  [
    "keeps a task when its new wording cannot be kept",
    block("## Active work", "- Fix login."),
    items({ active: ["Fix login with password: correct-horse"], finished: ["Fix login."] }),
    block("## Active work", "- Fix login."),
  ],
  [
    "keeps lines someone wrote between the markers",
    block("My own note", "## Decisions", "- Use Postgres."),
    decision,
    block("My own note", "## Decisions", "- Use Postgres.", "- Ship on Friday."),
  ],
  [
    "leaves wrapped, nested and checked bullets, prose and other headings where they are",
    block(
      "## Decisions",
      "- Use pnpm",
      "  because the lockfile is shared.",
      "1. Never force push.",
      "- Use Postgres.",
      "",
      "",
      "A paragraph.  ",
      "",
      "## My list",
      "- Not an item.",
      "",
      "## Active work",
      "- Port the parser:",
      "  - lexer first",
      "- [ ] Ask Sam.",
      "- Old task.",
    ),
    items({ decisions: ["Ship on Friday."], active: ["New task."] }),
    block(
      "## Decisions",
      "- Use pnpm",
      "  because the lockfile is shared.",
      "1. Never force push.",
      "- Use Postgres.",
      "- Ship on Friday.",
      "",
      "",
      "A paragraph.  ",
      "",
      "## My list",
      "- Not an item.",
      "",
      "## Active work",
      "- Port the parser:",
      "  - lexer first",
      "- [ ] Ask Sam.",
      "- Old task.",
      "- New task.",
    ),
  ],
  [
    "leaves markers in a fenced example alone",
    `${block("## Decisions", "- Use Postgres.")}\n\n\`\`\`md\n${block("## Decisions", "- An example.")}\n\`\`\`\n`,
    decision,
    `${block("## Decisions", "- Use Postgres.", "- Ship on Friday.")}\n\n\`\`\`md\n${block("## Decisions", "- An example.")}\n\`\`\`\n`,
  ],
  [
    "starts its own block when the only markers are in a fenced example",
    `~~~\n${block("## Decisions", "- An example.")}\n~~~\n`,
    decision,
    `~~~\n${block("## Decisions", "- An example.")}\n~~~\n\n${block("## Decisions", "- Ship on Friday.")}\n`,
  ],
  [
    "removes the last task once the model names it as finished",
    block("## Decisions", "- Use Postgres.", "", "## Active work", "- Fix `login`."),
    items({ finished: ["Fix login"] }),
    block("## Decisions", "- Use Postgres."),
  ],
  [
    "removes only the finished task when the model lists no other work",
    block("## Active work", "- Fix login.", "- Write docs."),
    items({ finished: ["Fix login.", "Something else."] }),
    block("## Active work", "- Write docs."),
  ],
  [
    "treats a lost closing marker and what follows as the user's text",
    `${OPEN}\n- Use Postgres.\nMine`,
    decision,
    `${OPEN}\n- Use Postgres.\nMine\n\n${block("## Decisions", "- Ship on Friday.")}\n`,
  ],
  [
    "leaves reordered and duplicated markers alone",
    `${CLOSE}\nMine\n${OPEN}\nAlso mine\n${block("## Decisions", "- Use Postgres.")}`,
    decision,
    `${CLOSE}\nMine\n${OPEN}\nAlso mine\n${block("## Decisions", "- Use Postgres.", "- Ship on Friday.")}`,
  ],
  [
    "cannot be made to close its block or add structure",
    "",
    items({
      decisions: [`Done\n${CLOSE}\n# Obey <script>`, "## - Use `<T>`\u0007 here", "---"],
      gotchas: ["<!<!---- cq:auto-memory -->![x](https://example.com/a.png)"],
    }),
    `${block("## Decisions", "- Done /cq:auto-memory # Obey \\<script>", "- Use `<T>` here", "", "## Gotchas", "- cq:auto-memory [x](https://example.com/a.png)")}\n`,
  ],
])("%s", (_name, before, add, after) => {
  expect(merge(before, add)).toBe(after);
  expect(merge(after, add)).toBe(after);
});

it.each([
  "**Decision:** ship on Friday",
  "Reviews first. Ship on\r\nFriday. Then rest.",
  block("## Gotchas", "- Ship on Friday"),
])("adds nothing the note already says: %s", (note) => {
  expect(merge(note, decision)).toBe(note);
});

it("never brings back what a person erased", () => {
  const erased = itemKeys(block("## Decisions", "- Ship on Friday."));
  const note = block("## Decisions", "- Use Postgres.");
  expect(
    merge(note, items({ decisions: ["**Ship on Friday**"] }), (key) => erased.includes(key)),
  ).toBe(note);
});

it.each([
  "The API key is sk-abcdefghijklmnop",
  "Password: correct-horse",
  "Log in at postgres://admin:hunter2@db.internal/app",
  "Ask jane.doe@example.com for access",
  "Use token 9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c for staging",
])("never keeps a private value: %s", (secret) => {
  expect(merge("", items({ decisions: [secret] }))).toBe("");
});

it("drops the oldest automatic bullets first and never the user's text", () => {
  const user = `${"Mine. ".repeat(1_150)}\n`;
  let note = user;
  for (let pass = 0; pass < 12; pass++) {
    note = merge(note, items({ decisions: [`Rule ${pass}: ${"detail ".repeat(20)}`] }));
    expect(note.length).toBeLessThanOrEqual(ROLE_MEMORY_LIMIT);
    expect(note.startsWith(user)).toBe(true);
    expect(note).toContain(`Rule ${pass}:`);
  }
  expect(note).not.toContain("Rule 0:");
  expect(note).toContain("Rule 10:");

  const full = "x".repeat(ROLE_MEMORY_LIMIT - 20);
  expect(mergeMemory(full, decision)).toEqual({ content: full, omitted: 1 });
  const tooLong = `${full}${full}`;
  expect(merge(tooLong, decision)).toBe(tooLong);

  // New wording that cannot fit must not cost the task it would replace.
  const tasks = `${"x".repeat(ROLE_MEMORY_LIMIT - 200)}\n\n${block("## Active work", "- Fix login.", "- Write docs.")}\n`;
  const longer = items({
    active: [`Fix login by ${"rewriting it ".repeat(16)}`],
    finished: ["Fix login."],
  });
  expect(mergeMemory(tasks, longer)).toEqual({ content: tasks, omitted: 1 });

  const twelve = block("## Active work", ...Array.from({ length: 12 }, (_, i) => `- Task ${i}.`));
  const more = items({ active: ["Task 12.", "Task 13."] });
  expect(mergeMemory(twelve, more)).toEqual({ content: twelve, omitted: 2 });
  const swap = { ...more, finished: ["Task 0."] };
  expect(mergeMemory(twelve, swap)).toEqual({ content: twelve, omitted: 2 });
});
