import { T, useGT } from "gt-react";

import { type ComposerThreadTarget, useComposerDraftStore } from "../../composerDraftStore";
import { Button } from "../ui/button";
import { Popover, PopoverClose, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { MessageCopyButton } from "./MessageCopyButton";
import { textDirection } from "~/textDirection";

export function ComposerDraftRecovery({
  target,
  copies,
  hasPrompt,
  disabled,
}: {
  target: ComposerThreadTarget;
  copies: readonly string[];
  hasPrompt: boolean;
  disabled: boolean;
}) {
  const gt = useGT();
  const resolve = useComposerDraftStore((store) => store.resolveRecoveredPrompt);
  return (
    <Popover>
      <PopoverTrigger render={<Button type="button" variant="outline" size="xs" />}>
        <T>Review edits</T>
      </PopoverTrigger>
      <PopoverPopup side="top" align="end" width="md">
        <PopoverTitle>
          <T>Saved draft text</T>
        </PopoverTitle>
        <p className="mt-2 text-xs text-muted-foreground">
          <T>Restoring text keeps the current text here. Attachments stay in the composer.</T>
        </p>
        <ul className="mt-2 divide-y divide-border">
          {copies.map((text) => (
            <li key={text} className="py-2">
              <p
                dir={textDirection(text)}
                className="max-h-40 overflow-y-auto text-sm whitespace-pre-wrap wrap-anywhere select-text"
              >
                {text}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <PopoverClose
                  render={<Button type="button" variant="outline" size="xs" />}
                  disabled={disabled}
                  onClick={() => resolve(target, text, "restore")}
                >
                  {hasPrompt ? gt`Swap text` : gt`Restore text`}
                </PopoverClose>
                <MessageCopyButton text={text} label={gt`Copy saved text`} />
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => resolve(target, text, "discard")}
                >
                  <T>Discard copy</T>
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </PopoverPopup>
    </Popover>
  );
}
