import { RegistryContext, useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { TriangleAlertIcon, Undo2Icon } from "lucide-react";
import { type ComponentProps, type ReactNode, use, useRef, useState } from "react";

import { formatEnvironmentQueryError } from "~/state/query";
import { DesignStudioContext } from "../design/designStudio";
import { TweakGroups } from "../design/DesignTweaks";
import { isDirtyFile, useDirtyFiles } from "../files/fileSaveSessions";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import {
  tokenFileAccess,
  tokenFilesAtom,
  useTokenFile,
  useTokenProject,
  type TokenFile,
  type TokenProject,
} from "./liveTokenFiles";
import { readTokenScopes, TOKEN_FILE_LIMIT } from "./liveTokens.logic";
import { useLiveTokenEdits, type TokenFileEditing, type TokenProblem } from "./useLiveTokenEdits";

/** Starts an ordinary Code request: the project's own token file is the agent's to edit. */
export function useAskAboutTokens() {
  const gt = useGT();
  const studio = use(DesignStudioContext);
  return (
    studio &&
    (() => {
      if (!studio.ask(gt`In this project's own design tokens, change `, false)) return;
      studio.setMode("code");
      if (studio.maximized) studio.returnToChat();
    })
  );
}

/** The project's own CSS variables, changed in their file, which the running app reloads. */
export function LiveTokens({
  id,
  threadRef,
  canAsk,
  onReload,
}: {
  readonly id: string;
  readonly threadRef: ScopedThreadRef;
  readonly canAsk: boolean;
  /** Null while the page can't be reloaded from here. */
  readonly onReload: (() => void) | null;
}) {
  const gt = useGT();
  const current = useTokenProject(threadRef);
  const askAboutTokens = useAskAboutTokens();
  // Held while the connection is away, or values still being typed would go with the panel.
  const [project, setProject] = useState(current);
  if (current !== null && (current.cwd !== project?.cwd || project === null)) setProject(current);
  if (project === null) return null;
  return (
    <section
      id={id}
      aria-label={gt`Tokens`}
      data-live-tokens=""
      className="flex flex-col gap-3 overflow-y-auto border-t border-border bg-background px-3 py-2 text-xs"
    >
      <ProjectTokens
        key={JSON.stringify([project.environmentId, project.cwd])}
        threadRef={threadRef}
        project={project}
        onReload={onReload}
        ask={
          canAsk && askAboutTokens ? (
            <Button size="xs" variant="outline" onClick={askAboutTokens}>
              {gt`Ask the agent`}
            </Button>
          ) : null
        }
      />
    </section>
  );
}

function ProjectTokens({
  threadRef,
  project,
  onReload,
  ask,
}: {
  readonly onReload: (() => void) | null;
  readonly threadRef: ScopedThreadRef;
  readonly project: TokenProject;
  readonly ask: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const files = tokenFilesAtom(project);
  const found = useAtomValue(files);
  const lookAgain = useAtomRefresh(files);
  const [chosen, setChosen] = useState<string | null>(null);
  // The file being edited stays, even while someone else's edit leaves it without variables.
  const usable = found.files.filter(
    ({ path, read }) => path === chosen || readTokenScopes(read.contents).length > 0,
  );
  const file =
    usable.find(({ path }) => path === chosen) ?? (found.loading ? undefined : usable[0]);
  if (file && chosen === null) setChosen(file.path);

  if (file)
    return (
      <TokenEditor
        key={file.path}
        threadRef={threadRef}
        project={project}
        file={file}
        paths={usable.map(({ path }) => path)}
        onChoose={setChosen}
        onReload={onReload}
        ask={ask}
      />
    );
  if (found.loading && found.failure === null)
    return (
      <p role="status" className="flex items-center gap-2 text-muted-foreground">
        <Spinner size="sm" aria-hidden="true" />
        {gt`Looking for the project's CSS variables…`}
      </p>
    );
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p role="status" className="min-w-0 flex-1 basis-60 text-muted-foreground">
        {found.failure !== null
          ? gt`The project's CSS files could not be read. ${{ reason: formatEnvironmentQueryError(found.failure, m) }}`
          : found.cut
            ? gt`None of the first ${{ count: TOKEN_FILE_LIMIT }} CSS files has a color, size or font variable to change here.`
            : gt`This project has no CSS file with color, size or font variables to change here.`}
      </p>
      <Button size="xs" variant="outline" onClick={lookAgain}>
        {gt`Look again`}
      </Button>
      {ask}
    </div>
  );
}

const showNothing = () => {};

function TokenEditor({
  threadRef,
  project,
  file,
  ...props
}: {
  readonly threadRef: ScopedThreadRef;
  readonly project: TokenProject;
  readonly file: TokenFile;
} & Pick<ComponentProps<typeof TokenControls>, "paths" | "onChoose" | "onReload" | "ask">) {
  const target = { ...project, relativePath: file.path };
  return (
    <TokenControls
      historyKey={JSON.stringify([project.environmentId, project.cwd, file.path])}
      path={file.path}
      read={useTokenFile(threadRef, target) ?? file.read}
      unsaved={isDirtyFile(useDirtyFiles(), target)}
      access={tokenFileAccess(use(RegistryContext), target)}
      {...props}
    />
  );
}

export function TokenControls({
  paths,
  onChoose,
  onReload,
  ask,
  ...file
}: TokenFileEditing & {
  readonly paths: readonly string[];
  readonly onChoose: (path: string) => void;
  readonly onReload: (() => void) | null;
  readonly ask: ReactNode;
}) {
  const gt = useGT();
  const running = use(DesignStudioContext)?.running ?? null;
  const panel = useRef<HTMLDivElement>(null);
  const edits = useLiveTokenEdits({ ...file, panel });
  const scopes = readTokenScopes(edits.css);
  const [chosen, setChosen] = useState<string | null>(null);
  const scope = scopes.find(({ label }) => label === chosen) ?? scopes[0];
  // Held, so a block that someone else adds above it does not take the values being edited away.
  if (scope && scope.label !== chosen) setChosen(scope.label);
  const [reloadedAt, setReloadedAt] = useState(0);
  const { undo } = edits;
  /** An answered notice takes its buttons with it, and the keyboard's place must stay here. */
  const keepFocus = () => panel.current?.focus({ preventScroll: true });
  return (
    <div
      ref={panel}
      role="group"
      aria-label={gt`CSS variables`}
      tabIndex={-1}
      className="flex flex-col gap-3 outline-none"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <PathPicker label={gt`CSS file`} value={file.path} options={paths} onChange={onChoose} />
        {scope ? (
          <PathPicker
            label={gt`Where the values apply`}
            value={scope.label}
            options={scopes.map(({ label }) => label)}
            onChange={setChosen}
          />
        ) : null}
        <span role="status" className="text-muted-foreground">
          {edits.saving
            ? gt`Saving…`
            : edits.revision > 0 && edits.problems.length === 0
              ? gt`Saved`
              : ""}
        </span>
        <div className="ms-auto flex items-center gap-2">
          <Button
            size="xs"
            variant="outline"
            // Kept focusable, so the last undo does not drop the keyboard's place.
            aria-disabled={undo === null || edits.saving || undefined}
            onClick={() => void undo?.()}
          >
            <Undo2Icon aria-hidden="true" />
            {gt({ context: "button: take back the last design change" })`Undo`}
          </Button>
          {ask}
        </div>
      </div>
      {onReload && edits.revision > reloadedAt ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-muted-foreground">
            {gt`If the page still shows the old look, reload it.`}
          </p>
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              keepFocus();
              setReloadedAt(edits.revision);
              onReload();
            }}
          >
            {gt`Reload page`}
          </Button>
        </div>
      ) : null}
      {running !== null ? (
        <p className="text-muted-foreground">
          {running === "design"
            ? gt`The agent is designing now. A value you save here will be listed as a file changed while designing.`
            : gt`The agent is working and may change this file too.`}
        </p>
      ) : null}
      {edits.problems.map((problem) => (
        <ProblemNotice
          key={`${problem.scope} ${problem.name}`}
          problem={problem}
          path={file.path}
          onRetry={() => {
            keepFocus();
            void edits.retry(problem);
          }}
          onGiveUp={() => {
            keepFocus();
            edits.giveUp(problem);
          }}
        />
      ))}
      {scope ? (
        <TweakGroups
          key={scope.label}
          tokens={scope.tokens}
          revision={edits.revision}
          onPreview={showNothing}
          onSettled={showNothing}
          onCommit={(name, value, replaces) =>
            edits.commit({ scope: scope.label, name }, value, replaces)
          }
        />
      ) : (
        <p className="text-muted-foreground">
          {gt`This file has no color, size or font variables right now.`}
        </p>
      )}
    </div>
  );
}

/** Names the file or the block being edited, and offers the others when there are any. */
function PathPicker({
  label,
  value,
  options,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly options: readonly string[];
  readonly onChange: (value: string) => void;
}) {
  if (options.length < 2)
    return (
      <span className="min-w-0 max-w-full">
        <span className="sr-only">{label}: </span>
        <code dir="ltr" className="wrap-anywhere">
          {value}
        </code>
      </span>
    );
  return (
    <span className="min-w-0 max-w-full">
      <Select
        value={value}
        onValueChange={(next) => {
          if (typeof next === "string") onChange(next);
        }}
      >
        <SelectTrigger size="xs" aria-label={label}>
          <SelectValue dir="ltr" />
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          {options.map((option) => (
            <SelectItem key={option} value={option}>
              <span dir="ltr">{option}</span>
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </span>
  );
}

function ProblemNotice({
  problem: { name, scope, value, reason, current },
  path,
  onRetry,
  onGiveUp,
}: {
  readonly problem: TokenProblem;
  readonly path: string;
  readonly onRetry: () => void;
  readonly onGiveUp: () => void;
}) {
  const gt = useGT();
  const text = {
    changed: gt`It was changed to ${{ current: current ?? "" }} in the meantime. Your value is ${{ value }}.`,
    missing: gt`It is no longer in ${{ path }}. Your value was ${{ value }}.`,
    unsaved: gt`${{ path }} has unsaved edits in Files. Save or discard them there, then try again. Your value is ${{ value }}.`,
    readonly: gt`This connection can't change files in the project right now. Your value is ${{ value }}.`,
    failed: gt`${{ path }} could not be updated. Your value is ${{ value }}.`,
  }[reason];
  return (
    <Alert variant="warning" size="compact">
      <TriangleAlertIcon aria-hidden="true" />
      <AlertTitle>
        <bdi dir="ltr" className="font-mono wrap-anywhere">
          {name}
        </bdi>{" "}
        <bdi dir="ltr" className="font-mono font-normal wrap-anywhere">
          {scope}
        </bdi>
      </AlertTitle>
      <AlertDescription>{text}</AlertDescription>
      <AlertAction>
        <span className="flex flex-wrap gap-2">
          {reason === "missing" ? null : (
            <Button size="xs" variant="outline" onClick={onRetry}>
              {reason === "changed" ? gt`Use my value` : gt`Try again`}
            </Button>
          )}
          <Button size="xs" variant="outline" onClick={onGiveUp}>
            {reason === "changed" ? gt`Keep the file's value` : gt`Discard my value`}
          </Button>
        </span>
      </AlertAction>
    </Alert>
  );
}
