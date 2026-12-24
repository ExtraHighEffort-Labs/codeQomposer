import type { ProjectScript, ResolvedKeybindingsConfig } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { PencilIcon } from "lucide-react";
import { shortcutLabelForCommand } from "../../keybindings";
import { commandForProjectScript } from "../../projectScripts";
import { textDirection } from "../../textDirection";
import { ScriptIcon } from "../projectScriptEditor";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";

export function ProjectActionsList({
  scripts,
  keybindings,
  disabled,
  onEdit,
}: {
  scripts: readonly ProjectScript[];
  keybindings: ResolvedKeybindingsConfig;
  disabled: boolean;
  onEdit: (script: ProjectScript) => void;
}) {
  const gt = useGT();
  if (scripts.length === 0)
    return (
      <div>
        <p className="mh-set-empty">
          <T>No actions yet. Add one for what you run often, such as the tests or a dev server.</T>
        </p>
      </div>
    );
  return scripts.map((script) => {
    const shortcutLabel = shortcutLabelForCommand(keybindings, commandForProjectScript(script.id));
    const also = [
      ...(script.runOnWorktreeCreate ? [gt`sets up a new worktree`] : []),
      ...(script.runOnSettle ? [gt`runs when a conversation settles`] : []),
      ...(script.previewUrl
        ? [
            script.autoOpenPreview
              ? gt`opens a preview in the desktop app`
              : gt`has a preview address`,
          ]
        : []),
    ].join(", ");
    return (
      <div key={script.id} className="mh-set-item">
        <ScriptIcon icon={script.icon} className="size-4 shrink-0 text-icon-muted" />
        <span className="mh-set-item-body">
          <span className="mh-set-item-title">
            <span dir={textDirection(script.name)} className="min-w-0 wrap-anywhere">
              {script.name}
            </span>
          </span>
          <code className="mh-set-item-note mh-set-project-command">{script.command}</code>
          {also ? <span className="mh-set-item-note">{gt`Also ${{ also }}.`}</span> : null}
        </span>
        <span className="mh-set-item-end">
          {shortcutLabel ? <Kbd>{shortcutLabel}</Kbd> : null}
          <Button
            size="icon-sm"
            variant="ghost-muted"
            aria-label={gt`Edit ${{ name: script.name }}`}
            disabled={disabled}
            onClick={() => onEdit(script)}
          >
            <PencilIcon />
          </Button>
        </span>
      </div>
    );
  });
}
