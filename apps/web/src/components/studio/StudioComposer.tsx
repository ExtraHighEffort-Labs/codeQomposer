import { useAtomValue } from "@effect/atom-react";
import { composerRequiresModifier } from "@t3tools/client-runtime/composer-shortcut-context";
import { isShareableNote } from "@t3tools/client-runtime/state/role-cards";
import {
  HANDOFF_NOTE_LIMIT,
  isArtifactNote,
  noteReferenceLabel,
  referenceNotes,
} from "@t3tools/client-runtime/state/role-handoffs";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
  type EnvironmentId,
  hasKnowledgeMapping,
  type KnowledgeNote,
  type ProjectId,
  type ProjectRole,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  resolveStudioRecipient,
  type StudioSendInput,
  studioMentionName,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { ArrowUpIcon, AtSignIcon, FileTextIcon, LinkIcon, XIcon } from "lucide-react";
import {
  type KeyboardEvent,
  type RefObject,
  type SyntheticEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

import { useClientSettings } from "~/hooks/useSettings";
import { useHasSoftwareKeyboard } from "~/hooks/useSoftwareKeyboardOpen";
import { cn } from "~/lib/utils";
import { useFeatures } from "~/state/features";
import { knowledgeEnvironment } from "~/state/knowledge";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { ComposerCommandMenuLayer } from "../chat/ComposerCommandMenuLayer";
import { useNoteOptions } from "../chat/KnowledgeComposer";
import { runtimeModeConfig } from "../chat/runtimeModeConfig";
import { RoleAvatar } from "../roles/RoleIdentity";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Textarea } from "../ui/textarea";
import {
  editStudioDraft,
  readStudioDraft,
  sendStudioDraft,
  studioDraftKey,
  useStudioDraft,
} from "./studioComposerDraft";
import "./StudioComposer.css";

export interface StudioComposerProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly roles: readonly ProjectRole[];
  readonly projectTitle: string;
  readonly host?: string | undefined;
  readonly branch?: string | undefined;
  readonly disabled: boolean;
  /** Addresses a role or attaches a note, once for each object. */
  readonly prefill?:
    | { readonly key: number; readonly role?: ProjectRole; readonly note?: KnowledgeNote }
    | undefined;
  /**
   * False keeps the draft. The same draft sent again carries the same `requestId`. The caller shows
   * why it failed. This composer only says so once it has mounted again.
   */
  readonly onSend: (input: StudioSendInput) => Promise<boolean>;
}

// The room holds its last prefill for as long as it is open, and this composer can mount again.
const appliedPrefills = new WeakSet<object>();

/** The `@` name the caret is in. A name can hold spaces, so the menu closes once nothing matches. */
function openMention(text: string, caret: number | null) {
  if (caret === null) return null;
  const query = /(?:^|[^\p{Script=Latin}\p{N}_])@((?:[^\s@][^@\n]{0,63})?)$/u.exec(
    text.slice(0, caret),
  )?.[1];
  return query === undefined ? null : { start: caret - query.length - 1, end: caret, query };
}

function mentionOptions(roles: readonly ProjectRole[], query: string) {
  const term = query.toLowerCase();
  const options = roles.filter(
    (role) =>
      !role.archived &&
      (role.name.toLowerCase().includes(term) || role.slug.toLowerCase().startsWith(term)),
  );
  const [only] = options;
  // A finished name leaves Enter free to send.
  return only && options.length === 1 && studioMentionName(roles, only).toLowerCase() === term
    ? []
    : options;
}

/** Moves a message to `role`, replacing whoever it was addressed to. */
function addressTo(roles: readonly ProjectRole[], text: string, role: ProjectRole) {
  const sent = resolveStudioRecipient(roles, text);
  const body = "role" in sent ? sent.text : sent.error === "empty" ? "" : text.trimStart();
  return `@${studioMentionName(roles, role)} ${body}`;
}

function attach(notes: readonly KnowledgeNote[], note: KnowledgeNote) {
  return notes.length >= HANDOFF_NOTE_LIMIT ||
    !isShareableNote(note) ||
    notes.some(({ id }) => id === note.id)
    ? notes
    : [...notes, note];
}

/** Writes to the whole team. An `@` mention picks who answers. Without one the lead does. */
export function StudioComposer(props: StudioComposerProps) {
  const draftKey = studioDraftKey(props.environmentId, props.projectId);
  return <Composer key={draftKey} draftKey={draftKey} {...props} />;
}

function Composer({
  draftKey,
  environmentId,
  projectId,
  roles,
  projectTitle,
  host,
  branch,
  disabled,
  prefill,
  onSend,
}: StudioComposerProps & { readonly draftKey: string }) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const sendShortcut = useClientSettings((settings) => settings.sendShortcut);
  const hasSoftwareKeyboard = useHasSoftwareKeyboard();
  const draft = useStudioDraft(draftKey);
  const sending = draft.sending === true;
  const [composer] = useState(() => ({}));
  const failed = draft.failedIn !== undefined && draft.failedIn !== composer;
  const [caret, setCaret] = useState<number | null>(null);
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [pill, setPill] = useState<HTMLDivElement | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes the room's request into the shared draft store and focuses the field, once a send in flight lets go of the draft
  useEffect(() => {
    if (!prefill || sending || appliedPrefills.has(prefill)) return;
    appliedPrefills.add(prefill);
    const { role, note } = prefill;
    const { text, notes } = readStudioDraft(draftKey);
    editStudioDraft(draftKey, {
      text: role?.projectId === projectId ? addressTo(roles, text, role) : text,
      notes: note ? attach(notes, note) : notes,
    });
    // Setting the new value leaves the caret at its end.
    field.current?.focus();
  }, [prefill, sending, draftKey, projectId, roles]);

  const mention = disabled || sending ? null : openMention(draft.text, caret);
  const options =
    mention && mention.start !== dismissedAt ? mentionOptions(roles, mention.query) : [];
  const active = options.find((role) => role.id === highlighted) ?? options[0];
  const menuId = `${id}-roles`;
  const optionId = (role: ProjectRole) => `${id}-role-${role.id}`;

  const permission = (role: ProjectRole) =>
    role.permissionMode === "read-only"
      ? gt({ context: "permission mode, agent cannot change files" })`Read-only`
      : m(runtimeModeConfig[role.permissionMode].label);

  // A body stands in for one not written yet, so a bare mention already shows who it reaches.
  const target = resolveStudioRecipient(roles, `${draft.text}\n.`);
  const recipient = "role" in target ? target.role : null;
  const tooLong = draft.text.trim().length > PROVIDER_SEND_TURN_MAX_INPUT_CHARS;
  const canSend =
    !disabled && !sending && !tooLong && "role" in resolveStudioRecipient(roles, draft.text);

  const problem = () => {
    if (tooLong) return gt`This message is too long to send.`;
    if ("role" in target) return null;
    switch (target.error) {
      case "unknown":
        return gt`No teammate has that name. Type @ to choose one.`;
      case "ambiguous":
        return gt`Two teammates share that name. Type @ to choose one.`;
      case "multiple":
        return gt`Mention one teammate at a time.`;
      default:
        return gt`No active teammate can take this. Type @ to choose one.`;
    }
  };
  const warning = options.length > 0 ? null : problem();

  const edit = (text: string, position: number | null) => {
    editStudioDraft(draftKey, { text });
    setCaret(position);
    if (openMention(text, position)?.start !== dismissedAt) setDismissedAt(null);
  };
  const write = (text: string, position: number) => {
    flushSync(() => edit(text, position));
    field.current?.focus();
    field.current?.setSelectionRange(position, position);
  };
  const pick = (role: ProjectRole) => {
    if (!mention) return;
    const before = `${draft.text.slice(0, mention.start)}@${studioMentionName(roles, role)} `;
    write(before + draft.text.slice(mention.end).replace(/^ /, ""), before.length);
  };
  const startMention = () => {
    const input = field.current;
    if (!input) return;
    setDismissedAt(null);
    setHighlighted(null);
    const before = draft.text.slice(0, input.selectionStart);
    if (openMention(before, before.length)?.query === "") return write(draft.text, before.length);
    const after = draft.text.slice(input.selectionEnd);
    const start = `${before}${/[^\s(]$/.test(before) ? " " : ""}@`;
    write(start + (/^\S/.test(after) ? " " : "") + after, start.length);
  };

  const send = () => {
    if (!canSend) return;
    if (!hasSoftwareKeyboard) field.current?.focus();
    void sendStudioDraft(draftKey, { projectId, composer, onSend });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const { key, nativeEvent } = event;
    // Safari ends the composition before the Enter that confirmed it, and marks that key 229.
    if (nativeEvent.isComposing || nativeEvent.keyCode === 229) return;
    if (active && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      const step = key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : 0;
      if (step !== 0) {
        event.preventDefault();
        const next = options.indexOf(active) + step;
        setHighlighted(options.at(next % options.length)?.id ?? null);
        return;
      }
      if (key === "Enter" || key === "Tab") {
        event.preventDefault();
        pick(active);
        return;
      }
      if (key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setDismissedAt(mention?.start ?? null);
        return;
      }
    }
    if (key !== "Enter" || event.shiftKey || event.altKey) return;
    const modified = event.metaKey || event.ctrlKey;
    // A software keyboard's Enter has no physical key behind it and starts a new line.
    if (!modified && hasSoftwareKeyboard && nativeEvent.code === "") return;
    if (!modified && composerRequiresModifier(sendShortcut, draft.text)) return;
    event.preventDefault();
    if (!event.repeat) send();
  };

  const followCaret = ({ currentTarget: input }: SyntheticEvent<HTMLTextAreaElement>) =>
    setCaret(input.selectionStart === input.selectionEnd ? input.selectionEnd : null);

  return (
    <form
      className="@container flex w-full min-w-0 flex-col gap-1.5"
      aria-busy={sending}
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <div ref={setPill} data-studio-composer="">
        {draft.notes.length > 0 && (
          <ul role="list" aria-label={gt`References`} className="flex min-w-0 flex-wrap gap-1 px-1">
            {draft.notes.map((note) => {
              const label = noteReferenceLabel(note, draft.notes);
              return (
                <li key={note.id} className="flex min-w-0 max-w-full items-center">
                  <Badge variant="chip" size="chip" title={note.title || note.id}>
                    <FileTextIcon aria-hidden />
                    <span dir="auto" className="min-w-0 max-w-48 truncate">
                      {isArtifactNote(note) ? `[[${label}]]` : label}
                    </span>
                  </Badge>
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    disabled={disabled || sending}
                    aria-label={gt`Remove ${{ title: note.title || label }}`}
                    onClick={() => {
                      editStudioDraft(draftKey, {
                        notes: draft.notes.filter((other) => other.id !== note.id),
                      });
                      field.current?.focus();
                    }}
                  >
                    <XIcon aria-hidden />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
        <div className="flex min-w-0 items-end gap-1 text-base sm:text-sm">
          <SharedTooltipTrigger
            label={gt`Mention a teammate`}
            render={
              <Button
                size="icon-sm-pill"
                variant="ghost-muted"
                disabled={disabled || sending}
                aria-label={gt`Mention a teammate`}
                onClick={startMention}
              />
            }
          >
            <AtSignIcon aria-hidden />
          </SharedTooltipTrigger>
          <div className="flex min-w-0 flex-1">
            <Textarea
              ref={field}
              unstyled
              size="sm"
              rows={1}
              className="flex min-w-0 flex-1"
              aria-label={gt`Message the team`}
              aria-describedby={`${id}-recipient`}
              aria-autocomplete="list"
              aria-haspopup="listbox"
              aria-controls={active ? menuId : undefined}
              aria-activedescendant={active ? optionId(active) : undefined}
              placeholder={gt`Message the team…`}
              autoComplete="off"
              enterKeyHint={hasSoftwareKeyboard ? "enter" : "send"}
              disabled={disabled}
              readOnly={sending}
              value={draft.text}
              onChange={(event) => {
                setHighlighted(null);
                edit(event.currentTarget.value, event.currentTarget.selectionEnd);
              }}
              onSelect={followCaret}
              onBlur={() => setCaret(null)}
              onKeyDown={onKeyDown}
            />
          </div>
          <ReferencePicker
            environmentId={environmentId}
            projectId={projectId}
            selected={draft.notes}
            disabled={disabled || sending}
            finalFocus={hasSoftwareKeyboard ? true : field}
            onNote={(note) => editStudioDraft(draftKey, { notes: attach(draft.notes, note) })}
          />
          <SharedTooltipTrigger
            label={recipient ? gt`Send to ${{ role: recipient.name }}` : gt`Send`}
            render={
              <Button
                type="submit"
                size="icon-sm-pill"
                variant="you"
                disabled={!canSend}
                aria-label={recipient ? gt`Send to ${{ role: recipient.name }}` : gt`Send`}
              />
            }
          >
            <ArrowUpIcon aria-hidden />
          </SharedTooltipTrigger>
        </div>
      </div>

      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-0.5 px-3 text-xs text-secondary-label">
        <p
          id={`${id}-recipient`}
          role="status"
          className="flex min-w-0 max-w-full items-center gap-1.5"
        >
          {sending ? (
            gt`Sending…`
          ) : failed ? (
            <span className="text-destructive-foreground">
              {gt`Not sent. Your message is still here, so you can try again.`}
            </span>
          ) : warning ? (
            <span className="text-foreground">{warning}</span>
          ) : (
            recipient && (
              <>
                <RoleAvatar role={recipient} size="xs" />
                <span dir="auto" className="min-w-0 truncate">
                  {gt`To ${{ role: recipient.name }}`}
                </span>
                <span className="shrink-0">· {permission(recipient)}</span>
              </>
            )
          )}
        </p>
        <p className="flex min-w-0 max-w-full items-center gap-1.5">
          <span dir="auto" className="min-w-0 truncate">
            {projectTitle}
          </span>
          {host && (
            <span className="min-w-0 truncate">
              · <bdi>{host}</bdi>
            </span>
          )}
          {branch && (
            <span className="min-w-0 truncate">
              · <bdi dir="ltr">{branch}</bdi>
            </span>
          )}
        </p>
      </div>

      {active && (
        <ComposerCommandMenuLayer anchor={pill}>
          <div
            id={menuId}
            role="listbox"
            aria-label={gt`Teammates`}
            className="min-h-0 overflow-y-auto overscroll-contain rounded-xl border bg-popover p-1 text-sm text-popover-foreground shadow-lg"
            // Keeps focus, and a phone's keyboard, in the field.
            onMouseDown={(event) => event.preventDefault()}
          >
            {options.map((role) => (
              <div
                key={role.id}
                ref={
                  role === active
                    ? (option) => option?.scrollIntoView({ block: "nearest" })
                    : undefined
                }
                id={optionId(role)}
                role="option"
                tabIndex={-1}
                aria-selected={role === active}
                className={cn(
                  "flex min-h-9 cursor-pointer items-center gap-2 rounded-lg px-2 hover:bg-accent pointer-coarse:min-h-11",
                  role === active && "bg-accent",
                )}
                onClick={() => pick(role)}
              >
                <RoleAvatar role={role} size="sm" />
                <span dir="auto" className="min-w-0 truncate font-medium">
                  {role.name}
                </span>
                {studioMentionName(roles, role) !== role.name && (
                  <span dir="ltr" className="min-w-0 truncate text-xs text-secondary-label">
                    @{role.slug}
                  </span>
                )}
                <span className="ms-auto shrink-0 text-xs text-secondary-label">
                  {permission(role)}
                </span>
              </div>
            ))}
          </div>
        </ComposerCommandMenuLayer>
      )}
    </form>
  );
}

/** Searches this project's Knowledge. Absent until the project has a note to send. */
function ReferencePicker({
  environmentId,
  projectId,
  selected,
  disabled,
  finalFocus,
  onNote,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly selected: readonly KnowledgeNote[];
  readonly disabled: boolean;
  readonly finalFocus: true | RefObject<HTMLTextAreaElement | null>;
  readonly onNote: (note: KnowledgeNote) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const { knowledge } = useFeatures(environmentId);
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const readFiles = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const readThreads = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const enabled =
    knowledge &&
    readFiles &&
    readThreads &&
    settings !== null &&
    hasKnowledgeMapping(settings, projectId);
  const state = useEnvironmentQuery(
    enabled ? knowledgeEnvironment.state({ environmentId, input: { projectId } }) : null,
  ).data;
  const notes = enabled && state?.connected ? state.notes : [];
  const picked = new Set(selected.map((note) => note.id));
  const options = referenceNotes(
    useNoteOptions(
      enabled ? { environmentId, projectId } : null,
      referenceNotes(notes.filter((note) => !picked.has(note.id))),
      selected,
      open ? search : null,
    ),
  ).slice(0, 30);
  if (referenceNotes(notes).length === 0) return null;
  const change = (next: boolean) => {
    setOpen(next);
    setSearch("");
  };
  const pick = (note: KnowledgeNote) => {
    change(false);
    onNote(note);
  };
  return (
    <Popover open={open} onOpenChange={change}>
      <PopoverTrigger
        disabled={disabled || selected.length >= HANDOFF_NOTE_LIMIT}
        aria-label={gt`Reference a note`}
        render={<Button size="sm-pill" variant="ghost-muted" />}
      >
        <LinkIcon aria-hidden />
        <span className="hidden @md:inline">{gt`Reference`}</span>
      </PopoverTrigger>
      <PopoverPopup
        side="top"
        align="end"
        width="md"
        padding="compact"
        aria-label={gt`Reference a note`}
        finalFocus={finalFocus}
      >
        <Input
          size="compact"
          autoFocus
          aria-label={gt`Search knowledge notes`}
          placeholder={gt`Search notes…`}
          value={search}
          onChange={(event) => setSearch(event.currentTarget.value)}
          onKeyDown={(event) => {
            const { isComposing, keyCode } = event.nativeEvent;
            if (event.key !== "Enter" || isComposing || keyCode === 229) return;
            event.preventDefault();
            if (options[0]) pick(options[0]);
          }}
        />
        <div className="mt-1 max-h-64 overflow-y-auto">
          {options.length === 0 && (
            <p role="status" className="p-2 text-xs text-secondary-label">
              {gt`No matching notes`}
            </p>
          )}
          {options.map((note) => (
            <button
              key={note.id}
              type="button"
              className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-start text-xs hover:bg-accent focus-visible:bg-accent pointer-coarse:min-h-11"
              onClick={() => pick(note)}
            >
              <FileTextIcon aria-hidden className="size-3.5 shrink-0 text-secondary-label" />
              <span dir="auto" className="min-w-0 truncate">
                {note.title || noteReferenceLabel(note)}
              </span>
            </button>
          ))}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
