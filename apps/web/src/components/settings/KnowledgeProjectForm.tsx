import {
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
  DEFAULT_KNOWLEDGE_PROJECT,
  type EnvironmentId,
  internalKnowledgeEnabled,
  KNOWLEDGE_INTERNAL_ROOT_ID,
  type KnowledgeMapping,
  type KnowledgePolicy,
  KnowledgeProject,
  type KnowledgeRoot,
  type ProjectId,
} from "@t3tools/contracts";
import { isShareableNote } from "@t3tools/client-runtime/state/role-cards";
import { knowledgePinInScope } from "@t3tools/shared/serverSettings";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { FolderPlusIcon, PinIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { randomUUID } from "../../lib/utils";
import { knowledgeEnvironment } from "../../state/knowledge";
import { useDebouncedValue } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { KnowledgeImport } from "./KnowledgeImport";
import { KnowledgePicker } from "./KnowledgePicker";

const isProject = Schema.is(KnowledgeProject);

function FolderPicker({
  environmentId,
  mapping,
  label,
  onSelect,
}: {
  environmentId: EnvironmentId;
  mapping: KnowledgeMapping;
  label: string;
  onSelect: (folder: string) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const listing = useEnvironmentQuery(
    open && canRead
      ? knowledgeEnvironment.browse({ environmentId, input: { rootId: mapping.rootId } })
      : null,
  );
  const folderName = (folder: string) => (folder === "." ? gt`Entire vault` : folder);
  return (
    <>
      <KnowledgePicker
        label={label}
        placeholder={mapping.folder ? folderName(mapping.folder) : gt`Choose a folder`}
        search={gt`Search folders`}
        empty={
          listing.error
            ? gt`Couldn’t read folders. Check vault access and reopen the list.`
            : !listing.data
              ? gt`Reading folders…`
              : gt`No matching folders.`
        }
        disabled={!canRead}
        items={(listing.data?.folders ?? []).map((folder) => ({
          value: folder,
          label: folderName(folder),
        }))}
        value={mapping.folder || null}
        onOpenChange={setOpen}
        onSelect={onSelect}
      />
      {!canRead ? (
        <p className="mt-1 text-muted-foreground">
          <T>File access is required to choose a folder.</T>
        </p>
      ) : listing.data?.truncated ? (
        <p role="status" className="mt-1 text-muted-foreground">
          <T>Only part of this vault could be listed.</T>
        </p>
      ) : null}
    </>
  );
}

function Pins({
  environmentId,
  projectId,
  roots,
  mappings,
  internal,
  pins,
  setPins,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  roots: readonly KnowledgeRoot[];
  mappings: readonly KnowledgeMapping[];
  internal: boolean;
  pins: readonly string[];
  setPins: (pins: readonly string[]) => void;
}) {
  const gt = useGT();
  const canReadFiles = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const canReadProject = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canRead = canReadFiles && canReadProject;
  const { data, error, isPending } = useEnvironmentQuery(
    canRead ? knowledgeEnvironment.state({ environmentId, input: { projectId } }) : null,
  );
  const [search, setSearch] = useState("");
  const term = search.trim().slice(0, 2048);
  const debounced = useDebouncedValue(term, 180);
  const more = useEnvironmentQuery(
    canRead && term && term === debounced
      ? knowledgeEnvironment.lookup({
          environmentId,
          input: {
            projectId,
            query: term,
            mode: "picker",
            selection: { include: [], exclude: pins },
          },
        })
      : null,
  );
  const notes = new Map((data?.notes ?? []).map((note) => [note.id, note]));
  if (more.isSuccess && more.data) {
    for (const { note } of more.data.matches) notes.set(note.id, note);
  }
  const vaultName = (id: string) =>
    id.startsWith(KNOWLEDGE_INTERNAL_ROOT_ID + "/")
      ? gt`Built-in vault`
      : (roots.find((root) => id.startsWith(root.id + "/"))?.name ?? gt`External vault`);
  const notePath = (id: string) => id.slice(id.indexOf("/") + 1);
  const choices = [...notes.values()]
    .filter(
      (note) =>
        !pins.includes(note.id) && isShareableNote(note) && inScope(note.id, mappings, internal),
    )
    .map((note) => ({
      value: note.id,
      label: note.title,
      detail: `${vaultName(note.id)} / ${notePath(note.id)}`,
    }));
  return (
    <div className="grid min-w-0 gap-2">
      <div>
        <h3 className="font-medium">
          <T>Always read</T>
        </h3>
        <p className="mt-1 text-muted-foreground">
          <T>Pin notes for agents to read at the start of each conversation.</T>
        </p>
      </div>
      {pins.map((id) => (
        <div key={id} className="flex min-w-0 items-center gap-2">
          <PinIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1 wrap-anywhere" dir="ltr">
            <bdi>{vaultName(id)}</bdi> / {notePath(id)}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={gt`Unpin ${{ path: notePath(id) }}`}
            onClick={() => setPins(pins.filter((pin) => pin !== id))}
          >
            <XIcon aria-hidden />
          </Button>
        </div>
      ))}
      {pins.length < 32 && (
        <KnowledgePicker
          label={gt`Pin a note`}
          placeholder={gt`Choose a note to pin`}
          search={gt`Search notes by title or path`}
          onSearch={setSearch}
          empty={
            (isPending && !data) || (term && (term !== debounced || more.isPending))
              ? gt`Loading notes…`
              : term || choices.length
                ? gt`No matching notes.`
                : gt`No more notes to pin.`
          }
          items={choices}
          value={null}
          disabled={!canRead || Boolean(error)}
          onSelect={(id) => setPins([...pins, id])}
        />
      )}
      {(!canRead || error || (term && more.error)) && (
        <p role="status" className="text-muted-foreground">
          <T>Check file and project access to browse notes.</T>
        </p>
      )}
    </div>
  );
}

function inScope(id: string, mappings: readonly KnowledgeMapping[], internal: boolean) {
  return id.startsWith(KNOWLEDGE_INTERNAL_ROOT_ID + "/")
    ? internal
    : knowledgePinInScope(id, mappings);
}

export function KnowledgeProjectForm({
  environmentId,
  projectId,
  roots,
  current,
  compact,
  save,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  roots: readonly KnowledgeRoot[];
  current: KnowledgeProject | undefined;
  compact: boolean;
  save: (next: KnowledgeProject) => void;
}) {
  const gt = useGT();
  const initial = current ?? DEFAULT_KNOWLEDGE_PROJECT;
  const initialRows = () =>
    initial.mappings.map((mapping) => ({
      ...mapping,
      key: mapping.rootId + "/" + mapping.folder,
    }));
  const [mappings, setMappings] = useState(initialRows);
  const initiallyEnabled = internalKnowledgeEnabled(initial);
  const [internal, setInternal] = useState(initiallyEnabled);
  const [pins, setPins] = useState(initial.pins);
  const [budget, setBudget] = useState(String(initial.budget));
  const [policy, setPolicy] = useState(initial.policy);
  const scopedPins = pins.filter((pin) => inScope(pin, mappings, internal));
  const mapped = mappings.map(({ key: _key, ...mapping }) => mapping);
  const mappingsChanged = !Equal.equals(initial.mappings, mapped);
  const next: KnowledgeProject = {
    ...(initial.internal !== undefined || internal !== initiallyEnabled || mappingsChanged
      ? { internal }
      : {}),
    mappings: mapped,
    pins: scopedPins,
    budget: Number(budget),
    policy,
  };
  const changed = !Equal.equals(initial, next);
  const duplicate =
    new Set(mappings.map(({ rootId, folder }) => rootId + "/" + folder)).size !== mappings.length;
  const valid =
    !duplicate &&
    isProject(next) &&
    mappings.every((mapping) => roots.some((root) => root.id === mapping.rootId));
  const destination = mappings.find((mapping) => mapping.writable);
  const replace = (index: number, patch: Partial<KnowledgeMapping>) =>
    setMappings(mappings.map((mapping, i) => (i === index ? { ...mapping, ...patch } : mapping)));
  const policies: Record<KnowledgePolicy, string> = {
    strict: gt`Strict`,
    balanced: gt`Balanced`,
    auto: gt`Auto`,
  };
  return (
    <form
      className="grid min-w-0 gap-4 text-xs"
      method="post"
      aria-label={gt`Knowledge settings`}
      onSubmit={(event) => {
        event.preventDefault();
        if (valid && changed) save(next);
      }}
    >
      {!compact && (
        <div className="grid min-w-0 gap-1.5">
          <label className="flex items-center gap-2 font-medium">
            <Checkbox checked={internal} onCheckedChange={setInternal} />
            <T>Use the built-in vault</T>
          </label>
          <p className="text-muted-foreground">
            {internal
              ? destination
                ? gt`Agents can read and edit built-in notes. New captures go to the selected external folder.`
                : gt`New captures go to this project’s built-in vault.`
              : gt`Built-in notes stay on disk. Agents can only use the external folders you allow.`}
          </p>
        </div>
      )}
      {!compact && internal && initiallyEnabled && (
        <KnowledgeImport environmentId={environmentId} projectId={projectId} />
      )}
      {!compact && roots.length > 0 && (
        <div className="grid min-w-0 gap-3">
          <div>
            <h3 className="font-medium">
              <T>External folders</T>
            </h3>
            <p className="mt-1 text-muted-foreground">
              <T>
                Give this project access to a folder and its subfolders. Access starts read-only.
              </T>
            </p>
          </div>
          {mappings.map((mapping, index) => (
            <div
              key={mapping.key}
              className="grid min-w-0 gap-2 rounded-lg border border-border p-3"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1 basis-36">
                  <KnowledgePicker
                    items={roots.map((root) => ({
                      value: root.id,
                      label: root.name,
                      detail: root.path,
                    }))}
                    value={mapping.rootId}
                    label={gt`Vault for folder ${{ number: index + 1 }}`}
                    placeholder={gt`Choose a vault`}
                    search={gt`Search linked vaults`}
                    empty={gt`No matching vaults.`}
                    onSelect={(rootId) => {
                      if (mapping.rootId !== rootId)
                        replace(index, { rootId, folder: "", writable: false });
                    }}
                  />
                </div>
                <div className="min-w-0 flex-2 basis-44">
                  <FolderPicker
                    environmentId={environmentId}
                    mapping={mapping}
                    label={gt`Folder ${{ number: index + 1 }}`}
                    onSelect={(folder) => {
                      if (mapping.folder !== folder) replace(index, { folder, writable: false });
                    }}
                  />
                </div>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost-destructive"
                  aria-label={gt`Remove folder ${{ number: index + 1 }}`}
                  onClick={() => setMappings(mappings.filter((row) => row !== mapping))}
                >
                  <XIcon aria-hidden />
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-2">
                  <Checkbox
                    disabled={!mapping.folder}
                    checked={mapping.writable}
                    onCheckedChange={(writable) => replace(index, { writable })}
                  />
                  <T>Allow writes</T>
                </label>
                {mapping === destination ? (
                  <span className="rounded-md bg-accent px-2 py-1 font-medium">
                    <T>Capture destination</T>
                  </span>
                ) : mapping.writable ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() =>
                      setMappings([mapping, ...mappings.filter((row) => row !== mapping)])
                    }
                  >
                    <T>Capture here</T>
                  </Button>
                ) : null}
              </div>
            </div>
          ))}
          <div>
            <Button
              type="button"
              variant="outline"
              size="compact"
              disabled={mappings.length >= 32}
              onClick={() =>
                setMappings([
                  ...mappings,
                  { key: randomUUID(), rootId: roots[0]!.id, folder: "", writable: false },
                ])
              }
            >
              <FolderPlusIcon aria-hidden />
              <T>Map folder</T>
            </Button>
          </div>
          {duplicate && (
            <p role="alert">
              <T>Each folder can only be mapped once.</T>
            </p>
          )}
          {mappingsChanged && mappings.length > 0 && (
            <p className="text-muted-foreground">
              <T>Save changes to see newly shared notes in the pin picker.</T>
            </p>
          )}
        </div>
      )}
      {!compact && pins.length !== scopedPins.length && (
        <p role="status">
          <T>Saving removes pins outside the selected vaults and folders.</T>
        </p>
      )}
      {!compact && (internal || mappings.length > 0) && (
        <Pins
          environmentId={environmentId}
          projectId={projectId}
          roots={roots}
          mappings={mappings}
          internal={internal}
          pins={scopedPins}
          setPins={(updated) =>
            setPins([...pins.filter((id) => !scopedPins.includes(id)), ...updated])
          }
        />
      )}
      {(internal || mappings.length > 0) && (
        <div className="grid gap-2">
          <div className="flex flex-wrap items-end gap-3">
            <div className="grid min-w-0 flex-1 basis-36 gap-1.5">
              <span className="font-medium">
                <T>Write policy</T>
              </span>
              <Select<KnowledgePolicy>
                value={policy}
                onValueChange={(value) => {
                  if (value) setPolicy(value);
                }}
              >
                <SelectTrigger size="compact" aria-label={gt`Write policy`}>
                  <SelectValue>{policies[policy]}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {Object.entries(policies).map(([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
            <label className="grid min-w-0 flex-1 basis-28 gap-1.5">
              <span className="font-medium">
                <T>Map tokens</T>
              </span>
              <Input
                size="compact"
                name="budget"
                type="number"
                min={300}
                max={2000}
                required
                value={budget}
                onChange={(event) => setBudget(event.target.value)}
              />
            </label>
          </div>
          <p className="text-muted-foreground">
            {!internal && !destination
              ? gt`All folders are read-only. Captures and edits are off.`
              : policy === "strict"
                ? gt`Review every capture and edit before it’s saved.`
                : policy === "auto"
                  ? gt`Captures and edits in writable folders save immediately with Undo.`
                  : gt`Save new notes with Undo. Review edits to existing notes first.`}
          </p>
          {!compact && (
            <p className="text-muted-foreground">
              <T>Use 300–2,000 tokens for the initial note index.</T>
            </p>
          )}
        </div>
      )}
      {changed && (
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            size="compact"
            variant="ghost"
            onClick={() => {
              setInternal(initiallyEnabled);
              setMappings(initialRows());
              setPins(initial.pins);
              setPolicy(initial.policy);
              setBudget(String(initial.budget));
            }}
          >
            <T>Cancel</T>
          </Button>
          <Button
            type="submit"
            size="compact"
            variant={internal || mappings.length ? "default" : "destructive"}
            disabled={!valid}
          >
            {internal || mappings.length ? gt`Save changes` : gt`Disable Knowledge`}
          </Button>
        </div>
      )}
    </form>
  );
}
