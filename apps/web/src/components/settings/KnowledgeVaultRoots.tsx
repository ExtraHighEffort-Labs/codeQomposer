import { type EnvironmentId, isKnowledgeRootPath, KnowledgeRoot } from "@t3tools/contracts";
import { fileDisplayName, isAbsolutePath, isNetworkPath } from "@t3tools/shared/path";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { ArrowUpIcon, FolderIcon, FolderOpenIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { randomUUID } from "../../lib/utils";
import { filesystemEnvironment, useFilesystemReadAccess } from "../../state/filesystem";
import { useEnvironmentQuery } from "../../state/query";
import { browseCrumbs, toBrowsePath } from "../ProjectFolderPicker.logic";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

const isRoot = Schema.is(KnowledgeRoot);

export function FolderBrowser({
  environmentId,
  initialPath,
  choose,
}: {
  environmentId: EnvironmentId;
  initialPath: string;
  choose: (path: string) => void;
}) {
  const gt = useGT();
  const [location, setLocation] = useState(
    isAbsolutePath(initialPath) && !isNetworkPath(initialPath) ? initialPath : "~/",
  );
  const listing = useEnvironmentQuery(
    filesystemEnvironment.browse({ environmentId, input: { partialPath: toBrowsePath(location) } }),
  );
  const folder = listing.data?.parentPath ?? location;
  const parent = browseCrumbs(folder).at(-2);
  const [filter, setFilter] = useState("");
  const search = filter.trim();
  const target = isAbsolutePath(search) && !isNetworkPath(search) ? search : null;
  const entries = listing.data?.entries.filter(({ name }) =>
    name.toLowerCase().includes(search.toLowerCase()),
  );
  const navigate = (path: string) => {
    setLocation(path);
    setFilter("");
  };
  return (
    <div className="grid min-w-0 gap-2 rounded-lg border border-border bg-background p-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={gt`Parent folder`}
          disabled={!parent}
          onClick={() => parent && navigate(parent.path)}
        >
          <ArrowUpIcon aria-hidden />
        </Button>
        <span dir="ltr" className="min-w-0 flex-1 font-mono wrap-anywhere">
          {folder}
        </span>
        <Button
          type="button"
          variant="outline"
          size="compact"
          disabled={
            Boolean(search) ||
            !listing.data ||
            listing.isPending ||
            Boolean(listing.error) ||
            !isKnowledgeRootPath(folder)
          }
          onClick={() => choose(folder)}
        >
          <T>Use this folder</T>
        </Button>
      </div>
      <Input
        size="compact"
        aria-label={gt`Search folders`}
        placeholder={gt`Search folders or paste a path…`}
        autoComplete="off"
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          const path = target ?? entries?.[0]?.fullPath;
          if (path) navigate(path);
        }}
      />
      {target ? (
        <Button type="button" size="compact" variant="outline" onClick={() => navigate(target)}>
          <T>Open folder</T>
        </Button>
      ) : listing.error ? (
        <p role="alert">
          <T>Can’t open this folder. Check the path or access on this machine.</T>
        </p>
      ) : listing.isPending ? (
        <p role="status">
          <T>Reading folders…</T>
        </p>
      ) : entries?.length ? (
        <ul className="max-h-44 overflow-auto">
          {entries.map(({ name, fullPath }) => (
            <li key={fullPath}>
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={() => navigate(fullPath)}
              >
                <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="truncate" dir="ltr">
                  {name}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground">
          {search ? gt`No matching folders` : gt`No subfolders`}
        </p>
      )}
    </div>
  );
}

export function KnowledgeVaultRoots({
  environmentId,
  roots,
  save,
}: {
  environmentId: EnvironmentId;
  roots: readonly KnowledgeRoot[];
  save: (roots: readonly KnowledgeRoot[]) => Promise<boolean>;
}) {
  const gt = useGT();
  const access = useFilesystemReadAccess(environmentId);
  const [draft, setDraft] = useState<KnowledgeRoot | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const [unlink, setUnlink] = useState<string | null>(null);
  const previous = roots.find((root) => root.id === draft?.id);
  const path = draft?.path.trim() ?? "";
  const moved = previous && path !== previous.path;
  const duplicate = roots.some((root) => root.id !== draft?.id && path === root.path);
  const valid = isKnowledgeRootPath(path) && !duplicate;
  const edit = (root: KnowledgeRoot | null) => {
    setBrowsing(false);
    setUnlink(null);
    setDraft(root);
  };
  const persist = async (next: readonly KnowledgeRoot[]) => {
    if (await save(next)) edit(null);
  };
  return (
    <div className="grid min-w-0 gap-4 text-xs">
      {roots.map((root) => (
        <div
          key={root.id}
          className="flex flex-wrap items-center gap-2 border-b border-border pb-3"
        >
          <FolderOpenIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1 basis-36">
            <div dir="auto" className="truncate font-medium">
              {root.name}
            </div>
            <div className="font-mono wrap-anywhere text-muted-foreground" dir="ltr">
              {root.path}
            </div>
          </div>
          <Button type="button" size="compact" variant="outline" onClick={() => edit(root)}>
            <T>Edit</T>
          </Button>
          <Button
            type="button"
            size="compact"
            variant="ghost-destructive"
            onClick={() => {
              edit(null);
              setUnlink(root.id);
            }}
          >
            <T>Unlink</T>
          </Button>
          {unlink === root.id && (
            <div className="flex w-full flex-wrap items-center gap-2">
              <p className="min-w-0 flex-1 basis-48">
                <T>Remove this vault’s folders and pins from every project? Files stay on disk.</T>
              </p>
              <Button type="button" size="compact" variant="ghost" onClick={() => setUnlink(null)}>
                <T>Cancel</T>
              </Button>
              <Button
                type="button"
                size="compact"
                variant="destructive"
                onClick={() => void persist(roots.filter((other) => other.id !== root.id))}
              >
                <T>Unlink vault</T>
              </Button>
            </div>
          )}
        </div>
      ))}
      {draft ? (
        <form
          method="post"
          aria-label={gt`Vault details`}
          className="grid min-w-0 gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!valid) return;
            const root = {
              id: moved ? randomUUID() : draft.id,
              name: draft.name.trim() || fileDisplayName(path).slice(0, 128) || path,
              path,
            };
            if (!isRoot(root)) return;
            void persist(
              previous
                ? roots.map((old) => (old.id === previous.id ? root : old))
                : [...roots, root],
            );
          }}
        >
          <label className="grid gap-1.5">
            <T>Vault name</T>
            <Input
              size="compact"
              name="vault-name"
              maxLength={128}
              value={draft.name}
              placeholder={gt`Use folder name`}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            />
          </label>
          <div className="flex flex-wrap items-end gap-2">
            <label className="grid min-w-0 flex-1 basis-48 gap-1.5">
              <T>Folder on this machine</T>
              <Input
                size="compact"
                font="mono"
                dir="ltr"
                name="vault-path"
                autoComplete="off"
                required
                maxLength={4096}
                value={draft.path}
                aria-invalid={path.length > 0 && !valid}
                onChange={(event) => {
                  setBrowsing(false);
                  setDraft({ ...draft, path: event.target.value });
                }}
              />
            </label>
            <Button
              type="button"
              variant="outline"
              size="compact"
              disabled={!access.canReadFiles}
              aria-expanded={browsing}
              onClick={() => setBrowsing(!browsing)}
            >
              <FolderIcon aria-hidden />
              <T>Browse</T>
            </Button>
          </div>
          {browsing && access.canReadFiles && (
            <FolderBrowser
              environmentId={environmentId}
              initialPath={path}
              choose={(selected) => {
                setDraft({ ...draft, path: selected });
                setBrowsing(false);
              }}
            />
          )}
          {duplicate ? (
            <p role="alert">
              <T>This folder is already linked.</T>
            </p>
          ) : path && !valid ? (
            <p role="alert">
              <T>Enter an absolute path to a local folder on this machine.</T>
            </p>
          ) : moved ? (
            <p role="status">
              <T>
                Changing the folder removes this vault’s mappings and pins from every project. Map
                the new folder separately.
              </T>
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button type="button" size="compact" variant="ghost" onClick={() => edit(null)}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" size="compact" disabled={!valid}>
              {moved ? gt`Replace vault` : previous ? gt`Save vault` : gt`Link vault`}
            </Button>
          </div>
        </form>
      ) : (
        <div>
          <Button
            type="button"
            size="compact"
            variant="outline"
            disabled={roots.length >= 64}
            onClick={() => edit({ id: randomUUID(), name: "", path: "" })}
          >
            <PlusIcon aria-hidden />
            <T>Link external vault</T>
          </Button>
        </div>
      )}
    </div>
  );
}
