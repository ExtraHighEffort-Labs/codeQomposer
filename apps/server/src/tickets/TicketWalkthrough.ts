import {
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
  type RunId,
  type ThreadId,
  TicketError,
  type TicketRecord,
  type TicketState,
  type TicketWalkthrough,
  type TicketWalkthroughSnapshot,
  type TicketWalkthroughStep,
  type TicketWalkthroughTask,
} from "@t3tools/contracts";
import { parseGitDiffHeaderPaths } from "@t3tools/shared/gitPatchPath";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { DesignSandbox } from "../design/DesignSandbox.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { PreviewVersions } from "../preview/PreviewVersions.ts";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import { PATCH_RENDER_PREFIX_ARGS } from "../vcs/GitVcsDriverCore.ts";
import { ownsChild } from "./TicketDispatch.ts";
import { isCommitId } from "./TicketIntegration.ts";

type File = TicketWalkthroughTask["files"][number];
type Hunk = File["hunks"][number];
type Target = TicketWalkthroughStep["targets"][number];

const MAX_STEPS = 400;
const MAX_TARGETS = 20;
const MAX_PREVIEWS = 10;
const MAX_HUNK_CHARS = 12_000;

/** Every task gets an equal part, so one large change cannot hide the others. */
const limits = (tasks: number) => {
  const share = (total: number, least: number, most: number) =>
    Math.max(least, Math.min(most, Math.floor(total / Math.max(1, tasks))));
  return {
    readBytes: share(4_000_000, 32_000, 512_000),
    patchChars: share(240_000, 2000, 120_000),
    files: share(1200, 10, 100),
    hunks: share(3000, 20, 600),
    checks: share(200, 3, 20),
    outputChars: share(40_000, 200, 1000),
    noteChars: share(60_000, 300, 2000),
  };
};
type Limits = ReturnType<typeof limits>;

const clip = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;

const count = (total: number, one: string, many = `${one}s`) =>
  `${total} ${total === 1 ? one : many}`;

/** The list items of a spec, or its paragraphs when it has no lists. Lines count from 1. */
function specRequirements(content: string) {
  const found: { text: string; line: number; section?: string; listed: boolean }[] = [];
  let open: (typeof found)[number] | undefined;
  let section: string | undefined;
  let fenced = false;
  let blocks = 0;
  for (const [index, raw] of content.split(/\r?\n/).entries()) {
    const text = raw.trim();
    if (/^(?:```|~~~)/.test(text)) {
      if (!fenced) blocks++;
      fenced = !fenced;
      open = undefined;
      continue;
    }
    if (fenced) continue;
    const heading = /^#{1,6}\s+(.+?)\s*#*$/.exec(text)?.[1];
    if (heading || !text || /^(?:[-*_]\s*){3,}$/.test(text)) {
      if (heading) section = heading;
      open = undefined;
      continue;
    }
    const item = /^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+)$/.exec(text)?.[1];
    if (!item && open) {
      open.text += ` ${text}`;
      continue;
    }
    open = {
      text: item ?? text,
      line: index + 1,
      ...(section && { section }),
      listed: item !== undefined,
    };
    found.push(open);
  }
  const listed = found.filter((entry) => entry.listed);
  const requirements = listed.length ? listed : found;
  return { requirements, skipped: found.length - requirements.length + blocks };
}

/** Hunks of a Git patch by path. Git was stopped at the limit when `cut`, so its last hunk is partial. */
export function walkthroughHunks(diff: string, ticketId: string, cut: boolean) {
  const files = new Map<string, Omit<File, "path">>();
  const patches = diff.split(/(?<=\n)(?=diff --git )/);
  for (const [index, patch] of patches.entries()) {
    if (!patch.startsWith("diff --git ")) continue;
    const partial = cut && index === patches.length - 1;
    const [before, after] = parseGitDiffHeaderPaths(
      patch.slice("diff --git ".length, patch.indexOf("\n")),
    );
    const path = after ?? before;
    if (!path) continue;
    const [header = "", ...bodies] = patch.split(/(?<=\n)(?=@@ -)/);
    if (partial) bodies.pop();
    let additions = 0;
    let deletions = 0;
    const hunks = bodies.flatMap((body, position): Hunk[] => {
      const range = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(body);
      if (!range) return [];
      for (const line of body.split("\n").slice(1)) {
        if (line.startsWith("+")) additions++;
        else if (line.startsWith("-")) deletions++;
      }
      return [
        {
          id: `${ticketId}:${index + 1}:${position + 1}`,
          oldStart: Number(range[1]),
          oldLines: Number(range[2] ?? 1),
          newStart: Number(range[3]),
          newLines: Number(range[4] ?? 1),
          patch: body,
        },
      ];
    });
    const note = partial
      ? "This change is too large to show in full. The counts cover only the part shown."
      : /^(?:Binary files |GIT binary patch)/m.test(header)
        ? "Binary file."
        : hunks.length
          ? undefined
          : "Only the file itself changed, such as its mode, or it is empty.";
    files.set(path, { additions, deletions, hunks, ...(note && { note }) });
  }
  return files;
}

interface Line {
  readonly number: number;
  readonly text: string;
  readonly words: readonly string[];
}
interface Place {
  readonly target: Target;
  readonly added: readonly Line[];
  readonly removed: readonly Line[];
  /** Every word of the added lines. */
  readonly words: ReadonlySet<string>;
}
interface Evidence {
  readonly task: TicketWalkthroughTask;
  readonly places: readonly Place[];
}
interface Match {
  readonly target: Target;
  readonly line?: Line;
  readonly removed?: boolean;
}

const COMMON_WORDS = new Set(
  (
    "able about add added after again all allow also always and another any app are avoid because been before " +
    "being both button but call can change check class clear code component const correct correctly could data " +
    "default div does done each edit else ensure error every existing export false feature field file first fix " +
    "follow for from function get give good handle has have help how import inside instead into its item just " +
    "keep let like line list make may more must name need never new next not now null number object off one only " +
    "open option other out over own page param pass possible prop provide public put read remove render return " +
    "same screen see set should show simple some span spec state still string such support sure task test " +
    "text than that the their them then there these they this through true two type undefined under until update " +
    "use user value very view void was way well were what when where whether which while who will with within " +
    "without work would write you your"
  ).split(" "),
);

/** A rough stem, so "expires", "expired" and "expiring" compare as equal. */
const stem = (word: string) =>
  word
    .replace(/ies$/, "y")
    .replace(/([^s])s$/, "$1")
    .replace(/(.{3})(?:ing|ed)$/, "$1")
    .replace(/(.{3})e$/, "$1")
    .replace(/([a-z])\1$/, "$1");
const COMMON_STEMS = new Set(Array.from(COMMON_WORDS, stem));

/** The words that carry meaning, with identifiers such as `shippingTotal` split up. */
const salient = (text: string) =>
  Array.from(
    new Set(
      text
        .slice(0, 2000)
        .replace(/([a-z\d])([A-Z])/g, "$1 $2")
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter((word) => word.length > 2 && !/^\d+$/.test(word))
        .map(stem)
        .filter((word) => !COMMON_STEMS.has(word)),
    ),
  );

const isTestPath = (path: string) =>
  /(?:^|\/)(?:tests?|__tests__|e2e)\/|[._-](?:test|spec|story|stories)\.[^/]+$/i.test(path);
const isGeneratedPath = (path: string) =>
  /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|[^/]+\.(?:lock|snap|map|min\.\w+))$/i.test(path);

function evidenceOf(task: TicketWalkthroughTask): Evidence {
  const places = task.files.flatMap(({ path, hunks }) =>
    hunks.map((hunk): Place => {
      const added: Line[] = [];
      const removed: Line[] = [];
      let before = hunk.oldStart;
      let after = hunk.newStart;
      for (const raw of hunk.patch?.split("\n").slice(1) ?? []) {
        const text = raw.slice(1);
        if (raw.startsWith("+")) {
          const words = isGeneratedPath(path) ? [] : salient(text);
          added.push({ number: after++, text, words });
        } else if (raw.startsWith("-")) removed.push({ number: before++, text, words: [] });
        else if (raw.startsWith(" ")) {
          before++;
          after++;
        }
      }
      return {
        target: { ticketId: task.ticketId, path, hunkId: hunk.id },
        added,
        removed,
        words: new Set(added.flatMap(({ words }) => words)),
      };
    }),
  );
  // The change itself comes before its tests.
  return {
    task,
    places: places.toSorted(
      (a, b) => Number(isTestPath(a.target.path)) - Number(isTestPath(b.target.path)),
    ),
  };
}

/** Labels such as "Add to crate" match in any case. Code has to match exactly. */
function mentions(text: string, name: string) {
  const phrase = /\s/.test(name);
  const line = phrase ? text.toLowerCase() : text;
  const wanted = phrase ? name.toLowerCase() : name;
  const joins = (a: string, b: string) => /[\w$]/.test(a) && /[\w$]/.test(b);
  for (let at = line.indexOf(wanted); at !== -1; at = line.indexOf(wanted, at + 1)) {
    if (
      !joins(wanted.charAt(0), line.charAt(at - 1)) &&
      !joins(wanted.charAt(wanted.length - 1), line.charAt(at + wanted.length))
    ) {
      return true;
    }
  }
  return false;
}

/** Changes the text names outright, by path, quoted label or code. */
function named(text: string, evidence: readonly Evidence[]) {
  const quoted = Array.from(
    text.matchAll(/`([^`\n]+)`|"([^"\n]{2,80})"|“([^”\n]{2,80})”|(?<!\w)'([^'\n]{2,80})'(?!\w)/g),
    (match) => (match[1] ?? match[2] ?? match[3] ?? match[4] ?? "").trim(),
  );
  const words = text.split(/[\s`"'“”<>,;]+/).filter((word) => /[./\\]/.test(word));
  const names = new Set<string>();
  const matches = new Map<string, Match>();
  const paths = new Set<string>();
  const files = evidence.flatMap(({ task }) =>
    task.files.map(({ path }) => ({ ticketId: task.ticketId, path })),
  );
  const places = evidence.flatMap((entry) => entry.places);
  for (const word of new Set([...quoted, ...words])) {
    const path = word
      .replaceAll("\\", "/")
      .replace(/[.:!?/]+$/, "")
      .replace(/^\((.*)\)$/, "$1")
      .replace(/(?::\d+)+$/, "")
      .replace(/^\.\//, "");
    if (!/[./]/.test(path) || !/\w/.test(path)) continue;
    const found = files.filter(
      (file) =>
        file.path === path ||
        file.path.endsWith(`/${path}`) ||
        (path.includes("/") && file.path.startsWith(`${path}/`)),
    );
    // Several folders can hold a file with this name, and the text does not say which one.
    if (!path.includes("/") && new Set(found.map((file) => file.path)).size > 1) continue;
    for (const target of found) {
      names.add(path);
      paths.add(word);
      const line = places
        .find(
          (place) => place.target.ticketId === target.ticketId && place.target.path === target.path,
        )
        ?.added.find((added) => /\w{2}/.test(added.text));
      matches.set(`${target.ticketId}\0${target.path}`, { target, ...(line && { line }) });
    }
  }
  const removing = /\b(?:remov|delet|drop|renam|replac|retir)\w*/i.test(text);
  for (const name of new Set(quoted)) {
    if (paths.has(name) || name.length < 3 || /^[a-z]+$/.test(name) || !/\p{L}/u.test(name)) {
      continue;
    }
    const collect = (removed: boolean) => {
      for (const place of places) {
        const line = (removed ? place.removed : place.added).find((l) => mentions(l.text, name));
        const { hunkId } = place.target;
        if (!line || !hunkId) continue;
        names.add(name);
        if (!matches.has(hunkId)) matches.set(hunkId, { target: place.target, line, removed });
      }
    };
    collect(false);
    if (removing && !names.has(name)) collect(true);
  }
  // A hunk already leads to its file.
  const within = new Set(
    Array.from(matches.values(), ({ target }) =>
      target.hunkId ? `${target.ticketId}\0${target.path}` : undefined,
    ),
  );
  return {
    names: Array.from(names),
    matches: Array.from(matches).flatMap(([key, match]) => (within.has(key) ? [] : [match])),
  };
}

const overlap = (wanted: readonly string[], words: ReadonlySet<string>) =>
  wanted.filter((word) => words.has(word));

const NEARBY_LINES = 5;
const MAX_SIMILAR = 3;

/** New lines close together that share at least two words and half of the text's words. */
function similar(wanted: readonly string[], { places }: Evidence) {
  const least = Math.max(2, Math.ceil(wanted.length / 2));
  let best = 0;
  let matches: Match[] = [];
  for (const { target, added, words } of places) {
    if (overlap(wanted, words).length < Math.max(least, best)) continue;
    let score = 0;
    let line: Line | undefined;
    for (let start = 0; start < added.length; start++) {
      const near = added.slice(start, start + NEARBY_LINES);
      const shared = overlap(wanted, new Set(near.flatMap((item) => item.words))).length;
      if (shared <= score) continue;
      score = shared;
      line = near.toSorted(
        (a, b) =>
          overlap(wanted, new Set(b.words)).length - overlap(wanted, new Set(a.words)).length,
      )[0];
    }
    if (score < least || score < best || !line) continue;
    // Tests repeat the words of the change they cover, and changes come first in this list.
    if (matches[0] && isTestPath(target.path) && !isTestPath(matches[0].target.path)) continue;
    if (score > best) matches = [];
    best = score;
    matches.push({ target, line });
  }
  return matches.length > MAX_SIMILAR ? { score: 0, matches: [] } : { score: best, matches };
}

const list = (names: readonly string[]) =>
  names.length > 3
    ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`
    : names.join(", ");

/** What the linked lines do, in the change's own words and then the worker's. */
function describe(
  text: string,
  names: readonly string[],
  matches: readonly Match[],
  tasks: readonly TicketWalkthroughTask[],
) {
  const wanted = salient(text);
  const lines = matches
    .flatMap(({ target, line, removed }) =>
      line
        ? [
            `${target.path} line ${line.number} ${removed ? "removes" : "adds"} “${clip(line.text.trim(), 140)}”.`,
          ]
        : [],
    )
    .slice(0, 2);
  const words = tasks.slice(0, 3).flatMap(({ ticketId, files, summary }) => {
    const sentences = (summary ?? "")
      .split(/(?<=[.!?])\s+|\n+/)
      .map((sentence) => sentence.replace(/^[\s#>*-]+/, "").trim())
      .filter(Boolean);
    const best = sentences
      .map((sentence) => ({
        sentence,
        score:
          overlap(wanted, new Set(salient(sentence))).length +
          (names.some((name) => mentions(sentence, name)) ? 2 : 0),
      }))
      .toSorted((a, b) => b.score - a.score)[0];
    const relevant = best && best.score > 1 ? best.sentence : undefined;
    const general = matches.length ? undefined : sentences[0];
    const said = relevant ?? general;
    const [first] = files;
    return [
      ...(!matches.length && first
        ? [
            `${ticketId} changed ${first.path} (+${first.additions}, -${first.deletions})${files.length > 1 ? ` and ${count(files.length - 1, "more file", "more files")}` : ""}.`,
          ]
        : []),
      ...(said
        ? [
            `${ticketId}’s worker ${relevant ? "reported" : "summarized the task as"} “${clip(said, 240)}”`,
          ]
        : []),
    ];
  });
  return [...lines, ...words];
}

/** Checks and reviews cover a whole task, so this never says that one proves a single point. */
function proof({ ticketId, checks, headSha, waiverReason, reviewThreadId }: TicketWalkthroughTask) {
  const commit = headSha ? ` on ${headSha.slice(0, 7)}` : "";
  return [
    waiverReason
      ? `The Lead waived commands for ${ticketId}: ${clip(waiverReason, 300)}`
      : checks.length
        ? `${count(checks.length, "check")} passed for the full task ${ticketId}${commit}.`
        : `No check is recorded for ${ticketId}.`,
    ...(reviewThreadId ? [`An independent review of ${ticketId} passed${commit}.`] : []),
  ].join(" ");
}

const plain = (text: string) =>
  text
    .replace(/[`*_]/g, "")
    .replace(/\s+/g, " ")
    .replace(/[.;]\s*$/, "")
    .trim()
    .toLowerCase();

/** The task whose title and one criterion clearly share more of the words than any other task's. */
function closestBrief(
  wanted: readonly string[],
  records: readonly TicketRecord[],
): { readonly id?: string; readonly criterion?: number; readonly rivals: readonly string[] } {
  const briefs = records.map(({ id, title, checklist }) => {
    const words = checklist.map(({ text }) => new Set(salient(`${title} ${text}`)));
    const scores = words.map((criterion) => overlap(wanted, criterion).length);
    const score = Math.max(0, ...scores);
    return {
      id,
      score,
      criterion: scores.indexOf(score),
      all: new Set(words.flatMap((criterion) => Array.from(criterion))),
    };
  });
  const least = Math.max(2, Math.ceil(wanted.length * 0.4));
  const [first, second] = briefs.toSorted((a, b) => b.score - a.score);
  if (!first || first.score < least) return { rivals: [] };
  if (second && second.score === first.score) {
    return { rivals: briefs.filter(({ score }) => score === first.score).map(({ id }) => id) };
  }
  const distinct = overlap(wanted, first.all).some((word) =>
    briefs.every((brief) => brief.id === first.id || !brief.all.has(word)),
  );
  return distinct ? { id: first.id, criterion: first.criterion, rivals: [] } : { rivals: [] };
}

/** Every link comes from recorded words, paths or changed lines. A step without one says so. */
export function walkthroughSteps(
  content: string,
  records: readonly TicketRecord[],
  tasks: readonly TicketWalkthroughTask[],
  /** Live tasks of the board outside this walkthrough. They can still be the better match. */
  others: readonly TicketRecord[] = [],
) {
  const evidence = new Map(tasks.map((task) => [task.ticketId, evidenceOf(task)] as const));
  const all = Array.from(evidence.values());
  const only = others.length === 0 && all.length === 1 ? all[0] : undefined;
  const step = (
    fields: Pick<TicketWalkthroughStep, "id" | "kind" | "title" | "link" | "section" | "line">,
    reason: string,
    linked: readonly TicketWalkthroughTask[],
    matches: readonly Match[],
    names: readonly string[] = [],
  ): TicketWalkthroughStep => {
    const targets = matches.length
      ? matches.map(({ target }) => target)
      : linked.flatMap(({ ticketId, files }) => files.map(({ path }) => ({ ticketId, path })));
    return {
      ...fields,
      title: clip(fields.title, 1000),
      ticketIds: linked.map((task) => task.ticketId),
      targets: targets.slice(0, MAX_TARGETS),
      why: [
        reason,
        ...describe(fields.title, names, matches, linked),
        ...(targets.length > MAX_TARGETS
          ? [`Showing ${MAX_TARGETS} of ${targets.length} places.`]
          : []),
        ...linked.slice(0, 3).map(proof),
      ].join(" "),
    };
  };
  const tasksOf = (matches: readonly Match[]) => {
    const ids = new Set(matches.map(({ target }) => target.ticketId));
    return tasks.filter(({ ticketId }) => ids.has(ticketId));
  };
  const within = (text: string, entry: Evidence) => {
    const { names, matches } = named(text, [entry]);
    if (matches.length) {
      return { link: "named" as const, names, matches, reason: `The change names ${list(names)}.` };
    }
    const near = similar(salient(text), entry).matches;
    return near.length
      ? {
          link: "similar" as const,
          names,
          matches: near,
          reason: "These new lines share most of its key words. Read them to confirm.",
        }
      : {
          link: "task" as const,
          names,
          matches: near,
          reason: `No changed line clearly matches it, so this opens all files of ${entry.task.ticketId}.`,
        };
  };

  const criteria = new Map<string, { entry: Evidence; found: ReturnType<typeof within> }[]>();
  const byRecord = new Map<string, ReturnType<typeof within>[]>();
  const criterionSteps = records.flatMap((record) => {
    const entry = evidence.get(record.id);
    if (!entry) return [];
    return record.checklist.map(({ text }, index) => {
      const found = within(text, entry);
      const key = plain(text);
      criteria.set(key, [...(criteria.get(key) ?? []), { entry, found }]);
      byRecord.set(record.id, [...(byRecord.get(record.id) ?? []), found]);
      return step(
        { id: `${record.id}-${index + 1}`, kind: "criterion", title: text, link: found.link },
        found.reason,
        [entry.task],
        found.matches,
        found.names,
      );
    });
  });

  const { requirements, skipped } = specRequirements(content);
  const requirementSteps = requirements.slice(0, MAX_STEPS).map(({ text, line, section }) => {
    const fields = {
      id: `spec-${line}`,
      kind: "requirement" as const,
      title: text,
      line,
      ...(section && { section: clip(section, 200) }),
    };
    const none = (reason: string) => step({ ...fields, link: "none" }, reason, [], []);
    const same = criteria.get(plain(text));
    if (same) {
      const linked = Array.from(new Set(same.map(({ entry }) => entry.task)));
      return step(
        { ...fields, link: "criterion" },
        `It is also an acceptance criterion of ${list(linked.map(({ ticketId }) => ticketId))}.`,
        linked,
        // Beside a task without matching lines, one task's lines would look like the whole answer.
        same.every(({ found }) => found.matches.length)
          ? same.flatMap(({ found }) => found.matches)
          : [],
        same.flatMap(({ found }) => found.names),
      );
    }
    const { names, matches } = named(text, all);
    if (matches.length) {
      const reason = `The change names ${list(names)}.`;
      return step({ ...fields, link: "named" }, reason, tasksOf(matches), matches, names);
    }
    const mentioned = new Set(text.match(/\bT-[1-9]\d{0,8}\b/g));
    const referred = tasks.filter(({ ticketId }) => mentioned.has(ticketId));
    if (referred.length) {
      const reason = `It mentions ${list(referred.map(({ ticketId }) => ticketId))}, so this opens all files of that work.`;
      return step({ ...fields, link: "task" }, reason, referred, []);
    }
    if (only) {
      const found = within(text, only);
      return step(
        { ...fields, link: found.link },
        found.reason,
        [only.task],
        found.matches,
        found.names,
      );
    }

    const wanted = salient(text);
    const brief = closestBrief(wanted, [...records, ...others]);
    const scored = all
      .map((entry) => ({ entry, ...similar(wanted, entry) }))
      .filter(({ score }) => score > 0)
      .toSorted((a, b) => b.score - a.score);
    const [first, second] = scored;
    const lines = first && first.score > (second?.score ?? 0) ? first : undefined;
    const rivals = brief.rivals.length
      ? brief.rivals
      : brief.id && lines && lines.entry.task.ticketId !== brief.id
        ? [brief.id, lines.entry.task.ticketId]
        : !brief.id && first && !lines
          ? scored
              .filter(({ score }) => score === first.score)
              .map(({ entry }) => entry.task.ticketId)
          : [];
    if (rivals.length) {
      return none(
        `${list(rivals)} each match its words, so nothing is linked. Compare it with their criteria.`,
      );
    }
    const chosen = brief.id === undefined ? undefined : evidence.get(brief.id);
    if (chosen && brief.criterion !== undefined) {
      const { task } = chosen;
      const criterion = records.find(({ id }) => id === task.ticketId)?.checklist[brief.criterion];
      const found = lines?.matches ?? byRecord.get(task.ticketId)?.[brief.criterion]?.matches ?? [];
      return step(
        { ...fields, link: "similar" },
        `Its key words match ${task.ticketId}'s title and criterion “${clip(criterion?.text ?? "", 200)}” and no other task's as well.`,
        [task],
        found,
      );
    }
    // Changes of the other tasks were not read, so lines alone cannot rule those tasks out.
    const distinct = wanted.some(
      (word) =>
        lines?.entry.places.some((place) => place.words.has(word)) &&
        all.every(
          (entry) => entry === lines.entry || !entry.places.some((place) => place.words.has(word)),
        ),
    );
    if (lines && !others.length && distinct) {
      return step(
        { ...fields, link: "similar" },
        `Only ${lines.entry.task.ticketId} adds lines that share most of its key words. Read them to confirm.`,
        [lines.entry.task],
        lines.matches,
      );
    }
    return none(
      "No record ties this requirement to a task or change. It may still be done. Compare it with the task criteria.",
    );
  });
  const left = Math.max(0, requirements.length - MAX_STEPS);
  return { requirementSteps, criterionSteps, skipped, left };
}

function trimTask(task: TicketWalkthroughTask, limit: Limits): TicketWalkthroughTask {
  let left = limit.patchChars;
  let hidden = 0;
  const files = task.files.map((file) => ({
    ...file,
    hunks: file.hunks.map((hunk) => {
      const size = hunk.patch?.length ?? 0;
      if (size <= MAX_HUNK_CHARS && size <= left) {
        left -= size;
        return hunk;
      }
      hidden++;
      const { patch: _patch, ...place } = hunk;
      return place;
    }),
  }));
  return hidden
    ? {
        ...task,
        files,
        gaps: [
          ...task.gaps,
          `${count(hidden, "change is", "changes are")} listed without lines to save space.`,
        ],
      }
    : { ...task, files };
}

export const makeTicketWalkthrough = Effect.gen(function* () {
  const threads = yield* ThreadManagementService;
  const git = yield* GitVcsDriver;
  const designs = yield* DesignSandbox;
  const versions = yield* PreviewVersions;
  const unreadable = () =>
    new TicketError({
      message: "Could not read the verified changes. Check the checkout and retry.",
    });

  const readFiles = Effect.fn("TicketWalkthrough.readFiles")(function* (
    ticket: TicketRecord,
    cwd: string,
    limit: Limits,
  ) {
    const { verification: receipt, reviewBaseSha: base } = ticket;
    if (!receipt) {
      return { files: [], gaps: ["This task was verified before the server kept receipts."] };
    }
    const paths = receipt.files.slice(0, limit.files);
    const gaps =
      receipt.files.length > paths.length
        ? [`${count(receipt.files.length - paths.length, "changed file")} left out.`]
        : [];
    const listed = (note: string) =>
      paths.map((path): File => ({ path, additions: 0, deletions: 0, hunks: [], note }));
    if (!base || !isCommitId(base) || !isCommitId(receipt.headSha)) {
      return {
        files: listed("No starting commit is recorded, so its lines are not shown."),
        gaps: [...gaps, "The starting commit of this task was not recorded."],
      };
    }
    if (!paths.length) return { files: [], gaps: [...gaps, "The receipt lists no changed files."] };
    // Exits 1 when the commit does not descend from the base and 128 when either one is gone.
    const related = yield* git.execute({
      operation: "ticket.walkthrough-base",
      cwd,
      args: ["merge-base", "--is-ancestor", base, receipt.headSha],
      allowNonZeroExit: true,
    });
    if (related.exitCode !== 0) {
      return {
        files: listed("The verified commits are no longer in this repository."),
        gaps: [...gaps, "The recorded commits are missing or no longer share a history."],
      };
    }
    const diff = yield* git.execute({
      operation: "ticket.walkthrough-diff",
      cwd,
      args: [
        "-c",
        "diff.suppressBlankEmpty=false",
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--no-renames",
        "--unified=3",
        "--submodule=short",
        ...PATCH_RENDER_PREFIX_ARGS,
        base,
        receipt.headSha,
        "--",
        ...paths.map((path) => `:(top,literal)${path}`),
      ],
      maxOutputBytes: limit.readBytes,
      appendTruncationMarker: true,
      stopAtOutputLimit: true,
    });
    const changed = walkthroughHunks(diff.stdout, ticket.id, diff.stdoutTruncated);
    let room = limit.hunks;
    let left = 0;
    const files = paths.map((path): File => {
      const file = changed.get(path);
      if (!file) {
        return {
          path,
          additions: 0,
          deletions: 0,
          hunks: [],
          note: diff.stdoutTruncated
            ? "Not read, because the task's changes are too large."
            : "The verified commit has no change to this file since the task started.",
        };
      }
      const hunks = file.hunks.slice(0, room);
      room -= hunks.length;
      left += file.hunks.length - hunks.length;
      return { path, ...file, hunks };
    });
    if (diff.stdoutTruncated) gaps.push("The task's changes are too large to read in full.");
    if (left) gaps.push(`${count(left, "change")} left out.`);
    return { files, gaps };
  }, Effect.mapError(unreadable));

  const designOf = Effect.fn("TicketWalkthrough.designOf")(function* (
    threadId: ThreadId,
    runs: readonly OrchestrationV2Run[],
    pictures: Effect.Success<ReturnType<typeof versions.list>>["versions"],
  ) {
    const last = runs.filter((run) => run.design).toSorted((a, b) => b.ordinal - a.ordinal)[0];
    if (last?.design?.mode !== "code") return { snapshots: [], gaps: [] };
    const { referenceSnapshotId: snapshotId } = last.design;
    const index = yield* designs.snapshotIndex(threadId);
    if (!index?.ids.has(snapshotId)) {
      return { snapshots: [], gaps: ["The design this work followed was deleted."] };
    }
    const picture = pictures.find((version) => version.source?.snapshotId === snapshotId);
    const snapshot: TicketWalkthroughSnapshot = {
      kind: "design",
      threadId,
      snapshotId,
      ...(picture?.source && { number: picture.source.number, previewVersionId: picture.id }),
    };
    return { snapshots: [snapshot], gaps: [] };
  });

  /** Only what the submitted run saved. An earlier page can show unfinished work. */
  const readSnapshots = Effect.fn("TicketWalkthrough.readSnapshots")(
    function* (threadId: ThreadId, throughRunId: RunId, previews: boolean) {
      const { runs } = yield* threads.getThreadRecords(threadId, ["runs"]);
      const submitted = runs.find((run) => run.id === throughRunId);
      if (!submitted)
        return {
          failed: false,
          snapshots: [],
          gaps: ["The submitted run is no longer available."],
        };
      const saved = yield* versions.list({ threadId, includeDesign: true });
      const design = yield* designOf(
        threadId,
        runs.filter((run) => run.ordinal <= submitted.ordinal),
        saved.versions,
      );
      const pages = previews
        ? saved.versions.filter((version) => !version.source && version.runId === throughRunId)
        : [];
      return {
        failed: false,
        snapshots: [
          ...design.snapshots,
          ...pages
            .slice(0, MAX_PREVIEWS)
            .map(({ id, version, route }): TicketWalkthroughSnapshot => ({
              kind: "preview",
              threadId,
              previewVersionId: id,
              version,
              route,
            })),
        ],
        gaps: [
          ...design.gaps,
          ...(pages.length > MAX_PREVIEWS
            ? [`${count(pages.length - MAX_PREVIEWS, "Preview version")} left out.`]
            : []),
        ],
      };
    },
    Effect.orElseSucceed(() => ({
      snapshots: [],
      gaps: [
        "Designs and Preview versions could not be read. Open the walkthrough again to retry.",
      ],
      failed: true,
    })),
  );

  const readTask = Effect.fn("TicketWalkthrough.readTask")(function* (
    board: TicketState,
    ticket: TicketRecord,
    lead: Pick<OrchestrationV2ThreadShell, "id" | "lineage">,
    cwd: string,
    limit: Limits,
  ) {
    const { files, gaps } = yield* readFiles(ticket, cwd, limit);
    const child = ticket.childThreadId
      ? yield* threads.getThreadShell(ticket.childThreadId).pipe(Effect.mapError(unreadable))
      : null;
    const owned =
      child &&
      child.deletedAt === null &&
      ownsChild(board, ticket, child) &&
      child.lineage.rootThreadId === lead.lineage.rootThreadId;
    const visuals =
      owned && ticket.submittedRunId
        ? yield* readSnapshots(child.id, ticket.submittedRunId, true)
        : {
            failed: false,
            snapshots: [],
            gaps: [
              "The worker's thread is unavailable, so its designs and Previews are not linked.",
            ],
          };
    const paths = new Set(files.map(({ path }) => path));
    const sharing = board.tickets.flatMap(({ id, verification }) =>
      id !== ticket.id && verification?.files.some((path) => paths.has(path)) ? [id] : [],
    );
    const receipt = ticket.verification;
    const checks = receipt?.checks ?? [];
    const version = board.spec?.version;
    const task = {
      ticketId: ticket.id,
      title: ticket.title,
      ...(ticket.summary && { summary: clip(ticket.summary, limit.noteChars) }),
      ...(ticket.evidence && { evidence: clip(ticket.evidence, limit.noteChars) }),
      ...(receipt && { headSha: receipt.headSha }),
      ...(ticket.reviewBaseSha && { baseSha: ticket.reviewBaseSha }),
      checks: checks.slice(0, limit.checks).map((check) => ({
        ...check,
        command: clip(check.command, 500),
        outputTail: check.outputTail.slice(-limit.outputChars),
      })),
      ...(receipt?.waiverReason && { waiverReason: clip(receipt.waiverReason, limit.noteChars) }),
      ...(receipt?.review?.verdict === "pass" && { reviewThreadId: receipt.review.threadId }),
      files,
      snapshots: visuals.snapshots,
      gaps: [
        ...gaps,
        ...(sharing.length
          ? [
              `${clip(sharing.join(", "), 200)} changed some of the same files, so the lines shown can include that work.`,
            ]
          : []),
        ...(checks.length > limit.checks
          ? [`${count(checks.length - limit.checks, "check")} left out.`]
          : []),
        ...(ticket.unaffectedAtSpecVersion === version &&
        ticket.verifiedSpecVersion !== undefined &&
        ticket.verifiedSpecVersion !== version
          ? [
              `Verified for Spec v${ticket.verifiedSpecVersion}. The Lead marked it unaffected by v${version}: ${ticket.unaffectedReason ?? "no reason recorded"}`,
            ]
          : []),
        ...visuals.gaps,
      ],
    } satisfies TicketWalkthroughTask;
    return { task, failed: visuals.failed };
  });

  /** `complete` is false when a passing read failure left something out, so it is not worth saving. */
  return Effect.fn("TicketWalkthrough.build")(function* (
    board: TicketState & { readonly spec: NonNullable<TicketState["spec"]> },
    tickets: readonly TicketRecord[],
    ticketId: string | undefined,
    lead: Pick<OrchestrationV2ThreadShell, "id" | "lineage">,
    cwd: string,
  ): Effect.fn.Return<
    { readonly walkthrough: TicketWalkthrough; readonly complete: boolean },
    TicketError
  > {
    const limit = limits(tickets.length);
    const results = yield* Effect.forEach(
      tickets,
      (ticket) => readTask(board, ticket, lead, cwd, limit),
      { concurrency: 4 },
    );
    const tasks = results.map(({ task }) => task);
    const leadDesign = yield* readSnapshots(lead.id, board.runId, false);
    const cancelled = board.tickets.filter(({ status }) => status === "cancelled");
    const { requirementSteps, criterionSteps, skipped, left } = walkthroughSteps(
      board.spec.content,
      tickets,
      tasks,
      board.tickets.filter((ticket) => ticket.status !== "cancelled" && !tickets.includes(ticket)),
    );
    // Beside one task, a requirement without a link most likely belongs to another task.
    const requirements = ticketId
      ? requirementSteps.filter(({ link }) => link !== "none")
      : requirementSteps;
    const unlinked = requirementSteps.length - requirements.length;
    const steps = [...requirements, ...criterionSteps];
    const omissions = [
      ...(unlinked
        ? [
            `${count(unlinked, "Spec requirement has", "Spec requirements have")} no recorded link to ${ticketId}.`,
          ]
        : []),
      ...(skipped
        ? [
            `${count(skipped, "Spec paragraph or code block", "Spec paragraphs or code blocks")} outside its lists not shown as requirements.`,
          ]
        : []),
      ...(left + steps.length > MAX_STEPS
        ? [
            `${count(left + Math.max(0, steps.length - MAX_STEPS), "requirement or criterion", "requirements and criteria")} left out.`,
          ]
        : []),
      ...(cancelled.length && !ticketId
        ? [`${count(cancelled.length, "cancelled task")} left out.`]
        : []),
      ...leadDesign.gaps,
    ];
    const walkthrough: TicketWalkthrough = {
      threadId: board.threadId,
      runId: board.runId,
      ...(ticketId && { ticketId }),
      specVersion: board.spec.version,
      generatedAt: DateTime.formatIso(yield* DateTime.now),
      stale: false,
      steps: steps.slice(0, MAX_STEPS),
      tasks: tasks.map((task) => trimTask(task, limit)),
      snapshots: leadDesign.snapshots,
      omissions,
    };
    return { walkthrough, complete: !leadDesign.failed && !results.some(({ failed }) => failed) };
  });
});
