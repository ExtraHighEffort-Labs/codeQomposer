import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { ModelSelection, ProjectArtwork } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ArrowLeftIcon, CheckIcon, PaintbrushIcon } from "lucide-react";
import { useRef, useState } from "react";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { projectEnvironment } from "../../state/projects";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { ScrollArea } from "../ui/scroll-area";
import { IllustrationModel, useIllustrationModels } from "./IllustrationModel";
import { groupPostcard } from "./Postcard.logic";
import { PostcardPreview } from "./PostcardArt";

type Choice = ProjectArtwork | null;
type Snapshot = { version: number; artwork: Choice };

export default function IllustrationDialog({
  group,
  currentModel,
  onClose,
}: {
  group: SidebarProjectSnapshot;
  currentModel: ModelSelection | null;
  onClose: () => void;
}) {
  const gt = useGT();
  const { id: projectId, environmentId, projectKey, displayName } = group;
  const settings = useEnvironmentSettings(environmentId);
  const canEdit = useAtomValue(projectEnvironment.drawIllustration.permissionAtom(environmentId));
  const draw = useAtomCommand(projectEnvironment.drawIllustration, { reportFailure: false });
  const save = useOrchestrationCommand(projectEnvironment.update, { reportFailure: false });
  const [model, setModel] = useState(
    settings.projectIllustrationModel ?? currentModel ?? group.defaultModelSelection,
  );
  const models = useIllustrationModels(environmentId, projectId, settings, model);
  const [direction, setDirection] = useState("");
  const [base, setBase] = useState<Snapshot>(() => ({
    version: group.illustration?.version ?? 0,
    artwork: groupPostcard(group),
  }));
  const [choice, setChoice] = useState<Choice>(base.artwork);
  const [generated, setGenerated] = useState<ProjectArtwork | null>(null);
  const [undo, setUndo] = useState<Snapshot | null>(null);
  const [busy, setBusy] = useState<"drawing" | "saving" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const locked = useRef(false);
  const stale = (group.illustration?.version ?? 0) > base.version;
  const disabled = !!busy || !canEdit || stale;
  const changed = choice !== base.artwork;
  const scenes = {
    shop: gt`Flower shop`,
    glasshouse: gt`Greenhouse`,
    pottery: gt`Pottery studio`,
    fjord: gt`Fjord`,
  };
  const preview = (artwork: Choice) => {
    setChoice(artwork);
    setError(null);
  };
  const generate = async () => {
    if (locked.current || disabled || !model || !models.usable) return;
    locked.current = true;
    setBusy("drawing");
    setError(null);
    try {
      const result = await draw({
        environmentId,
        input: { projectId, modelSelection: model, direction: direction.trim() },
      });
      if (result._tag === "Failure") {
        const fault = squashAtomCommandFailure(result);
        setError(
          fault instanceof Error
            ? fault.message
            : gt`Could not draw a preview. Try again or choose another model.`,
        );
      } else {
        const artwork = { kind: "drawing" as const, drawing: result.value };
        setGenerated(artwork);
        preview(artwork);
      }
    } catch {
      setError(gt`Could not draw a preview. Try again or choose another model.`);
    }
    setBusy(null);
    locked.current = false;
  };
  const apply = async (artwork: Choice, undoing = false) => {
    if (locked.current || disabled) return;
    locked.current = true;
    setBusy("saving");
    setError(null);
    try {
      const result = await save({
        environmentId,
        input: { projectId, illustrationChange: { expectedVersion: base.version, artwork } },
      });
      if (result._tag === "Failure") {
        const fault = squashAtomCommandFailure(result);
        setError(
          fault instanceof Error ? fault.message : gt`Could not save this illustration. Try again.`,
        );
      } else {
        setUndo(undoing ? null : base);
        setBase({ version: base.version + 1, artwork });
        setChoice(artwork);
      }
    } catch {
      setError(gt`Could not save this illustration. Try again.`);
    }
    setBusy(null);
    locked.current = false;
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup>
        <header className="flex flex-wrap items-baseline gap-x-2 px-4 pt-3 pe-12 pb-2">
          <DialogTitle>{gt`Project illustration`}</DialogTitle>
          <DialogDescription className="min-w-0">
            <span className="wrap-anywhere">
              {group.memberProjects.length > 1
                ? gt`Group cover for ${{ name: displayName }}. Saved on the primary checkout only.`
                : displayName}
            </span>
          </DialogDescription>
        </header>
        <ScrollArea scrollFade>
          <div className="space-y-2.5 px-4 pt-1 pb-3 pointer-coarse:space-y-4">
            <div className="space-y-1">
              <PostcardPreview artwork={choice} projectKey={projectKey} name={displayName} />
              <div role="status" className="text-center text-xs text-muted-foreground">
                {busy === "drawing"
                  ? gt`Drawing a preview…`
                  : busy === "saving"
                    ? gt`Saving…`
                    : changed
                      ? choice
                        ? gt`Preview · not saved`
                        : gt`Reset to the starter scene. Automatic artwork can replace it.`
                      : undo
                        ? gt`Illustration saved`
                        : gt`Current illustration`}
              </div>
            </div>
            <div className="flex flex-wrap justify-center gap-1.5 pointer-coarse:gap-y-4">
              {(["shop", "glasshouse", "pottery", "fjord"] as const).map((scene) => (
                <Button
                  key={scene}
                  size="sm"
                  variant={
                    choice?.kind === "preset" && choice.scene === scene ? "secondary" : "outline"
                  }
                  disabled={disabled}
                  aria-pressed={choice?.kind === "preset" && choice.scene === scene}
                  onClick={() =>
                    preview(
                      base.artwork?.kind === "preset" && base.artwork.scene === scene
                        ? base.artwork
                        : { kind: "preset", scene },
                    )
                  }
                >
                  {choice?.kind === "preset" && choice.scene === scene && <CheckIcon aria-hidden />}
                  {scenes[scene]}
                </Button>
              ))}
              {generated && choice !== generated && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={disabled}
                  onClick={() => preview(generated)}
                >
                  {gt`Your preview`}
                </Button>
              )}
            </div>
            <div className="space-y-1.5 border-t border-border pt-2.5 pointer-coarse:space-y-3">
              <label className="flex flex-col gap-1 text-sm font-medium">
                {gt`Draw a custom scene`}
                <Input
                  maxLength={500}
                  value={direction}
                  disabled={disabled}
                  onChange={(e) => setDirection(e.currentTarget.value)}
                  placeholder={gt`Optional, e.g. a red car outside a repair shop`}
                />
              </label>
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5 text-sm pointer-coarse:gap-y-4">
                <IllustrationModel source={models} onPick={setModel} />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={disabled || !model || !models.usable}
                  onClick={() => void generate()}
                >
                  <PaintbrushIcon aria-hidden />
                  {generated ? gt`Draw again` : gt`Draw preview`}
                </Button>
              </div>
              <p className="text-xs leading-snug text-muted-foreground">
                {model && !models.usable
                  ? gt`This model is unavailable. Choose another model to draw.`
                  : gt`Each preview sends the project name and your direction to the selected model. Usage may be billed.`}
              </p>
            </div>
            {(stale || !canEdit || error) && (
              <p role="alert" className="text-sm text-destructive-foreground">
                {stale
                  ? gt`The illustration changed elsewhere. Reopen to see the latest version.`
                  : !canEdit
                    ? gt`This connection cannot change threads or projects.`
                    : error}
              </p>
            )}
          </div>
        </ScrollArea>
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2.5 pointer-coarse:gap-y-4">
          {undo && !changed ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={() => void apply(undo.artwork, true)}
            >
              <ArrowLeftIcon aria-hidden />
              {gt`Undo`}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              disabled={disabled || !choice}
              onClick={() => preview(null)}
            >
              {gt`Reset`}
            </Button>
          )}
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={onClose}>
              {changed ? gt`Cancel` : gt`Done`}
            </Button>
            {changed && (
              <Button size="sm" disabled={disabled} onClick={() => void apply(choice)}>
                {gt`Use illustration`}
              </Button>
            )}
          </div>
        </footer>
      </DialogPopup>
    </Dialog>
  );
}
