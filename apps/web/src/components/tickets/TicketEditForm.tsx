import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react";
import { PlusIcon, XIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { flushSync } from "react-dom";
import { create } from "zustand";

import { formatEnvironmentQueryError } from "~/state/query";
import { ticketEnvironment } from "~/state/tickets";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { TicketModelPicker } from "./TicketModelPicker";
import {
  type DetailProps,
  type TaskDraft,
  type TaskValues,
  dependentTickets,
  openTaskDraft,
  planVersionOf,
  rebaseTaskDraft,
  reopenedTickets,
  steerDraftKey,
  taskConflicts,
  taskEdit,
  taskProblems,
} from "./TicketsPanel.logic";
import { TicketModel } from "./TicketSummary";

// Opening another task or the board unmounts the form.
const useDrafts = create<ReadonlyMap<string, TaskDraft>>(() => new Map());

export function setTaskDraft(key: string, draft: TaskDraft | null) {
  useDrafts.setState((current) => {
    const next = new Map(current);
    if (draft) next.set(key, draft);
    else next.delete(key);
    return next;
  }, true);
}

export function useTaskDraft(props: DetailProps) {
  const key = steerDraftKey(props, props.ticket.id);
  return useDrafts((drafts) => drafts.get(key));
}

const fieldLabel = "text-sm font-medium";
const choice =
  "flex min-h-8 cursor-pointer items-center gap-2.5 text-sm pointer-coarse:min-h-10 has-data-disabled:cursor-default has-data-disabled:text-muted-foreground";

function FieldError({ id, children }: { readonly id: string; readonly children: ReactNode }) {
  return (
    <p id={id} className="text-xs text-destructive-foreground">
      {children}
    </p>
  );
}

function LatestChanges({
  draft,
  ticket,
}: Pick<DetailProps, "ticket"> & { readonly draft: TaskDraft }) {
  const gt = useGT();
  const fields = taskConflicts(draft, ticket);
  if (!fields.length) return null;
  const { target } = ticket;
  const latest = {
    title: { label: gt`Title`, value: ticket.title },
    task: { label: gt`Instructions`, value: ticket.task },
    checklist: {
      label: gt`Checklist`,
      value: ticket.checklist.map((item) => item.text).join("\n"),
    },
    dependsOn: { label: gt`Depends on`, value: ticket.dependsOn.join(", ") },
    scope: { label: gt`Files or folders`, value: ticket.scope?.join("\n") },
    mode: { label: gt`Type`, value: ticket.mode === "design" ? gt`Design` : gt`Code` },
    isolation: {
      label: gt`Workspace`,
      value: ticket.isolation === "worktree" ? gt`Worktree` : gt`Shared`,
    },
    target: {
      label: gt`Model`,
      value: target
        ? [
            target.providerInstanceId ?? target.driverKind,
            target.model,
            ...(target.options ?? []).map(({ id, value }) => `${id}=${String(value)}`),
          ]
            .filter(Boolean)
            .join(" · ")
        : gt`Lead's model`,
    },
  };
  return (
    <>
      <p>{gt`Your draft would replace these newer values:`}</p>
      <dl tabIndex={0} className="grid max-h-48 grid-cols-1 gap-1.5 overflow-y-auto">
        {fields.map((field) => (
          <div key={field}>
            <dt className="font-medium">{latest[field].label}</dt>
            <dd className="whitespace-pre-wrap text-muted-foreground wrap-anywhere" dir="auto">
              {latest[field].value || gt`None`}
            </dd>
          </div>
        ))}
      </dl>
    </>
  );
}

export function TicketEditForm({
  taskDraft: stored,
  ...props
}: DetailProps & { readonly taskDraft: TaskDraft }) {
  const { ticket, board, threadRef, projectId } = props;
  const { environmentId, threadId } = threadRef;
  const gt = useGT();
  const resolve = useMessages();
  const id = useId();
  const allowed = useAtomValue(ticketEnvironment.taskEdit.permissionAtom(environmentId));
  const save = useAtomCommand(ticketEnvironment.taskEdit, { reportFailure: false });
  const [checked, setChecked] = useState(false);
  const key = steerDraftKey(props, ticket.id);
  const started = !!ticket.childThreadId;
  const saving = stored.saving ?? false;
  const changed = !saving && stored.planVersion !== planVersionOf(ticket);
  // A form nobody has typed in follows the latest task. Only real edits can conflict.
  const draft = changed && !taskEdit(stored, started) ? openTaskDraft(ticket) : stored;
  const conflict = changed && draft === stored;
  const { values } = draft;
  const edit = taskEdit(draft, started);
  const problems = taskProblems(values);
  const invalid = checked ? problems : null;
  const readOnly = saving || !allowed;
  const reopened = edit ? reopenedTickets(board.tickets, ticket, edit) : [];
  const dependents = dependentTickets(board.tickets, ticket.id);
  const others = board.tickets.filter(
    (other) =>
      other.id !== ticket.id &&
      (other.status !== "cancelled" || values.dependsOn.includes(other.id)),
  );

  function change(patch: Partial<TaskValues>) {
    setTaskDraft(key, {
      planVersion: draft.planVersion,
      base: draft.base,
      values: { ...values, ...patch },
    });
  }

  function close(form: HTMLFormElement | null) {
    const detail = form?.closest("[data-task-detail]");
    const active = form?.ownerDocument.activeElement;
    const returnFocus = !active || active === active.ownerDocument.body || form?.contains(active);
    flushSync(() => setTaskDraft(key, null));
    if (returnFocus) detail?.querySelector<HTMLElement>("[data-edit-task]")?.focus();
  }

  async function submit(form: HTMLFormElement) {
    if (readOnly || conflict || !edit) return;
    if (Object.values(problems).some(Boolean)) {
      flushSync(() => setChecked(true));
      form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    const { planVersion, base } = draft;
    setTaskDraft(key, { planVersion, base, values, saving: true });
    const result = await save({
      environmentId,
      input: { threadId, ticketId: ticket.id, planVersion, edit },
    });
    if (result._tag === "Failure") {
      const error = formatEnvironmentQueryError(result.cause, resolve);
      setTaskDraft(key, { planVersion, base, values, error });
      return;
    }
    toastManager.add({ type: "success", title: gt`Task saved` });
    close(form);
  }

  return (
    <form
      noValidate
      aria-labelledby={`${id}-heading`}
      aria-busy={saving}
      className="flex min-h-60 min-w-0 flex-1 flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(event.currentTarget);
      }}
    >
      <div className="grid min-h-0 min-w-0 flex-1 grid-cols-1 content-start gap-4 overflow-y-auto pe-3 scrollbar-gutter-stable">
        <h3 id={`${id}-heading`} className="font-semibold">
          {gt`Edit task`}
        </h3>
        {conflict && (
          <div className="grid grid-cols-1 gap-2 rounded-lg border border-warning/40 bg-warning/5 p-3 text-xs">
            <p role="alert">
              {gt`This task changed while you were editing. Your draft is kept. Apply it to the latest version, then save.`}
            </p>
            <LatestChanges draft={draft} ticket={ticket} />
            <div>
              <Button
                size="compact"
                variant="outline"
                disabled={!allowed}
                onClick={({ currentTarget }) => {
                  const { form } = currentTarget;
                  flushSync(() => setTaskDraft(key, rebaseTaskDraft(draft, ticket)));
                  form?.querySelector<HTMLElement>('[name="title"]')?.focus();
                }}
              >
                {gt`Apply my draft to the latest version`}
              </Button>
            </div>
          </div>
        )}
        <div className="grid grid-cols-1 gap-1.5">
          <Label htmlFor={`${id}-title`}>{gt`Title`}</Label>
          <Input
            id={`${id}-title`}
            name="title"
            required
            maxLength={256}
            autoComplete="off"
            readOnly={readOnly}
            value={values.title}
            aria-invalid={invalid?.title || undefined}
            aria-describedby={invalid?.title ? `${id}-title-error` : undefined}
            onChange={(event) => change({ title: event.target.value })}
          />
          {invalid?.title && <FieldError id={`${id}-title-error`}>{gt`Enter a title.`}</FieldError>}
        </div>
        <div className="grid grid-cols-1 gap-1.5">
          <Label htmlFor={`${id}-task`}>{gt`Instructions`}</Label>
          <Textarea
            id={`${id}-task`}
            name="task"
            rows={4}
            required
            maxLength={16000}
            readOnly={readOnly}
            value={values.task}
            aria-invalid={invalid?.task || undefined}
            aria-describedby={invalid?.task ? `${id}-task-error` : undefined}
            onChange={(event) => change({ task: event.target.value })}
          />
          {invalid?.task && (
            <FieldError id={`${id}-task-error`}>{gt`Enter instructions for the agent.`}</FieldError>
          )}
        </div>
        <fieldset className="min-w-0">
          <legend className={fieldLabel}>{gt`Checklist`}</legend>
          <ul className="mt-1.5 grid min-w-0 grid-cols-1 gap-1.5">
            {values.checklist.map((item, index) => (
              <li key={item.key} className="flex min-w-0 items-start gap-1.5">
                <Textarea
                  className="min-w-0 flex-1"
                  name="checklist"
                  rows={1}
                  maxLength={1000}
                  readOnly={readOnly}
                  value={item.text}
                  aria-label={gt`Checklist item ${{ number: index + 1 }}`}
                  aria-invalid={(invalid?.checklist && index === 0) || undefined}
                  aria-describedby={invalid?.checklist ? `${id}-checklist-error` : undefined}
                  onChange={(event) =>
                    change({
                      checklist: values.checklist.map((other) =>
                        other.key === item.key ? { ...other, text: event.target.value } : other,
                      ),
                    })
                  }
                />
                <Button
                  size="icon"
                  variant="ghost-muted"
                  aria-label={gt`Remove checklist item ${{ number: index + 1 }}`}
                  disabled={readOnly || values.checklist.length === 1}
                  onClick={({ currentTarget }) => {
                    const group = currentTarget.closest("fieldset");
                    flushSync(() =>
                      change({
                        checklist: values.checklist.filter((other) => other.key !== item.key),
                      }),
                    );
                    const buttons =
                      group?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [];
                    buttons[Math.min(index, buttons.length - 1)]?.focus();
                  }}
                >
                  <XIcon aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
          {invalid?.checklist && (
            <FieldError id={`${id}-checklist-error`}>
              {gt`Add at least one checklist item.`}
            </FieldError>
          )}
          <Button
            size="compact"
            variant="outline"
            className="mt-1.5"
            disabled={readOnly || values.checklist.length >= 32}
            onClick={({ currentTarget }) => {
              const group = currentTarget.closest("fieldset");
              const next = Math.max(-1, ...values.checklist.map((item) => item.key)) + 1;
              flushSync(() =>
                change({ checklist: [...values.checklist, { key: next, text: "" }] }),
              );
              group?.querySelector<HTMLElement>("li:last-child textarea")?.focus();
            }}
          >
            <PlusIcon aria-hidden="true" />
            {gt`Add item`}
          </Button>
        </fieldset>
        {others.length > 0 && (
          <fieldset className="min-w-0">
            <legend className={fieldLabel}>{gt`Depends on`}</legend>
            <div className="mt-1 grid max-h-48 grid-cols-1 overflow-y-auto">
              {others.map((other) => {
                const selected = values.dependsOn.includes(other.id);
                const circular = dependents.includes(other);
                return (
                  <label key={other.id} className={choice}>
                    <Checkbox
                      checked={selected}
                      readOnly={readOnly}
                      disabled={!selected && (circular || values.dependsOn.length >= 24)}
                      onCheckedChange={(next) =>
                        change({
                          dependsOn: next
                            ? [...values.dependsOn, other.id]
                            : values.dependsOn.filter((dependency) => dependency !== other.id),
                        })
                      }
                    />
                    <span className="min-w-0 py-1 wrap-anywhere">
                      <span className="font-mono">{other.id}</span> <bdi>{other.title}</bdi>
                      {circular && (
                        <span className="text-xs"> · {gt`Already depends on this task`}</span>
                      )}
                      {other.status === "cancelled" && (
                        <span className="text-xs"> · {gt`Cancelled`}</span>
                      )}
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>
        )}
        <div className="grid grid-cols-1 gap-1.5">
          <Label htmlFor={`${id}-scope`}>{gt`Files or folders (optional)`}</Label>
          <Textarea
            id={`${id}-scope`}
            name="scope"
            rows={2}
            dir="ltr"
            autoCapitalize="none"
            spellCheck={false}
            readOnly={readOnly}
            value={values.scope}
            aria-invalid={invalid?.scope || undefined}
            aria-describedby={
              invalid?.scope ? `${id}-scope-hint ${id}-scope-error` : `${id}-scope-hint`
            }
            onChange={(event) => change({ scope: event.target.value })}
          />
          <p id={`${id}-scope-hint`} className="text-xs text-muted-foreground">
            {gt`One path per line, relative to the repository. Tasks that share files are flagged.`}
          </p>
          {invalid?.scope && (
            <FieldError id={`${id}-scope-error`}>
              {gt`Use up to 24 paths inside the repository, without “..” or wildcards.`}
            </FieldError>
          )}
        </div>
        {started ? (
          <div className="grid grid-cols-1 gap-2">
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-1.5">
              <dt className="text-muted-foreground">{gt`Type`}</dt>
              <dd>{ticket.mode === "design" ? gt`Design` : gt`Code`}</dd>
              <dt className="text-muted-foreground">{gt`Workspace`}</dt>
              <dd>{ticket.isolation === "worktree" ? gt`Worktree` : gt`Shared`}</dd>
              <dt className="text-muted-foreground">{gt`Model`}</dt>
              <dd className="flex min-w-0">
                <TicketModel threadRef={threadRef} ticket={ticket} />
              </dd>
            </dl>
            <p className="text-xs text-muted-foreground">
              {gt`These can't change because the agent has already started.`}
            </p>
          </div>
        ) : (
          <>
            <fieldset className="min-w-0">
              <legend id={`${id}-mode`} className={fieldLabel}>{gt`Type`}</legend>
              <RadioGroup
                name="mode"
                aria-labelledby={`${id}-mode`}
                className="mt-1"
                readOnly={readOnly}
                value={values.mode}
                onValueChange={(value) => change({ mode: value === "design" ? "design" : "code" })}
              >
                <div className="flex flex-wrap gap-x-5">
                  <label className={choice}>
                    <Radio value="code" />
                    {gt`Code`}
                  </label>
                  <label className={choice}>
                    <Radio value="design" />
                    {gt`Design`}
                  </label>
                </div>
              </RadioGroup>
            </fieldset>
            <fieldset className="min-w-0">
              <legend id={`${id}-isolation`} className={fieldLabel}>{gt`Workspace`}</legend>
              <RadioGroup
                name="isolation"
                aria-labelledby={`${id}-isolation`}
                className="mt-1"
                readOnly={readOnly}
                value={values.isolation}
                onValueChange={(value) =>
                  change({ isolation: value === "shared" ? "shared" : "worktree" })
                }
              >
                <div className="grid grid-cols-1">
                  <label className={choice}>
                    <Radio value="worktree" />
                    {gt`Worktree: its own copy of the project`}
                  </label>
                  <label className={choice}>
                    <Radio value="shared" />
                    {gt`Shared: the Lead's checkout`}
                  </label>
                </div>
              </RadioGroup>
            </fieldset>
            <div role="group" aria-labelledby={`${id}-model`} className="grid grid-cols-1 gap-1.5">
              <span id={`${id}-model`} className={fieldLabel}>{gt`Model`}</span>
              <TicketModelPicker
                threadRef={threadRef}
                projectId={projectId}
                target={values.target}
                disabled={readOnly}
                onPick={(target) => change({ target })}
              />
            </div>
          </>
        )}
      </div>
      <div className="grid shrink-0 grid-cols-1 gap-2 border-t pt-3">
        <p
          id={`${id}-reopened`}
          role="status"
          className="text-xs text-warning-foreground empty:hidden"
        >
          {reopened.length > 0 &&
            gt`Saving sends finished work back to the agent to redo: ${{ tickets: reopened.map((other) => other.id).join(", ") }}`}
        </p>
        {draft.error && (
          <p role="alert" className="text-xs text-destructive-foreground">
            {draft.error}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            variant="ghost"
            size="compact"
            disabled={saving}
            onClick={({ currentTarget }) => close(currentTarget.form)}
          >
            {edit ? gt`Discard draft` : gt`Close`}
          </Button>
          <Button
            type="submit"
            size="compact"
            disabled={!allowed || conflict || !edit}
            aria-disabled={saving || undefined}
            aria-describedby={`${id}-reopened`}
          >
            {saving ? gt`Saving…` : gt`Save task`}
          </Button>
        </div>
      </div>
    </form>
  );
}
