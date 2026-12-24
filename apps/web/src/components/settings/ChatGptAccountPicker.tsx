import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group";
import { T, useGT } from "gt-react";
import { useState } from "react";
import type { ProviderAuthMethod } from "@t3tools/contracts";
import { Radio } from "../ui/radio-group";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogPanel,
} from "../ui/dialog";
import { Button } from "../ui/button";
import { ChatGptConnectionButton } from "./ChatGptConnectionButton";

export function ChatGptAccountPicker({
  open,
  methods,
  onClose,
  onSelect,
  onRemove,
  disabled,
  canRemove,
  error,
}: {
  open: boolean;
  methods: readonly ProviderAuthMethod[];
  onClose: () => void;
  onSelect: (methodId: string) => void;
  onRemove: (methodId: string) => void;
  disabled: boolean;
  canRemove: boolean;
  error: string | null;
}) {
  const gt = useGT();
  const profiles = methods.filter((method) => method.id.startsWith("chatgpt-profile:"));
  const [selection, setSelection] = useState<string | null>(null);
  const selectedMethodId =
    selection === "chatgpt-change-account"
      ? selection
      : (profiles.find((profile) => profile.id === selection)?.id ??
        profiles[0]?.id ??
        "chatgpt-change-account");
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!value) onClose();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Choose a ChatGPT account</T>
          </DialogTitle>
          <DialogDescription>
            <T>Then sign in to OpenAI with that same account.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <RadioGroupPrimitive
            className="mh-set-agent-choose flex flex-col"
            aria-label={gt`ChatGPT account to connect`}
            disabled={disabled}
            value={selectedMethodId}
            onValueChange={(value) => setSelection(value)}
          >
            {profiles.map((profile) => (
              <label key={profile.id}>
                <Radio value={profile.id} />
                <span>{profile.name}</span>
              </label>
            ))}
            <label>
              <Radio value="chatgpt-change-account" />
              <span>
                <T>Use a different account</T>
              </span>
            </label>
          </RadioGroupPrimitive>
          {error ? (
            <p role="alert" className="mh-set-agent-problem">
              {error}
            </p>
          ) : null}
        </DialogPanel>
        <DialogFooter variant="bare">
          {profiles.find((profile) => profile.id === selectedMethodId)?.canRemove ? (
            <Button
              variant="ghost"
              disabled={disabled || !canRemove}
              onClick={() => onRemove(selectedMethodId)}
            >
              <T>Remove connection</T>
            </Button>
          ) : null}
          <ChatGptConnectionButton disabled={disabled} onClick={() => onSelect(selectedMethodId)} />
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
