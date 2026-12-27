import { useGT } from "gt-react";
import { ArrowUpIcon } from "lucide-react";
import { useId, useState } from "react";

import { composerDraftHasUserContent, useComposerDraftStore } from "~/composerDraftStore";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { StudioTool } from "../preview/StudioTool";
import type { DesignChat, DesignStudio } from "./designStudio";

/** The main chat's composer, in one line, while the design covers the chat. */
export function DesignPromptBar({ studio }: { readonly studio: DesignStudio & DesignChat }) {
  const gt = useGT();
  const draftNoteId = useId();
  const [text, setText] = useState("");
  const { threadRef, mode, waiting, needsChat, ask, returnToChat } = studio;
  const drafted = useComposerDraftStore((state) =>
    composerDraftHasUserContent(state.getComposerDraft(threadRef)),
  );
  if (waiting || needsChat !== null)
    return (
      <div className="cq-design-prompt" role="status">
        <p>{waiting ? gt`The agent is waiting for your answer in the chat.` : needsChat}</p>
        <Button size="sm" onClick={returnToChat}>
          {gt`Return to chat`}
        </Button>
      </div>
    );
  const label = mode === "design" ? gt`Describe a change to the design…` : gt`Message the agent…`;
  return (
    <form
      className="cq-design-prompt"
      onSubmit={(event) => {
        event.preventDefault();
        const prompt = text.trim();
        if (!studio.startingCode && prompt !== "" && ask(prompt, true)) setText("");
      }}
    >
      <Badge variant={mode === "design" ? "you" : "ok"}>
        {mode === "design"
          ? gt({ context: "composer mode: change a prototype" })`Design`
          : gt({ context: "composer mode: change the project" })`Code`}
      </Badge>
      <input
        value={text}
        placeholder={label}
        aria-label={label}
        aria-describedby={drafted ? draftNoteId : undefined}
        enterKeyHint="send"
        onChange={(event) => setText(event.currentTarget.value)}
      />
      {drafted ? <small id={draftNoteId}>{gt`Also sends your draft`}</small> : null}
      <StudioTool
        type="submit"
        className="cq-studio-ink"
        disabled={studio.startingCode || text.trim() === ""}
        label={gt`Send`}
      >
        <ArrowUpIcon aria-hidden="true" />
      </StudioTool>
    </form>
  );
}
