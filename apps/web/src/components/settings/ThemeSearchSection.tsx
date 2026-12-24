import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { ExternalLinkIcon, PaletteIcon, SearchIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import {
  importOpenVsxThemeExtension,
  searchOpenVsxThemes,
  type OpenVsxThemeExtension,
  type OpenVsxThemeSort,
} from "@t3tools/shared/openVsxThemes";
import {
  getCustomThemes,
  getStoredCustomThemeCollection,
  replaceCustomThemeCollection,
  type ThemeDefinition,
} from "../../themePalette";
import { sourceControlIcon } from "../../sourceControlPresentation";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { getMessages, msg, T, useGT, useMessages, Var, plural, part } from "gt-react";
import { useFormattingLocale } from "../../i18n/I18nProvider";

const SUGGESTED_SEARCHES = ["Dracula", "Catppuccin", "Nord", "Tokyo Night"];
const SORT_OPTIONS: ReadonlyArray<{ value: OpenVsxThemeSort; label: string }> = [
  { value: "downloadCount", label: msg("Most downloaded") },
  { value: "rating", label: msg("Best rated") },
  { value: "timestamp", label: msg("Newest") },
  { value: "relevance", label: msg("Most relevant") },
];
const SEARCH_DEBOUNCE_MS = 350;

function sourceHost(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function sourceLinkIcon(url: string): ReactNode {
  const host = sourceHost(url);
  const definition = host === null ? undefined : sourceControlClients.findByPublicDomain(host);
  const Icon = definition ? sourceControlIcon(definition) : ExternalLinkIcon;
  return <Icon className="size-3.5" />;
}

function ThemeExtensionIcon({ extension }: { extension: OpenVsxThemeExtension }) {
  const [failed, setFailed] = useState(false);

  return (
    <div className="mh-set-appearance-icon">
      {extension.iconUrl && !failed ? (
        <img
          alt=""
          className="size-full object-cover"
          loading="lazy"
          referrerPolicy="no-referrer"
          src={extension.iconUrl}
          onError={() => setFailed(true)}
        />
      ) : (
        <PaletteIcon aria-hidden />
      )}
    </div>
  );
}

export interface ThemeSearchView {
  readonly setResults: (results: ReadonlyArray<OpenVsxThemeExtension> | null) => void;
  readonly setError: (error: string | null) => void;
  readonly setIsSearching: (isSearching: boolean) => void;
}

type SearchThemes = typeof searchOpenVsxThemes;

/**
 * Owns one dialog session's Open VSX traffic: the input debounce, the request in
 * flight, and which key the shown results belong to. Aborting `signal` (the
 * dialog closing) cancels all of it, including an install.
 */
export function createThemeSearch(
  view: ThemeSearchView,
  signal: AbortSignal,
  search: SearchThemes = async (query, options) =>
    searchOpenVsxThemes(query, { ...options, resolve: await getMessages() }),
) {
  let query = "";
  let sortBy: OpenVsxThemeSort = "downloadCount";
  let debounce: ReturnType<typeof setTimeout> | null = null;
  let request: AbortController | null = null;
  let install: AbortController | null = null;
  // Record successful searches only; rerun after install only for changed query/sort to preserve install
  // errors.
  let shownKey: string | null = null;
  let handledKey: string | null = null;
  let interrupted = false;

  const keyOf = () => `${query}\u0000${sortBy}`;
  const abortRequest = () => {
    request?.abort();
    request = null;
  };
  const cancelDebounce = () => {
    if (debounce !== null) clearTimeout(debounce);
    debounce = null;
  };

  const fetchResults = () => {
    abortRequest();
    const controller = new AbortController();
    request = controller;
    const key = keyOf();
    void search(query, { signal: controller.signal, sortBy })
      .then(
        (results) => {
          if (controller.signal.aborted) return;
          view.setResults(results);
          shownKey = key;
        },
        async (cause: unknown) => {
          const m = await getMessages();
          if (controller.signal.aborted) return;
          view.setResults(null);
          shownKey = null;
          view.setError(
            cause instanceof Error
              ? (thrownErrorMessage(cause, m) ?? cause.message)
              : m(msg("Open VSX search failed.")),
          );
        },
      )
      .then(() => {
        if (request !== controller) return;
        request = null;
        view.setIsSearching(false);
      });
  };

  const clear = () => {
    cancelDebounce();
    abortRequest();
    shownKey = null;
    handledKey = null;
    view.setResults(null);
    view.setError(null);
    view.setIsSearching(false);
  };

  const settle = () => {
    if (install !== null || signal.aborted || query === "") return;
    const key = keyOf();
    const keyChanged = handledKey !== key;
    if (!keyChanged && !interrupted) return;
    handledKey = key;
    interrupted = false;
    const shouldFetch = shownKey !== key;
    if (shouldFetch || keyChanged) view.setError(null);
    view.setIsSearching(shouldFetch);
    if (shouldFetch) fetchResults();
    else abortRequest();
  };

  signal.addEventListener(
    "abort",
    () => {
      cancelDebounce();
      abortRequest();
      install?.abort();
    },
    { once: true },
  );

  return {
    /** An unsettled query would hit Open VSX for text that is no longer visible, so typing waits. */
    setQuery(nextQuery: string) {
      const trimmed = nextQuery.trim();
      if (trimmed === query) return;
      query = trimmed;
      cancelDebounce();
      if (trimmed === "") {
        if (install === null) clear();
        return;
      }
      debounce = setTimeout(() => {
        debounce = null;
        settle();
      }, SEARCH_DEBOUNCE_MS);
    },
    setSortBy(nextSort: OpenVsxThemeSort) {
      sortBy = nextSort;
      if (debounce === null) settle();
    },
    /** Enter or re-picking the current suggestion searches again even for the shown key. */
    searchNow() {
      if (install !== null || signal.aborted || query === "") return;
      // A pending debounce for the same key would otherwise restart this search.
      cancelDebounce();
      handledKey = keyOf();
      interrupted = false;
      view.setError(null);
      view.setIsSearching(true);
      fetchResults();
    },
    beginInstall(): AbortSignal {
      abortRequest();
      install?.abort();
      install = new AbortController();
      interrupted = true;
      view.setIsSearching(false);
      return install.signal;
    },
    endInstall(installSignal: AbortSignal): boolean {
      if (install?.signal !== installSignal) return false;
      install = null;
      if (query === "") clear();
      else if (debounce === null) settle();
      return true;
    },
  };
}

export function ThemeSearchSection({
  signal,
  onInstalled,
}: {
  signal: AbortSignal;
  onInstalled: (themes: ReadonlyArray<ThemeDefinition>, context: { updated: boolean }) => void;
}) {
  const messages = useMessages();
  const gt = useGT();
  const downloadFormat = new Intl.NumberFormat(useFormattingLocale(), {
    notation: "compact",
    maximumFractionDigits: 1,
  });
  const [query, setQuery] = useState("");
  const [sortBy, setSortBy] = useState<OpenVsxThemeSort>("downloadCount");
  const [results, setResults] = useState<ReadonlyArray<OpenVsxThemeExtension> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [pendingUpdate, setPendingUpdate] = useState<OpenVsxThemeExtension | null>(null);
  const [themeSearch] = useState(() =>
    createThemeSearch({ setResults, setError, setIsSearching }, signal),
  );

  const changeQuery = (nextQuery: string) => {
    setQuery(nextQuery);
    themeSearch.setQuery(nextQuery);
  };

  const handleSortChange = (value: OpenVsxThemeSort | null) => {
    const nextSort = SORT_OPTIONS.find((option) => option.value === value)?.value;
    if (!nextSort) return;
    setSortBy(nextSort);
    themeSearch.setSortBy(nextSort);
  };

  const handleInstall = async (extension: OpenVsxThemeExtension, allowUpdate: boolean) => {
    setError(null);
    let installedCollection: ReadonlyArray<ThemeDefinition>;
    try {
      installedCollection = getStoredCustomThemeCollection(extension.collectionId);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? (thrownErrorMessage(cause, messages) ?? cause.message)
          : gt`Installed themes could not be read.`,
      );
      return;
    }
    const updated = installedCollection.length > 0;
    if (updated && !allowUpdate) {
      setPendingUpdate(extension);
      return;
    }

    const installSignal = themeSearch.beginInstall();
    setInstallingId(extension.id);
    try {
      const themes = await importOpenVsxThemeExtension(extension, installSignal, messages);
      if (!installSignal.aborted) {
        const imported = replaceCustomThemeCollection(extension.collectionId, themes, {
          expectedCollection: installedCollection,
        });
        onInstalled(imported, { updated });
      }
    } catch (cause) {
      const m = await getMessages();
      if (!installSignal.aborted) {
        setError(
          cause instanceof Error
            ? (thrownErrorMessage(cause, m) ?? cause.message)
            : m(msg("That theme could not be added.")),
        );
      }
    }
    if (themeSearch.endInstall(installSignal)) setInstallingId(null);
  };

  return (
    <section className="mh-set-appearance-part" aria-labelledby="theme-search-heading">
      <div>
        <h3 id="theme-search-heading">
          <T>Search community themes</T>
        </h3>
        <p>
          <T>Open-source color themes from Open VSX.</T>
        </p>
      </div>
      <InputGroup>
        <InputGroupAddon>
          {isSearching ? <Spinner aria-hidden /> : <SearchIcon aria-hidden />}
        </InputGroupAddon>
        {/* Native search inputs clear on Escape even during IME composition. */}
        <InputGroupInput
          aria-label={gt`Search Open VSX themes`}
          autoFocus
          onChange={(event) => changeQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Escape" && (query || event.repeat)) {
              event.preventDefault();
              event.stopPropagation();
              changeQuery("");
            }
            if (event.key === "Enter" && !isSearching && installingId === null)
              themeSearch.searchNow();
          }}
          placeholder={gt`Search by name`}
          role="searchbox"
          size="lg"
          type="text"
          value={query}
        />
      </InputGroup>

      {!isSearching || results !== null ? (
        <div className="mh-set-appearance-find">
          <div>
            <span>
              <T>Popular</T>
            </span>
            {SUGGESTED_SEARCHES.map((suggestion) => (
              <Button
                key={suggestion}
                disabled={installingId !== null}
                size="xs"
                variant="ghost"
                onClick={() => {
                  if (query.trim() === suggestion) {
                    themeSearch.searchNow();
                  } else {
                    changeQuery(suggestion);
                  }
                }}
              >
                {suggestion}
              </Button>
            ))}
          </div>
          {results && results.length > 0 ? (
            <div>
              <span>
                <T>Sort</T>
              </span>
              <Select
                disabled={installingId !== null}
                value={sortBy}
                onValueChange={handleSortChange}
              >
                <SelectTrigger size="sm" className="w-40" aria-label={gt`Sort themes`}>
                  <SelectValue>
                    {messages(SORT_OPTIONS.find((option) => option.value === sortBy)?.label ?? "")}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {SORT_OPTIONS.map((option) => (
                    <SelectItem key={option.value} hideIndicator value={option.value}>
                      {messages(option.label)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="sr-only" role="status">
        {isSearching
          ? gt`Searching themes`
          : results
            ? gt`${plural(
                { count: results.length },
                {
                  one: part`${{ count: results.length }} supported theme found.`,
                  other: part`${{ count: results.length }} supported themes found.`,
                },
              )}`
            : ""}
      </div>

      {error ? (
        <div className="mh-set-notice">
          <p className="mh-set-appearance-error" role="status" aria-live="polite">
            {error}
          </p>
          {results === null && query.trim() !== "" ? (
            <Button
              disabled={isSearching || installingId !== null}
              size="xs"
              variant="outline"
              onClick={() => themeSearch.searchNow()}
            >
              <T>Search again</T>
            </Button>
          ) : null}
        </div>
      ) : null}

      {isSearching && results === null ? (
        <p aria-hidden className="mh-set-hint">
          <T>Searching themes</T>
        </p>
      ) : null}

      {results ? (
        results.length === 0 ? (
          <div className="mh-set-empty">
            <b>
              <T>No supported open-source themes found</T>
            </b>
            <T>Try a broader search.</T>
          </div>
        ) : (
          <ul className="mh-set-appearance-results">
            {results.map((extension) => {
              const isInstalling = installingId === extension.id;
              const isInstalled = getCustomThemes().some(
                (theme) => theme.collection?.id === extension.collectionId,
              );
              return (
                <li className="mh-set-item" key={extension.id}>
                  <ThemeExtensionIcon key={extension.iconUrl} extension={extension} />
                  <div className="mh-set-item-body">
                    <h4 dir="auto" className="mh-set-item-title">
                      <span className="min-w-0 truncate">{extension.name}</span>
                    </h4>
                    <p className="mh-set-appearance-note">
                      <span className="min-w-0 truncate">{extension.publisher}</span>
                      <span>
                        {gt`${plural(
                          { count: extension.downloadCount },
                          {
                            one: part`${{ formatted: downloadFormat.format(extension.downloadCount) }} download`,
                            other: part`${{ formatted: downloadFormat.format(extension.downloadCount) }} downloads`,
                          },
                        )}`}
                      </span>
                    </p>
                    <p className="mh-set-item-note line-clamp-2">
                      <bdi>
                        {extension.description || gt`A community color theme for your editor.`}
                      </bdi>
                    </p>
                  </div>
                  <div className="mh-set-item-end">
                    {extension.sourceUrl ? (
                      <Button
                        aria-label={gt`View source for ${{ name: extension.name }}`}
                        render={<a href={extension.sourceUrl} rel="noreferrer" target="_blank" />}
                        size="icon-xs"
                        variant="ghost-muted"
                      >
                        {sourceLinkIcon(extension.sourceUrl)}
                      </Button>
                    ) : null}
                    <Button
                      aria-label={
                        isInstalled
                          ? isInstalling
                            ? gt`Updating ${{ name: extension.name }}`
                            : gt`Update ${{ name: extension.name }}`
                          : isInstalling
                            ? gt`Installing ${{ name: extension.name }}`
                            : gt`Install ${{ name: extension.name }}`
                      }
                      disabled={installingId !== null}
                      size="xs"
                      variant="outline"
                      onClick={() => void handleInstall(extension, false)}
                    >
                      {isInstalling ? <Spinner /> : null}
                      {isInstalled
                        ? isInstalling
                          ? gt`Updating`
                          : gt`Update`
                        : isInstalling
                          ? gt`Installing`
                          : gt`Install`}
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )
      ) : null}

      <AlertDialog
        open={pendingUpdate !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPendingUpdate(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>
                Update “<Var>{pendingUpdate?.name}</Var>”?
              </T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                This replaces the variants you installed, with any changes you made to them, and
                removes the ones the extension no longer has.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              onClick={() => {
                const extension = pendingUpdate;
                setPendingUpdate(null);
                if (extension) void handleInstall(extension, true);
              }}
            >
              <T>Update theme</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </section>
  );
}
