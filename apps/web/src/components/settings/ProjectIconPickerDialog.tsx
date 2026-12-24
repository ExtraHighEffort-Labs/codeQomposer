import { deriveProjectIdentity } from "../../projectIdentity";
import { textDirection } from "~/textDirection";
import type { ProjectIconColor, ProjectIconOverride } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import {
  createElement,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";
import {
  filterProjectIconNames,
  firstEmoji,
  isValidProjectMonogram,
  PROJECT_EMOJI_CATEGORIES,
  PROJECT_EMOJIS,
  PROJECT_ICON_CATEGORIES,
  PROJECT_ICON_COLORS,
  projectIconColorClassName,
} from "../../projectIconOptions";
import { cn } from "~/lib/utils";
import { lucideIconByName } from "../../lib/lucideIconByName";
import { ProjectIconGlyph } from "../ProjectFavicon";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { ScrollArea } from "../ui/scroll-area";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

const DEFAULT_ICON = "folder-code";

export interface ProjectIconDraft {
  readonly mode: ProjectIconOverride["kind"];
  readonly iconName: string;
  readonly color: ProjectIconColor;
  readonly letters: string;
  readonly emoji: string;
}

export function initialProjectIconDraft(
  current: ProjectIconOverride | null | undefined,
  name: string,
): ProjectIconDraft {
  const automatic = deriveProjectIdentity(name);
  return {
    mode: current?.kind ?? "lucide",
    iconName: current?.kind === "lucide" ? current.name : DEFAULT_ICON,
    color: current && current.kind !== "emoji" ? current.color : automatic.color,
    letters: current?.kind === "monogram" ? current.text : automatic.monogram,
    emoji: current?.kind === "emoji" ? current.emoji : "💻",
  };
}

/** Null when the monogram letters or the emoji are not valid yet. */
export function projectIconFromDraft(draft: ProjectIconDraft): ProjectIconOverride | null {
  if (draft.mode === "lucide") return { kind: "lucide", name: draft.iconName, color: draft.color };
  if (draft.mode === "emoji") {
    const emoji = firstEmoji(draft.emoji);
    return emoji ? { kind: "emoji", emoji } : null;
  }
  const text = draft.letters.normalize("NFKC").trim().toUpperCase();
  return isValidProjectMonogram(text) ? { kind: "monogram", text, color: draft.color } : null;
}

function PickerIcon({ name }: { name: string }) {
  const icon = lucideIconByName(name);
  return icon ? createElement(icon, { className: "size-5" }) : null;
}

function iconLabel(name: string): string {
  return name
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/** One named group of choices inside a scrolling list. */
function PickerSection({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section aria-label={label} className="mh-set-project-pick">
      <span aria-hidden="true" className="mh-set-project-help">
        {label}
      </span>
      {children}
    </section>
  );
}

function IconGrid({
  names,
  selected,
  colorClassName,
  onSelect,
}: {
  readonly names: ReadonlyArray<string>;
  readonly selected: string;
  readonly colorClassName: string;
  readonly onSelect: (name: string) => void;
}) {
  return (
    <div className="mh-set-project-choices">
      {names.map((name) => (
        <button
          key={name}
          type="button"
          aria-label={iconLabel(name)}
          aria-pressed={selected === name}
          className={cn("mh-set-project-choice", colorClassName)}
          onClick={() => onSelect(name)}
        >
          <PickerIcon name={name} />
        </button>
      ))}
    </div>
  );
}

function LucideIconPane({
  draft,
  savedIcon,
  onDraftChange,
}: {
  readonly draft: ProjectIconDraft;
  readonly savedIcon: string | null;
  readonly onDraftChange: (draft: ProjectIconDraft) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const [query, setQuery] = useState("");
  const matches = filterProjectIconNames(query);
  const grid = {
    selected: draft.iconName,
    colorClassName: projectIconColorClassName(draft.color),
    onSelect: (iconName: string) => onDraftChange({ ...draft, iconName }),
  };
  // A saved or picked icon outside the sections stays visible at the top.
  const current = [...new Set([draft.iconName, savedIcon])].filter(
    (name): name is string => name !== null && !matches.includes(name),
  );

  return (
    <div className="mh-set-project-pick">
      <label htmlFor={id} className="mh-set-project-label">
        <T>Search icons</T>
      </label>
      {/* Native search inputs clear on Escape even during IME composition. */}
      <Input
        id={id}
        type="text"
        role="searchbox"
        value={query}
        placeholder={gt`Such as rocket or database`}
        autoComplete="off"
        onChange={(event) => setQuery(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229)
            return;
          if (!query && !event.repeat) return;
          event.stopPropagation();
          setQuery("");
        }}
      />
      {/* A fixed height keeps the centered dialog still as results change; the wrapper
          sizes it because ScrollArea's own `size-full` beats a height class. */}
      <div className="h-64">
        <ScrollArea scrollFade>
          {query.trim() ? (
            matches.length === 0 ? (
              <p role="status" className="mh-set-project-help">
                <T>No icon has that name. Try a shorter word.</T>
              </p>
            ) : (
              <IconGrid names={matches} {...grid} />
            )
          ) : (
            <div className="mh-set-project-form">
              {current.length > 0 ? (
                <PickerSection label={gt`Current`}>
                  <IconGrid names={current} {...grid} />
                </PickerSection>
              ) : null}
              {PROJECT_ICON_CATEGORIES.map((category) => (
                <PickerSection key={category.icons[0]} label={m(category.label)}>
                  <IconGrid names={category.icons} {...grid} />
                </PickerSection>
              ))}
            </div>
          )}
        </ScrollArea>
      </div>
    </div>
  );
}

function EmojiPane({
  draft,
  pickedEmoji,
  judged,
  fieldRef,
  onDraftChange,
  onPickedEmojiChange,
  onJudge,
  onKeyDown,
}: {
  readonly draft: ProjectIconDraft;
  readonly pickedEmoji: string;
  readonly judged: boolean;
  readonly fieldRef: Ref<HTMLInputElement> | undefined;
  readonly onDraftChange: (draft: ProjectIconDraft) => void;
  readonly onPickedEmojiChange: (emoji: string) => void;
  readonly onJudge: (judged: boolean) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const [customEmoji, setCustomEmoji] = useState(
    PROJECT_EMOJIS.some((option) => option.emoji === draft.emoji) ? "" : draft.emoji,
  );
  const invalid = judged && firstEmoji(draft.emoji) === null;
  return (
    <>
      <div className="h-56">
        <ScrollArea scrollFade>
          <div className="mh-set-project-form">
            {PROJECT_EMOJI_CATEGORIES.map((category) => (
              <PickerSection key={category.emojis[0]?.emoji} label={m(category.label)}>
                <div className="mh-set-project-choices">
                  {category.emojis.map((option) => (
                    <button
                      key={option.emoji}
                      type="button"
                      aria-label={m(option.label)}
                      aria-pressed={draft.emoji === option.emoji}
                      className="mh-set-project-choice text-xl"
                      onClick={() => {
                        setCustomEmoji("");
                        onPickedEmojiChange(option.emoji);
                        onDraftChange({ ...draft, emoji: option.emoji });
                      }}
                    >
                      {option.emoji}
                    </button>
                  ))}
                </div>
              </PickerSection>
            ))}
          </div>
        </ScrollArea>
      </div>
      <div className="mh-set-project-pick">
        <label htmlFor={id} className="mh-set-project-label">
          <T>Another emoji</T>
        </label>
        <Input
          ref={fieldRef}
          id={id}
          value={customEmoji}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? `${id}-note` : undefined}
          placeholder={gt`Paste an emoji`}
          autoComplete="off"
          onChange={(event) => {
            const value = event.currentTarget.value;
            setCustomEmoji(value);
            onJudge(false);
            onDraftChange({
              ...draft,
              emoji: value.trim() ? (firstEmoji(value) ?? value) : pickedEmoji,
            });
          }}
          onBlur={() => onJudge(true)}
          onKeyDown={onKeyDown}
        />
        {invalid ? (
          <p id={`${id}-note`} role="alert" className="mh-set-project-error">
            {customEmoji.trim()
              ? gt`That is not an emoji. Paste one, or choose one above.`
              : gt`Paste an emoji, or choose one above.`}
          </p>
        ) : null}
      </div>
    </>
  );
}

function MonogramPane({
  draft,
  judged,
  fieldRef,
  onDraftChange,
  onJudge,
  onKeyDown,
}: {
  readonly draft: ProjectIconDraft;
  readonly judged: boolean;
  readonly fieldRef: Ref<HTMLInputElement> | undefined;
  readonly onDraftChange: (draft: ProjectIconDraft) => void;
  readonly onJudge: (judged: boolean) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
}) {
  const gt = useGT();
  const id = useId();
  const invalid = judged && projectIconFromDraft(draft) === null;
  return (
    <div className="mh-set-project-pick">
      <label htmlFor={id} className="mh-set-project-label">
        <T>Letters</T>
      </label>
      <Input
        ref={fieldRef}
        id={id}
        value={draft.letters}
        onChange={(event) => {
          onJudge(false);
          onDraftChange({ ...draft, letters: event.currentTarget.value });
        }}
        onBlur={() => onJudge(true)}
        onKeyDown={onKeyDown}
        aria-describedby={`${id}-note`}
        aria-invalid={invalid || undefined}
        autoComplete="off"
      />
      <p
        id={`${id}-note`}
        role={invalid ? "alert" : undefined}
        className={invalid ? "mh-set-project-error" : "mh-set-project-help"}
      >
        {invalid ? gt`Enter one or two letters or numbers.` : gt`One or two letters or numbers.`}
      </p>
    </div>
  );
}

/**
 * The icon, emoji, and monogram picker. It is controlled, so a dialog can embed it and save the
 * draft with its other fields; `preview` shows the result where it will render. `onEnter` runs on
 * Enter in the letters and custom emoji fields, for hosts that are not a form. `fieldRef` is the
 * field that can hold an invalid value, so a host can send focus back to it.
 */
export function ProjectIconPicker({
  draft,
  savedIcon,
  onDraftChange,
  preview,
  onEnter,
  fieldRef,
}: {
  readonly draft: ProjectIconDraft;
  readonly savedIcon: string | null;
  readonly onDraftChange: (draft: ProjectIconDraft) => void;
  readonly preview: ReactNode;
  readonly onEnter?: () => void;
  readonly fieldRef?: Ref<HTMLInputElement>;
}) {
  const gt = useGT();
  const m = useMessages();
  // Emptying the custom emoji box falls back to the grid pick. It lives here, not in
  // EmojiPane, because the pane remounts on every tab switch.
  const [pickedEmoji, setPickedEmoji] = useState(() =>
    PROJECT_EMOJIS.some((option) => option.emoji === draft.emoji) ? draft.emoji : "",
  );
  // A field says what is wrong once it has been left or entered, and stops while it is edited.
  const [judged, setJudged] = useState({ emoji: false, monogram: false });
  const judge = (field: keyof typeof judged) => (value: boolean) =>
    setJudged((current) => (current[field] === value ? current : { ...current, [field]: value }));
  const enterKeyDown = (field: keyof typeof judged) => (event: KeyboardEvent<HTMLInputElement>) => {
    if (
      event.key !== "Enter" ||
      event.repeat ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229
    )
      return;
    judge(field)(true);
    if (!onEnter) return;
    event.preventDefault();
    onEnter();
  };
  return (
    <div className="mh-set-project-form">
      {preview}
      <ToggleGroup
        aria-label={gt`Icon type`}
        variant="segmented"
        value={[draft.mode]}
        onValueChange={(next) => {
          const mode = next[0];
          if (mode === "lucide" || mode === "emoji" || mode === "monogram") {
            onDraftChange({ ...draft, mode });
          }
        }}
      >
        <Toggle value="lucide">
          <T>Icons</T>
        </Toggle>
        <Toggle value="emoji">
          <T>Emoji</T>
        </Toggle>
        <Toggle value="monogram">
          <T>Monogram</T>
        </Toggle>
      </ToggleGroup>

      {draft.mode !== "emoji" ? (
        <div className="mh-set-project-pick">
          <span aria-hidden="true" className="mh-set-project-label">
            <T>Color</T>
          </span>
          <div className="flex flex-wrap gap-2" role="group" aria-label={gt`Icon color`}>
            {PROJECT_ICON_COLORS.map((option) => (
              <button
                key={option.value}
                type="button"
                aria-label={m(option.label)}
                aria-pressed={draft.color === option.value}
                className="mh-set-project-choice"
                data-swatch=""
                onClick={() => onDraftChange({ ...draft, color: option.value })}
              >
                <span className={option.swatchClassName} />
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {draft.mode === "lucide" ? (
        <LucideIconPane draft={draft} savedIcon={savedIcon} onDraftChange={onDraftChange} />
      ) : draft.mode === "emoji" ? (
        <EmojiPane
          draft={draft}
          pickedEmoji={pickedEmoji}
          judged={judged.emoji}
          fieldRef={fieldRef}
          onDraftChange={onDraftChange}
          onPickedEmojiChange={setPickedEmoji}
          onJudge={judge("emoji")}
          onKeyDown={enterKeyDown("emoji")}
        />
      ) : (
        <MonogramPane
          draft={draft}
          judged={judged.monogram}
          fieldRef={fieldRef}
          onDraftChange={onDraftChange}
          onJudge={judge("monogram")}
          onKeyDown={enterKeyDown("monogram")}
        />
      )}
    </div>
  );
}

export function ProjectIconPickerDialog({
  current,
  projectName,
  open,
  onOpenChange,
  onSelect,
}: {
  readonly current: ProjectIconOverride | null;
  readonly projectName: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSelect: (icon: ProjectIconOverride) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="w-full sm:w-[32rem]">
        {/* The popup mounts per open, so the draft below starts from `current` each time. */}
        <ProjectIconPickerBody
          current={current}
          projectName={projectName}
          onClose={() => onOpenChange(false)}
          onSelect={onSelect}
        />
      </DialogPopup>
    </Dialog>
  );
}

function ProjectIconPickerBody({
  current,
  projectName,
  onClose,
  onSelect,
}: {
  readonly current: ProjectIconOverride | null;
  readonly projectName: string;
  readonly onClose: () => void;
  readonly onSelect: (icon: ProjectIconOverride) => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState(() => initialProjectIconDraft(current, projectName));
  const fieldRef = useRef<HTMLInputElement>(null);
  const icon = projectIconFromDraft(draft);
  const shown = icon ?? {
    kind: "monogram",
    text: deriveProjectIdentity(projectName).monogram,
    color: draft.color,
  };
  const save = () => {
    if (!icon) {
      fieldRef.current?.focus();
      return;
    }
    onSelect(icon);
    onClose();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Choose project icon</T>
        </DialogTitle>
        <DialogDescription>
          <T>It is shown wherever this project is listed.</T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <ProjectIconPicker
          draft={draft}
          savedIcon={current?.kind === "lucide" ? current.name : null}
          onDraftChange={setDraft}
          onEnter={save}
          fieldRef={fieldRef}
          preview={
            <div className="mh-set-project-title">
              <span className="flex size-9 shrink-0 items-center justify-center">
                <ProjectIconGlyph
                  icon={shown}
                  className={shown.kind === "monogram" ? "size-8" : "size-6"}
                />
              </span>
              <div className="min-w-0">
                <div className="truncate text-sm font-medium" dir={textDirection(projectName)}>
                  {projectName}
                </div>
                <div className="mh-set-project-help">
                  {shown.kind === "lucide"
                    ? iconLabel(shown.name)
                    : shown.kind === "emoji"
                      ? gt`Emoji`
                      : gt`Monogram`}
                </div>
              </div>
            </div>
          }
        />
      </DialogPanel>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          <T>Cancel</T>
        </Button>
        <Button onClick={save}>
          <T>Save icon</T>
        </Button>
      </DialogFooter>
    </>
  );
}
