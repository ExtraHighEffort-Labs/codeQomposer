import type { ThreadWorkReference } from "@t3tools/contracts";
import { msg, useGT } from "gt-react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { announce } from "../../lib/announce";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { threadWorkReferenceText } from "./ThreadWorkCard.logic";

const REFERENCE_CLIPBOARD = {
  target: "work reference",
  unavailableMessage: msg("Clipboard API is unavailable while copying the reference."),
  failureMessage: msg("Failed to copy the reference to the clipboard."),
};

export function CopyWorkReference(props: {
  readonly reference: ThreadWorkReference;
  readonly name: string;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: REFERENCE_CLIPBOARD,
    onCopy: () => announce(gt`Copied the reference to ${{ name: props.name }}`),
    onError: (error) =>
      toastManager.add({
        type: "error",
        title: gt`Could not copy the reference`,
        description: error.message,
      }),
  });
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label={gt`Copy reference to ${{ name: props.name }}`}
            onClick={() => copyToClipboard(threadWorkReferenceText(props.reference))}
          />
        }
      >
        {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
      </TooltipTrigger>
      <TooltipPopup>
        <p>{gt`Copy reference`}</p>
      </TooltipPopup>
    </Tooltip>
  );
}
