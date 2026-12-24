import {
  MarkedText,
  translatableMessage,
  thrownErrorMessage,
} from "@t3tools/client-runtime/errors";
import { ChevronRightIcon, ExternalLinkIcon, SearchIcon } from "lucide-react";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { FetchHttpClient, HttpClient } from "effect/http";
import { Atom } from "effect/reactivity";
import { getMessages, msg, T, useGT, useMessages, plural, part } from "gt-react";
import { useState } from "react";

import {
  decodeThirdPartyLicenseManifest,
  filterThirdPartyLicenseEntries,
  formatLicenseBundles,
  thirdPartyLicenseEntryKey,
  type ThirdPartyLicenseEntry,
} from "@t3tools/shared/thirdPartyLicenses";

import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

class LicenseManifestLoadError extends Schema.TaggedError<LicenseManifestLoadError>()(
  "LicenseManifestLoadError",
  { message: Schema.String, i18nMessage: Schema.optionalKey(MarkedText) },
) {}

// Not keepAlive: a failed load must not stick for the session, so each visit to the page loads
// the manifest again (a static asset the HTTP cache serves).
const licenseManifestAtom = Atom.make(
  Effect.gen(function* () {
    const m = yield* Effect.promise(() => getMessages());
    const response = yield* HttpClient.get(
      `${import.meta.env.BASE_URL.replace(/\/$/, "")}/third-party-licenses.json`,
    );
    if (response.status < 200 || response.status >= 300) {
      return yield* new LicenseManifestLoadError({
        message: m(
          msg`The license manifest request failed with status ${{ status: String(response.status) }}.`,
        ),
      });
    }
    const body = yield* response.json;
    return yield* Effect.try({
      try: () => decodeThirdPartyLicenseManifest(body, m),
      catch: (error) =>
        new LicenseManifestLoadError({
          message:
            error instanceof Error
              ? (thrownErrorMessage(error, m) ?? error.message)
              : m(msg("The license manifest could not load.")),
        }),
    });
  }).pipe(
    Effect.catchTags({
      HttpClientError: (error) =>
        Effect.fail(new LicenseManifestLoadError({ message: error.message })),
    }),
    Effect.timeoutOrElse({
      duration: "30 seconds",
      orElse: () =>
        Effect.fail(
          new LicenseManifestLoadError({
            ...translatableMessage(msg("The license manifest took too long to load.")),
          }),
        ),
    }),
    Effect.provide(FetchHttpClient.layer),
  ),
).pipe(Atom.withLabel("settings:open-source-licenses"));

function LicenseNotice({
  entry,
  open,
  onOpenChange,
}: {
  readonly entry: ThirdPartyLicenseEntry;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <div className="mh-set-general-license">
        <CollapsibleTrigger render={<button type="button" className="mh-set-item" />}>
          <ChevronRightIcon aria-hidden className="mh-set-general-license-arrow" />
          <span className="mh-set-item-body">
            <span className="mh-set-item-title">
              {entry.name}
              {entry.version ? <span className="mh-set-quiet">{entry.version}</span> : null}
            </span>
            <span className="mh-set-item-note mh-set-general-license-facts">
              <span>{entry.license}</span>
              <span>{formatLicenseBundles(entry.bundles, messages)}</span>
            </span>
          </span>
        </CollapsibleTrigger>
        {entry.sourceUrl ? (
          <SharedTooltipTrigger
            render={
              <Button
                aria-label={gt`View project source for ${{ name: entry.name }}`}
                render={<a href={entry.sourceUrl} rel="noreferrer noopener" target="_blank" />}
                size="icon-sm"
                variant="ghost-muted"
              >
                <ExternalLinkIcon aria-hidden />
              </Button>
            }
            label={<T>Project source</T>}
          />
        ) : null}
      </div>
      <CollapsiblePanel>
        {open ? <pre className="mh-set-general-license-text">{entry.noticeText}</pre> : null}
      </CollapsiblePanel>
    </Collapsible>
  );
}

export function OpenSourceLicensesPanel() {
  const gt = useGT();
  const messages = useMessages();
  const result = useAtomValue(licenseManifestAtom);
  const retry = useAtomRefresh(licenseManifestAtom);
  const [query, setQuery] = useState("");
  const [openEntryKey, setOpenEntryKey] = useState<string | null>(null);
  const manifest = result._tag === "Success" ? result.value : null;
  const entries = manifest?.entries ?? [];
  const filteredEntries = filterThirdPartyLicenseEntries(entries, query, messages);
  const errorMessage =
    result._tag === "Failure" && !result.waiting
      ? Option.match(Cause.findErrorOption(result.cause), {
          onNone: () => gt`The license manifest could not load.`,
          onSome: (error) => thrownErrorMessage(error, messages) ?? error.message,
        })
      : null;

  return (
    <SettingsPageContainer
      description={gt`codeQomposer is an unofficial fork of T3 Code. It is not affiliated with, endorsed by, or maintained by T3 Tools Inc. These are its upstream and third-party license notices.`}
      actions={
        manifest ? (
          <InputGroup className="w-64 max-w-full">
            <InputGroupAddon>
              <SearchIcon aria-hidden className="size-3" />
            </InputGroupAddon>
            <InputGroupInput
              aria-label={gt`Search open-source licenses`}
              onChange={(event) => setQuery(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key !== "Escape" || query === "") return;
                // An unhandled Escape leaves Settings.
                event.preventDefault();
                event.stopPropagation();
                setQuery("");
              }}
              placeholder={gt`Search licenses`}
              size="sm"
              type="search"
              value={query}
            />
          </InputGroup>
        ) : null
      }
    >
      <SettingsSection
        title={gt`Third-party notices`}
        headerAction={
          manifest ? (
            <span role="status" className="mh-set-general-count">
              {filteredEntries.length === entries.length
                ? gt`${plural(
                    { count: entries.length },
                    {
                      one: part`${{ count: entries.length }} notice`,
                      other: part`${{ count: entries.length }} notices`,
                    },
                  )}`
                : gt`${{ filtered: filteredEntries.length }} of ${{ total: entries.length }}`}
            </span>
          ) : null
        }
      >
        {manifest ? (
          filteredEntries.length > 0 ? (
            filteredEntries.map((entry) => {
              const entryKey = thirdPartyLicenseEntryKey(entry);
              return (
                <LicenseNotice
                  key={entryKey}
                  entry={entry}
                  open={openEntryKey === entryKey}
                  onOpenChange={(open) => setOpenEntryKey(open ? entryKey : null)}
                />
              );
            })
          ) : (
            <div className="mh-set-empty">
              <h3>
                <T>No licenses match that search</T>
              </h3>
              <p>
                <T>Try a package name or a license, such as MIT.</T>
              </p>
              <Button size="sm" variant="outline" onClick={() => setQuery("")}>
                <T>Clear search</T>
              </Button>
            </div>
          )
        ) : errorMessage !== null ? (
          <div role="alert" className="mh-set-empty">
            <h3>
              <T>License notices could not be loaded</T>
            </h3>
            <p>{errorMessage}</p>
            <Button size="sm" variant="outline" onClick={retry}>
              <T>Try again</T>
            </Button>
          </div>
        ) : (
          <p role="status" className="mh-set-hint">
            <T>Loading license notices</T>
          </p>
        )}
      </SettingsSection>
    </SettingsPageContainer>
  );
}
