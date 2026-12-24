import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { getDefaultCloneUrl } from "@t3tools/client-runtime/operations/projects";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import type { EnvironmentId, SourceControlRepositoryListResult } from "@t3tools/contracts";
import { FolderGit2Icon, LockIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";
import { useId, useState } from "react";
import { T, useGT, useMessages } from "gt-react";

import { useProjects } from "../state/entities";
import { useEnvironmentQuery } from "../state/query";
import { sourceControlEnvironment } from "../state/sourceControl";
import { useAtomCommand } from "../state/use-atom-command";
import { addedRepositoryKeys, matchingRepositories } from "./CommandPaletteAddProject.logic";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Spinner } from "./ui/spinner";

const ICON = "size-4 shrink-0";

type Listing =
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly error: string }
  | { readonly kind: "ready"; readonly result: SourceControlRepositoryListResult };

/** Lists the repositories a machine's signed-in account can clone. Mount one per environment. */
export function RepositoryBrowser(props: {
  readonly environmentId: EnvironmentId;
  readonly active: boolean;
  readonly disabled: boolean;
  readonly onPick: (cloneUrl: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const { environmentId } = props;
  const discovery = useEnvironmentQuery(
    props.active ? sourceControlEnvironment.discovery({ environmentId, input: {} }) : null,
  );
  const host = discovery.data?.sourceControlProviders.find((item) => item.listsRepositories);
  const list = useAtomCommand(sourceControlEnvironment.listRepositories, { reportFailure: false });
  const projects = useProjects();
  const [open, setOpen] = useState(false);
  const [listing, setListing] = useState<Listing | null>(null);
  const [query, setQuery] = useState("");

  if (!host) return null;

  const load = async () => {
    setListing({ kind: "loading" });
    const result = await list({ environmentId, input: { provider: host.kind } });
    if (result._tag === "Success") setListing({ kind: "ready", result: result.value });
    else
      setListing({
        kind: "failed",
        error:
          (isAtomCommandInterrupted(result)
            ? null
            : thrownErrorMessage(squashAtomCommandFailure(result), m)) ??
          gt`The repositories could not be loaded.`,
      });
  };

  const loaded = listing?.kind === "ready" ? listing.result : null;
  const shown = matchingRepositories(loaded?.repositories ?? [], query);
  const added = addedRepositoryKeys(projects, environmentId);
  const isAdded = (url: string) => added.has(sourceControlClients.repositoryKeyFromRemote(url));

  return (
    <div className="s2-c03-field">
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="justify-self-start"
        disabled={props.disabled}
        aria-expanded={open}
        aria-controls={open ? `${id}-list` : undefined}
        onClick={() => {
          setOpen(!open);
          if (!open && loaded === null && listing?.kind !== "loading") void load();
        }}
      >
        <FolderGit2Icon aria-hidden />
        {gt`Browse ${{ host: host.label }} repositories`}
      </Button>
      {open ? (
        <div className="s2-c03-field" id={`${id}-list`}>
          <Input
            type="search"
            size="sm"
            autoFocus
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            aria-label={gt`Search repositories`}
            placeholder={gt`Search repositories`}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              // Enter here would otherwise submit the clone form around this search.
              if (event.key === "Enter") event.preventDefault();
            }}
          />
          <div
            className="s2-c02-folders"
            role="group"
            aria-label={gt`${{ host: host.label }} repositories`}
            aria-busy={listing?.kind === "loading" || undefined}
          >
            {listing?.kind === "failed" ? (
              <div className="s2-c02-note" data-tone="bad" role="alert">
                <TriangleAlertIcon className={ICON} aria-hidden />
                <span>
                  {listing.error}{" "}
                  {gt`You can sign in under Settings → Source Control, or paste the address above.`}
                </span>
                <Button type="button" variant="ghost" size="xs" onClick={() => void load()}>
                  <RefreshCwIcon aria-hidden />
                  <T>Try again</T>
                </Button>
              </div>
            ) : loaded === null ? (
              <p className="s2-c02-note" data-tone="busy" role="status">
                <Spinner aria-hidden />
                <span>
                  <T>Loading repositories…</T>
                </span>
              </p>
            ) : shown.length === 0 ? (
              <p className="s2-c02-note" role="status">
                <FolderGit2Icon className={ICON} aria-hidden />
                <span>
                  {loaded.repositories.length === 0
                    ? gt`This ${{ host: host.label }} account has no repositories to clone.`
                    : gt`No repository matches "${{ query: query.trim() }}".`}
                </span>
              </p>
            ) : (
              <ul>
                {shown.map((repository) => (
                  <li key={repository.nameWithOwner}>
                    <button
                      type="button"
                      className="s2-c02-entry"
                      onClick={() => {
                        setOpen(false);
                        setQuery("");
                        props.onPick(getDefaultCloneUrl({ provider: host.kind, ...repository }));
                      }}
                    >
                      {repository.private ? (
                        <LockIcon className={ICON} aria-hidden />
                      ) : (
                        <FolderGit2Icon className={ICON} aria-hidden />
                      )}
                      <span className="s2-c02-entry-name">{repository.nameWithOwner}</span>{" "}
                      <span className="s2-c02-entry-meta">
                        {[
                          repository.private ? gt`Private` : null,
                          isAdded(repository.url) ? gt`Added` : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {loaded?.truncated ? (
            <span className="s2-c03-hint">
              {gt`Showing the ${{ count: loaded.repositories.length }} most recently updated. Paste the address above for an older one.`}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
