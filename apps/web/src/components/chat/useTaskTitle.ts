import {
  idWithoutCorrections,
  taskName,
  taskNumbers,
  type NamedTask,
  type TaskName,
} from "@t3tools/contracts";
import { useGT, plural, part } from "gt-react";

/** The words for a task's name, everywhere one is shown. */
export function useTaskTitle() {
  const gt = useGT();
  function title(name: TaskName) {
    if (name.kind === "original") return name.subject;
    const lead =
      name.origin === null
        ? name.kind === "fix"
          ? gt`Correction`
          : gt`Verification`
        : name.kind === "verification"
          ? gt`Verify ${{ task: name.origin }}`
          : name.findings > 0
            ? gt`${plural(
                { count: name.findings },
                {
                  one: part`Fix ${{ count: name.findings }} finding in ${{ task: name.origin }}`,
                  other: part`Fix ${{ count: name.findings }} findings in ${{ task: name.origin }}`,
                },
              )}`
            : gt`Fix ${{ task: name.origin }}`;
    return name.subject ? gt`${{ title: lead }}: ${{ subject: name.subject }}` : lead;
  }
  /** For a task whose plan is not here: never a chain of correction suffixes. */
  function fromId(taskId: string) {
    const { base, corrected } = idWithoutCorrections(taskId);
    return corrected ? gt`${{ task: base }} (correction)` : base;
  }
  /** Its number and title, such as "1.a · Fix 2 findings in 1". */
  function label(tasks: readonly NamedTask[], taskId: string) {
    const name = taskName(tasks, taskId, taskNumbers(tasks));
    if (!name) return fromId(taskId);
    return [name.number, title(name)].filter(Boolean).join(" · ");
  }
  /** What a summary item from the server calls its task; its id only from an older server. */
  function summary(item: {
    readonly taskId: string;
    readonly taskNumber?: string | undefined;
    readonly taskTitle?: string | undefined;
  }) {
    if (item.taskNumber === undefined) return fromId(item.taskId);
    return [item.taskNumber, item.taskTitle].filter(Boolean).join(" · ");
  }
  return { title, label, fromId, summary };
}
